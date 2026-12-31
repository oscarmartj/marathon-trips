import { createHash } from 'node:crypto';
import * as shared from '@mt/shared';
import { z, type ZodType } from 'zod';
import type { PermissionRegistry } from '../access/permissions';
import { AppError } from '../errors/safe-error';
import { ALSO_REQUIRES, BODY_DOCS, DOC_EXCLUSIONS, DOCUMENTED_HEADERS, PUBLIC_DOC_ROUTES, REQUEST_WITHOUT_BODY } from './classification';
import type { RouteDoc } from './routes';

/* eslint-disable @typescript-eslint/no-explicit-any -- OpenAPI documents are plain JSON trees. */
export type Json = Record<string, any>;

export interface BuildInput {
  routes: readonly RouteDoc[];
  permissions: PermissionRegistry;
  staffCookie: string;
  customerCookie: string;
  /** APP_ENV is production: "Try it out" is off for the full document. */
  production: boolean;
  brandName: string;
  /** Tests that build a document from a few probe controllers only: skip the check that every BODY_DOCS entry is a route. */
  partial?: boolean;
}

const fail = (code: string, message: string): never => {
  throw new AppError(code, message);
};

/** Every zod schema exported by @mt/shared, by its export name: these become named components. */
const SHARED_NAMES: ReadonlyMap<object, string> = (() => {
  const m = new Map<object, string>();
  for (const [name, value] of Object.entries(shared)) {
    if (value && typeof value === 'object' && '_zod' in value && !m.has(value)) m.set(value, name);
  }
  return m;
})();
const SHARED_BY_NAME: ReadonlyMap<string, ZodType> = new Map([...SHARED_NAMES].map(([v, k]) => [k, v as ZodType]));

/** zod parts JSON Schema cannot express; they come out as `{}` with this mark, counted by a test. */
const UNREPRESENTABLE = new Set(['custom', 'transform', 'date', 'bigint', 'symbol', 'function', 'map', 'set', 'nan', 'void', 'undefined', 'promise']);

export function toJsonSchema(schema: ZodType): Json {
  const out = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-2020-12',
    unrepresentable: 'any',
    override: (ctx) => {
      const type = (ctx.zodSchema as unknown as { _zod: { def: { type: string } } })._zod.def.type;
      if (UNREPRESENTABLE.has(type)) (ctx.jsonSchema as Json)['x-mt-unrepresentable'] = true;
    },
  }) as Json;
  delete out.$schema;
  const text = JSON.stringify(out);
  // References inside a converted schema would resolve against the OpenAPI document root: never expected (none today).
  if (text.includes('"$ref"') || text.includes('"$defs"')) fail('api_docs_schema_refs', 'A validation schema converted with internal references');
  return out;
}

