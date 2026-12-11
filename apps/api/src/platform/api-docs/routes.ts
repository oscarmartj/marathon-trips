import { ParseIntPipe, ParseUUIDPipe } from '@nestjs/common';
import { GUARDS_METADATA, HEADERS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { ZodType } from 'zod';
import type { AccessMark } from '../access/access.decorators';
import { marksOf } from '../access/access.guard';
import { AppError } from '../errors/safe-error';
import { FLAG_KEY } from '../flags/requires-flag.guard';
import { MODULE_KEY } from '../flags/requires-module.guard';
import { RATE_LIMITED } from '../http/rate-limit.guard';
import { ZodPipe } from '../http/zod.pipe';
import { CONTROLLER_TAGS, DOCUMENTED_HEADERS, MODULE_TAGS, NON_RATE_LIMIT_GUARDS, RATE_LIMIT_GUARDS } from './classification';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

export type ArgDoc =
  | { in: 'body'; schema: ZodType | null }
  | { in: 'query'; schema: ZodType }
  | { in: 'query'; name: string; type: 'string' | 'integer' }
  | { in: 'path'; name: string; type: 'string' | 'uuid' | 'integer'; schema?: ZodType }
  | { in: 'header'; name: string };

/** One registered route, as the generator sees it: everything comes from the decorators already on the controllers. */
export interface RouteDoc {
  /** `METHOD /path` with Nest `:params`; the key of the classification lists. */
  key: string;
  method: string;
  path: string;
  controller: string;
  handler: string;
  tag: string;
  mark: AccessMark;
  args: ArgDoc[];
  /** The handler takes the request object (@Req), so it could read a body without @Body (checked by buildDocuments). */
  readsRequest: boolean;
  httpCode: number | undefined;
  contentType: string | undefined;
  /** @Res() without passthrough: the handler writes the response itself (a file or a redirect). */
  customResponse: boolean;
  rateLimited: boolean;
  flag: string | undefined;
  module: string | undefined;
}

const fail = (code: string, message: string): never => {
  throw new AppError(code, message);
};

const join = (...parts: string[]) => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;

/** A literal segment or a `:param`; anything else (optional groups, wildcards) is not documented by hand: it throws. */
const SEGMENT = /^(?:[A-Za-z0-9._~-]+|:[A-Za-z][A-Za-z0-9_]*)$/;

const kebab = (s: string) => s.replace(/Module$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

function tagOf(moduleName: string, controller: string): string {
  if (CONTROLLER_TAGS[controller]) return CONTROLLER_TAGS[controller]!;
  if (MODULE_TAGS[moduleName]) return MODULE_TAGS[moduleName]!;
  if (moduleName === 'AppModule') return fail('api_docs_untagged', `Controller ${controller} needs a tag in CONTROLLER_TAGS`);
  return kebab(moduleName);
}

/** A pipe given as an instance or as its class (`@Query('v', ParseIntPipe)`). */
const isPipe = (p: unknown, cls: abstract new (...a: never[]) => unknown): boolean => p === cls || p instanceof cls;

interface RawArg {
  index: number;
  data?: unknown;
  pipes?: unknown[];
}

function argsOf(ctrl: object, name: string, key: string, path: string): { args: ArgDoc[]; readsRequest: boolean; customResponse: boolean } {
  const meta = (Reflect.getMetadata(ROUTE_ARGS_METADATA, ctrl, name) ?? {}) as Record<string, RawArg>;
  const args: ArgDoc[] = [];
  let readsRequest = false;
  let customResponse = false;
  const params = new Set(path.split('/').filter((s) => s.startsWith(':')).map((s) => s.slice(1)));
  const typed = new Map<string, 'string' | 'uuid' | 'integer'>();
  const zodParams = new Map<string, ZodType>();
  for (const [k, raw] of Object.entries(meta)) {
    const type = Number(k.split(':')[0]);
    if (Number.isNaN(type)) fail('api_docs_custom_argument', `${key}: custom parameter decorators are not documented (${k})`);
    const pipes = raw.pipes ?? [];
    const zod = pipes.find((p): p is ZodPipe<unknown> => p instanceof ZodPipe);
    const others = pipes.filter((p) => !(p instanceof ZodPipe) && !isPipe(p, ParseUUIDPipe) && !isPipe(p, ParseIntPipe));
    if (others.length > 0) fail('api_docs_unknown_pipe', `${key}: a pipe the generator does not know (${others.map((p) => (typeof p === 'function' ? p.name : (p as object).constructor.name)).join(', ')})`);
    const name = typeof raw.data === 'string' ? raw.data : undefined;
    switch (type) {
      case RouteParamtypes.REQUEST:
        readsRequest = true;
        break;
      case RouteParamtypes.RESPONSE:
        if (!(raw.data as { passthrough?: boolean } | undefined)?.passthrough) customResponse = true;
        break;
      case RouteParamtypes.BODY:
        if (name) fail('api_docs_body_field', `${key}: @Body(name) is not documented`);
        args.push({ in: 'body', schema: zod ? zod.schema : null });
        break;
      case RouteParamtypes.QUERY:
        if (name === undefined) {
          if (!zod) fail('api_docs_query_unvalidated', `${key}: @Query() without a ZodPipe`);
          args.push({ in: 'query', schema: zod!.schema });
        } else {
          if (zod) fail('api_docs_query_field_zod', `${key}: @Query(name, ZodPipe) is not documented`);
          args.push({ in: 'query', name, type: pipes.some((p) => isPipe(p, ParseIntPipe)) ? 'integer' : 'string' });
        }
        break;
      case RouteParamtypes.PARAM:
        if (!name) fail('api_docs_param_object', `${key}: @Param() without a name is not documented`);
        if (!params.has(name!)) fail('api_docs_param_missing', `${key}: @Param('${name}') is not in the path`);
        typed.set(name!, pipes.some((p) => isPipe(p, ParseUUIDPipe)) ? 'uuid' : pipes.some((p) => isPipe(p, ParseIntPipe)) ? 'integer' : 'string');
        // A ZodPipe on a path parameter is documented from its schema, never as a plain string (task 18.fix-1).
        if (zod) {
          if (pipes.length > 1) fail('api_docs_param_pipes', `${key}: @Param('${name}') with a ZodPipe and another pipe is not documented`);
          zodParams.set(name!, zod.schema);
        }
        break;
      case RouteParamtypes.HEADERS:
        if (!name) fail('api_docs_headers_object', `${key}: @Headers() without a name is not documented`);
        if (!DOCUMENTED_HEADERS[name!.toLowerCase()]) fail('api_docs_header_unknown', `${key}: header ${name} is not in DOCUMENTED_HEADERS`);
        // Nest's @Headers takes no pipes; any pipe found here is not something the generator knows how to document.
        if (pipes.length > 0) fail('api_docs_header_pipes', `${key}: header ${name} with a pipe is not documented`);
        if (!args.some((a) => a.in === 'header' && a.name === name!.toLowerCase())) args.push({ in: 'header', name: name!.toLowerCase() });
        break;
      case RouteParamtypes.IP:
      case RouteParamtypes.HOST:
        break;
      default:
        fail('api_docs_argument', `${key}: argument type ${RouteParamtypes[type] ?? type} is not documented`);
    }
  }
  for (const p of params) args.push({ in: 'path', name: p, type: typed.get(p) ?? 'string', ...(zodParams.has(p) ? { schema: zodParams.get(p)! } : {}) });
  return { args, readsRequest, customResponse };
}

function guardNames(handler: object, ctrl: object): string[] {
  const list = [...((Reflect.getMetadata(GUARDS_METADATA, ctrl) ?? []) as unknown[]), ...((Reflect.getMetadata(GUARDS_METADATA, handler) ?? []) as unknown[])];
  return list.map((g) => (typeof g === 'function' ? g.name : (g as object).constructor.name));
}

/**
 * Every route of every controller registered in the application (task 18.1), read from the same metadata Nest and the
 * global guards use. Throws on anything it cannot describe faithfully, so a new kind of route fails the tests instead of
 * being documented wrong.
 */
export function collectRoutes(container: ModulesContainer): RouteDoc[] {
  const reflector = new Reflector();
  const out: RouteDoc[] = [];
  for (const mod of container.values()) {
    const moduleName = (mod.metatype as { name?: string } | undefined)?.name ?? '';
    for (const wrapper of mod.controllers.values()) {
      const ctrl = wrapper.metatype as (new (...a: never[]) => object) | null;
      if (!ctrl) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        if (name === 'constructor') continue;
        const fn = Object.getOwnPropertyDescriptor(ctrl.prototype, name)?.value as unknown;
        if (typeof fn !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, fn) as unknown;
        if (sub === undefined) continue;
        const subs = Array.isArray(sub) ? sub.map(String) : [String(sub)];
        const method = METHODS[Number(Reflect.getMetadata(METHOD_METADATA, fn))] ?? 'GET';
        for (const s of subs) {
          const path = join(base, s);
          const key = `${method} ${path}`;
          if (method === 'ALL' || method === 'HEAD' || method === 'OPTIONS' || method === 'SEARCH') fail('api_docs_method', `${key}: method not documented`);
          for (const seg of path.split('/').filter(Boolean)) if (!SEGMENT.test(seg)) fail('api_docs_path_syntax', `${key}: path syntax not documented`);
          const marks = marksOf(reflector, fn, ctrl);
          if (marks.length !== 1) fail('api_docs_access_mark', `${key}: needs exactly one access mark`);
          const guards = guardNames(fn, ctrl);
          for (const g of guards) if (!RATE_LIMIT_GUARDS.has(g) && !NON_RATE_LIMIT_GUARDS.has(g)) fail('api_docs_guard_unclassified', `${key}: guard ${g} is in neither RATE_LIMIT_GUARDS nor NON_RATE_LIMIT_GUARDS`);
          const headers = (Reflect.getMetadata(HEADERS_METADATA, fn) ?? []) as Array<{ name: string; value: string }>;
          const { args, readsRequest, customResponse } = argsOf(ctrl, name, key, path);
          out.push({
            key, method, path, controller: ctrl.name, handler: name, tag: tagOf(moduleName, ctrl.name), mark: marks[0]!, args, readsRequest,
            httpCode: Reflect.getMetadata(HTTP_CODE_METADATA, fn) as number | undefined,
            contentType: headers.find((h) => h.name.toLowerCase() === 'content-type')?.value,
            customResponse,
            rateLimited: guards.some((g) => RATE_LIMIT_GUARDS.has(g)) || !!reflector.getAllAndOverride<boolean>(RATE_LIMITED, [fn, ctrl]),
            flag: reflector.getAllAndOverride<string | undefined>(FLAG_KEY, [fn, ctrl]),
            module: reflector.getAllAndOverride<string | undefined>(MODULE_KEY, [fn, ctrl]),
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}