const humanise = (handler: string) => {
  const words = handler.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const ERROR_RESPONSES: Json = {
  BadRequest: { description: 'A path or query value is malformed (`bad_request`).', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  Unauthorised: {
    description: 'No valid session or API key (`unauthenticated`, `invalid_api_key`, `api_key_not_allowed`).',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  Forbidden: {
    description: 'Signed in, but not allowed (`forbidden`; `step_up_required` when the permission needs a recent authenticator check; `api_key_cannot_use_step_up_permission`).',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  NotFound: {
    description: 'Not found, or not yours, or switched off (`not_found` and more specific codes).',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  ValidationFailed: {
    description: 'The body or query does not match its schema (`validation_failed`, with the failing field paths), or a business rule refused it.',
    content: { 'application/json': { schema: { oneOf: [{ $ref: '#/components/schemas/ValidationError' }, { $ref: '#/components/schemas/Error' }] } } },
  },
  RateLimited: {
    description: 'Too many requests (`rate_limited`). Wait for the number of seconds in Retry-After.',
    headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  Error: { description: 'Any other error, including 409 conflicts, 503 during maintenance and 503 when an outcome could not be confirmed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
};

const ERROR_SCHEMAS: Json = {
  Error: {
    type: 'object',
    required: ['code', 'message'],
    properties: {
      code: { type: 'string', description: 'A fixed machine-readable code, for example `not_found` or `step_up_required`.' },
      message: { type: 'string', description: 'A fixed English sentence; never a value from the request.' },
      requestId: { type: 'string', description: 'Only with `unexpected_error` and `outcome_unconfirmed`: quote it when you report the problem.' },
    },
    additionalProperties: true,
  },
  ValidationError: {
    type: 'object',
    required: ['code', 'message', 'fields'],
    properties: {
      code: { const: 'validation_failed' },
      message: { type: 'string' },
      fields: { type: 'array', items: { type: 'string' }, description: 'Dotted paths of the fields that failed; never their values.' },
    },
  },
};

const INTRO = [
  'Every error is JSON with a fixed `code` and `message` (and sometimes fixed details such as ids). Validation errors (422)',
  'list the failing field paths, never their values. Common codes: `unauthenticated` (401), `forbidden` and `step_up_required`',
  '(403), `not_found` (404), `validation_failed` (422), `rate_limited` (429, with Retry-After), `unexpected_error` (500),',
  '`outcome_unconfirmed` (503, with Retry-After: the operation may or may not have been done, so check before sending it again).',
  '',
  'API keys are created by staff in the panel and sent as `Authorization: Bearer <key>`. A key acts only on the operations',
  'its scopes allow, never on customer or sign-in operations, and never together with a session cookie (400',
  '`ambiguous_credentials`). Prices and totals always come from the API.',
].join('\n');

type Ref = { $ref: string };

class Components {
  readonly schemas: Json = { ...ERROR_SCHEMAS };

  /** A shared schema becomes a named component; any other is inlined. */
  ref(schema: ZodType): Json {
    const name = SHARED_NAMES.get(schema);
    if (!name) return toJsonSchema(schema);
    this.schemas[name] ??= toJsonSchema(schema);
    return { $ref: `#/components/schemas/${name}` } satisfies Ref;
  }

  named(name: string): Json {
    const schema = SHARED_BY_NAME.get(name) ?? fail('api_docs_body_doc_schema', `BODY_DOCS names ${name}, which @mt/shared does not export`);
    return this.ref(schema);
  }
}

function operation(r: RouteDoc, input: BuildInput, c: Components): Json {
  const op: Json = { operationId: `${r.controller}.${r.handler}`, tags: [r.tag], summary: humanise(r.handler) };
  const lines: string[] = [];
  const parameters: Json[] = [];
  let validates = false;
  let malformed = false;

  // Access (criterion 1): exactly what AccessGuard enforces, read from the same mark.
  const m = r.mark;
  if (m.type === 'public') {
    op.security = [];
    op['x-mt-access'] = 'public';
    lines.push(`Public: ${m.exposes}.`);
  } else if (m.type === 'owned') {
    op.security = [{ [`${m.spec.kind}Session`]: [] }];
    op['x-mt-access'] = m.spec.kind;
    lines.push(m.spec.kind === 'customer' ? 'A signed-in customer, on their own data only.' : 'A signed-in staff member, on their own account only.');
  } else {
    const def = input.permissions.get(m.key) ?? fail('api_docs_permission_unknown', `${r.key}: permission ${m.key} is not registered`);
    op.security = def.apiKeyScopable ? [{ staffSession: [] }, { apiKey: [m.key] }] : [{ staffSession: [] }];
    op['x-mt-access'] = 'staff';
    op['x-mt-permission'] = m.key;
    op['x-mt-step-up'] = def.alwaysFreshStepUp ? 'always-fresh' : def.requiresStepUp ? 'recent' : 'none';
    op['x-mt-api-key-scope'] = def.apiKeyScopable === true;
    lines.push(`Staff with \`${m.key}\` (${def.description}).`);
    if (def.requiresStepUp) lines.push(def.alwaysFreshStepUp ? 'Needs an authenticator check in the last 5 minutes, even for an owner.' : 'Needs an authenticator check in the last 5 minutes.');
    if (def.stepUpWhen) lines.push(`Needs an authenticator check in the last 5 minutes when ${def.stepUpWhen}.`);
    if (def.apiKeyScopable) lines.push(`An API key with the scope \`${m.key}\` can call it.`);
    const also = ALSO_REQUIRES[r.key];
    if (also) {
      op['x-mt-also-requires'] = [...also];
      for (const k of also) {
        const d = input.permissions.get(k) ?? fail('api_docs_permission_unknown', `${r.key}: permission ${k} is not registered`);
        lines.push(`Also needs \`${k}\` (${d.description}); without it the answer is 403.`);
      }
    }
  }
  if (r.flag) {
    op['x-mt-flag'] = r.flag;
    lines.push(`Answers 404 while the feature flag \`${r.flag}\` is off.`);
  }
  if (r.module) {
    op['x-mt-module'] = r.module;
    lines.push(`Answers 404 while the \`${r.module}\` module is switched off.`);
  }

  // Parameters and body, from the pipes already on the handler.
  let body: Json | undefined;
  for (const a of r.args) {
    if (a.in === 'path') {
      if (a.schema) {
        parameters.push({ name: a.name, in: 'path', required: true, schema: toJsonSchema(a.schema) });
        validates = true;
      } else {
        parameters.push({ name: a.name, in: 'path', required: true, schema: a.type === 'uuid' ? { type: 'string', format: 'uuid' } : { type: a.type } });
        if (a.type !== 'string') malformed = true;
      }
    } else if (a.in === 'header') {
      parameters.push({ name: a.name, in: 'header', required: true, description: DOCUMENTED_HEADERS[a.name], schema: { type: 'string', pattern: '^[A-Za-z0-9-]{16,64}$' } });
      validates = true;
    } else if (a.in === 'query' && 'name' in a) {
      parameters.push({ name: a.name, in: 'query', required: false, schema: { type: a.type } });
      if (a.type === 'integer') malformed = true;
    } else if (a.in === 'query') {
      validates = true;
      const js = toJsonSchema(a.schema);
      if (js.type === 'object' && js.properties) {
        const required = new Set<string>(js.required ?? []);
        for (const [name, schema] of Object.entries(js.properties as Json)) parameters.push({ name, in: 'query', required: required.has(name), schema });
      } else {
        parameters.push({ name: 'query', in: 'query', style: 'form', explode: true, schema: js });
      }
    } else if (a.in === 'body') {
      if (a.schema) {
        validates = true;
        body = { required: true, content: { 'application/json': { schema: c.ref(a.schema) } } };
      } else if (!BODY_DOCS[r.key]) {
        fail('api_docs_body_unvalidated', `${r.key}: body argument without a ZodPipe and not in BODY_DOCS`);
      }
    }
  }
  const handDoc = BODY_DOCS[r.key];
  if (handDoc) {
    if (body) fail('api_docs_body_doc_conflict', `${r.key}: has a ZodPipe body and a BODY_DOCS entry`);
    if (handDoc.kind === 'oneOfShared') body = { required: true, description: handDoc.note, content: { 'application/json': { schema: { oneOf: handDoc.schemas.map((n) => c.named(n)) } } } };
    else if (handDoc.kind === 'binary') body = { required: true, description: handDoc.note, content: Object.fromEntries(handDoc.mediaTypes.map((t) => [t, { schema: { type: 'string', format: 'binary' } }])) };
    else body = { required: true, description: handDoc.note, content: { 'application/json': { schema: { 'x-mt-request-schema': 'undocumented' } } } };
    validates = true;
  }
  if (parameters.length) op.parameters = parameters;
  if (body) op.requestBody = body;

  // Responses.
  const code = r.httpCode ?? (r.method === 'POST' ? 201 : 200);
  const responses: Json = {};
  if (code === 204) responses['204'] = { description: 'Done; no content.' };
  else if (r.customResponse) responses[String(code)] = { description: 'Written by the handler itself: a file download or a redirect.', content: { '*/*': { schema: { type: 'string', format: 'binary' } } }, 'x-mt-response-schema': 'undocumented' };
  else if (r.contentType && !r.contentType.startsWith('application/json')) responses[String(code)] = { description: 'Success.', content: { [r.contentType.split(';')[0]!.trim()]: { schema: { type: 'string' } } }, 'x-mt-response-schema': 'undocumented' };
  else responses[String(code)] = { description: 'Success. The response body has no published schema yet.', content: { 'application/json': { schema: {} } }, 'x-mt-response-schema': 'undocumented' };
  const err = (status: string, name: string) => (responses[status] = { $ref: `#/components/responses/${name}` });
  if (malformed) err('400', 'BadRequest');
  if (m.type !== 'public') {
    err('401', 'Unauthorised');
    err('403', 'Forbidden');
  }
  if (r.args.some((a) => a.in === 'path') || r.flag || r.module) err('404', 'NotFound');
  if (validates) err('422', 'ValidationFailed');
  if (r.rateLimited) err('429', 'RateLimited');
  responses.default = { $ref: '#/components/responses/Error' };
  op.responses = responses;
  op.description = lines.join('\n\n');
  return op;
}

const openapiPath = (p: string) => p.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');

function finish(doc: Json): Json {
  const canonical = JSON.stringify({ ...doc, info: { ...doc.info, version: '' } });
  doc.info.version = createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  return doc;
}

/** Every $ref reachable from `node`. */
function refsIn(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const n of node) refsIn(n, out);
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.add(v);
      else refsIn(v, out);
    }
  }
  return out;
}

/** The two documents (plan sections 1 and 2): the full one for staff, and the public selection of it. */
export function buildDocuments(input: BuildInput): { full: Json; public: Json } {
  if (!input.partial) for (const k of Object.keys(BODY_DOCS)) if (!input.routes.some((r) => r.key === k)) fail('api_docs_body_doc_stale', `BODY_DOCS has ${k}, which is not a route`);
  if (!input.partial) for (const k of Object.keys(ALSO_REQUIRES)) if (!input.routes.some((r) => r.key === k && r.mark.type === 'permission')) fail('api_docs_also_requires_stale', `ALSO_REQUIRES has ${k}, which is not a route with a permission`);
  if (!input.partial) for (const k of Object.keys(REQUEST_WITHOUT_BODY)) if (!input.routes.some((r) => r.key === k)) fail('api_docs_request_list_stale', `REQUEST_WITHOUT_BODY has ${k}, which is not a route`);
  // Task 18.fix-1: a handler that changes something and takes the raw request could read a body nobody documented.
  for (const r of input.routes) {
    if (r.method === 'GET' || !r.readsRequest || DOC_EXCLUSIONS[r.key] || BODY_DOCS[r.key] || REQUEST_WITHOUT_BODY[r.key]) continue;
    if (r.args.some((a) => a.in === 'body')) continue;
    fail('api_docs_request_unclassified', `${r.key}: takes the request object and documents no body; add it to BODY_DOCS or REQUEST_WITHOUT_BODY`);
  }
  const c = new Components();
  const paths: Json = {};
  const publicPaths: Json = {};
  const seen = new Set<string>();
  for (const r of input.routes) {
    if (DOC_EXCLUSIONS[r.key]) continue;
    const op = operation(r, input, c);
    if (seen.has(op.operationId)) fail('api_docs_operation_id', `${r.key}: operationId ${op.operationId} is not unique`);
    seen.add(op.operationId);
    const p = openapiPath(r.path);
    (paths[p] ??= {})[r.method.toLowerCase()] = op;

    const scopable = r.mark.type === 'permission' && input.permissions.get(r.mark.key)?.apiKeyScopable === true;
    if (PUBLIC_DOC_ROUTES.includes(r.key) && r.mark.type === 'public') {
      (publicPaths[p] ??= {})[r.method.toLowerCase()] = op;
    } else if (scopable) {
      const key = (r.mark as { key: string }).key;
      const pub: Json = { ...op, security: [{ apiKey: [key] }], description: `An API key with the scope \`${key}\`.` };
      delete pub['x-mt-step-up'];
      (publicPaths[p] ??= {})[r.method.toLowerCase()] = pub;
    }
  }

  const schemes = {
    staffSession: { type: 'apiKey', in: 'cookie', name: input.staffCookie, description: 'The staff session the panel signs in with.' },
    customerSession: { type: 'apiKey', in: 'cookie', name: input.customerCookie, description: 'The customer session the website signs in with.' },
    apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'mtk_…', description: 'An API key created by staff in the panel. Its scopes are listed on each operation.' },
  };
  const base = (title: string, description: string): Json => ({
    openapi: '3.1.0',
    info: { title, version: '', description: `${description}\n\n${INTRO}` },
    servers: [{ url: '/api' }],
  });

  const full = finish({
    ...base(`${input.brandName} API`, 'Every operation of the API, for staff. Operations marked with a permission need a staff session with that permission.'),
    tags: [...new Set(input.routes.filter((r) => !DOC_EXCLUSIONS[r.key]).map((r) => r.tag))].sort().map((name) => ({ name })),
    paths,
    components: { schemas: c.schemas, responses: ERROR_RESPONSES, securitySchemes: schemes },
    'x-mt-try-it-out': input.production ? [] : ['get'],
  });

  // The public selection keeps only the components it references (no shape of an admin body leaks through).
  const refs = refsIn(publicPaths);
  const pending = [...refs];
  const responses: Json = {};
  const schemas: Json = {};
  while (pending.length) {
    const ref = pending.pop()!;
    const [, , kind, name] = ref.split('/') as [string, string, string, string];
    const target = kind === 'responses' ? responses : schemas;
    if (target[name]) continue;
    target[name] = full.components[kind][name] ?? fail('api_docs_ref', `Unresolved ${ref}`);
    for (const r of refsIn(target[name])) if (!refs.has(r)) {
      refs.add(r);
      pending.push(r);
    }
  }
  const pubTags = new Set<string>();
  for (const ops of Object.values(publicPaths)) for (const op of Object.values(ops as Json)) for (const t of (op as Json).tags) pubTags.add(t);
  const publicDoc = finish({
    ...base(`${input.brandName} public API`, 'The published catalogue and content, which anyone can read, and the operations an API key can call with its scopes.'),
    tags: [...pubTags].sort().map((name) => ({ name })),
    paths: publicPaths,
    components: { schemas, responses, securitySchemes: { apiKey: schemes.apiKey } },
    'x-mt-try-it-out': ['get'],
  });
  return { full, public: publicDoc };
}
