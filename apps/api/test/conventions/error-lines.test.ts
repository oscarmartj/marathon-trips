import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import ts from 'typescript';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { traces } from '../../src/platform/errors/error-trace';
import { ApiError } from '../../src/platform/http/api-error';
import { ApiErrorFilter } from '../../src/platform/http/error.filter';
import { IdempotencyInProgressError, IdempotencyKeyReuseError } from '../../src/platform/idempotency/idempotency.service';

/**
 * Task 24.11: no error class of this application reaches the client as a failure without a line in the log. Every class
 * that extends an error is found in the sources and given to the filter; a new one is covered without touching this file.
 * The same goes for an `ApiError` of 500 or more, and for the console: a failed command ends in one place, which writes.
 */
const SRC = resolve(__dirname, '../../src');

interface Found { file: string; name: string; base: string; exported: boolean }
const found: Found[] = [];
const filters: string[] = [];
const sources: ts.SourceFile[] = [];

function read(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'generated') read(path);
      continue;
    }
    if (!path.endsWith('.ts')) continue;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    sources.push(source);
    const visit = (node: ts.Node): void => {
      if (ts.isDecorator(node) && /^(Catch|UseFilters)\(/.test(node.expression.getText())) filters.push(`${relative(SRC, path)} ${node.expression.getText()}`);
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        const base = node.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText();
        const exported = ts.isClassDeclaration(node) && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
        if (base) found.push({ file: path, name: node.name?.text ?? '(anonymous)', base, exported });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}
read(SRC);

/** The classes that are errors: they extend an error of the language or of Nest, or one of ours that does. */
const errorNames = new Set<string>();
for (let size = -1; size !== errorNames.size;) {
  size = errorNames.size;
  for (const c of found) if (/(Error|Exception)$/.test(c.base) || errorNames.has(c.base)) errorNames.add(c.name);
}
const classes = found.filter((c) => errorNames.has(c.name));

type Ctor = { prototype: object };
/** The class itself when it is exported; otherwise a stand-in on the same base, which the filter cannot tell apart. */
async function load(c: Found): Promise<Ctor> {
  if (c.exported) return ((await import(c.file)) as Record<string, Ctor>)[c.name]!;
  const base = classes.find((x) => x.name === c.base);
  const parent = base ? await load(base) : (globalThis as unknown as Record<string, Ctor>)[c.base]!;
  const stand = class extends (parent as unknown as ErrorConstructor) {};
  return Object.defineProperty(stand, 'name', { value: c.name });
}

function answer(err: unknown): { status: number; lines: string[] } {
  const lines: string[] = [];
  const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((line: unknown) => void lines.push(String(line)));
  let status = 0;
  const res = { setHeader: () => undefined, status: (s: number) => { status = s; return { json: () => undefined }; } };
  const req = { requestId: 'guard', method: 'GET', route: { path: '/guard' } };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) } as unknown as ArgumentsHost;
  traces.reset();
  new ApiErrorFilter().catch(err, host);
  spy.mockRestore();
  return { status, lines };
}

/** `ApiError` and every class that extends it, however far down. */
const apiErrors = new Set(['ApiError']);
for (let size = 0; size !== apiErrors.size;) {
  size = apiErrors.size;
  for (const c of found) if (apiErrors.has(c.base)) apiErrors.add(c.name);
}

/** Where a status and a code are given to an `ApiError`: `new` of it or of a subclass, and a subclass's `super`. */
function apiErrorSites(): Array<{ where: string; status: ts.Expression | undefined; code: ts.Expression | undefined }> {
  const own = new Set<string>(); // subclasses with a constructor of their own: their `super` says the status
  const sites: ReturnType<typeof apiErrorSites> = [];
  const news: ts.NewExpression[] = [];
  for (const source of sources) {
    const at = (n: ts.Node) => `${relative(SRC, source.fileName)}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const visit = (node: ts.Node, inside: string | undefined): void => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) inside = node.name?.text ?? '(anonymous)';
      if (ts.isConstructorDeclaration(node) && inside && inside !== 'ApiError' && apiErrors.has(inside)) own.add(inside);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword && inside && inside !== 'ApiError' && apiErrors.has(inside)) {
        sites.push({ where: at(node), status: node.arguments[0], code: node.arguments[1] });
      }
      if (ts.isNewExpression(node) && apiErrors.has(node.expression.getText().split('.').at(-1)!)) news.push(node);
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(source, undefined);
  }
  for (const n of news) {
    if (own.has(n.expression.getText().split('.').at(-1)!)) continue;
    const source = n.getSourceFile();
    const where = `${relative(SRC, source.fileName)}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    sites.push({ where, status: n.arguments?.[0], code: n.arguments?.[1] });
  }
  return sites;
}

/**
 * The answers of 500 and over that write no line, as on main before task 24.11. A new one does not go here without a
 * reason: it either writes a line or says why nobody needs one.
 */
const SILENT_5XX: Record<string, string> = {
  gateway_unavailable: '502: the gateway did not answer a refund; staff are told on screen and try again',
  provider_unavailable: '503: the payment service is not answering; the customer is asked to try again',
  payment_processing_delayed: '503: the payment is still being processed; the customer checks the booking again',
  maintenance: '503: the maintenance mode somebody switched on, on every request while it lasts',
  media_busy: '503: the image queue is full; the upload is tried again',
  media_processing_unavailable: '503: image uploads are switched off on this server',
  media_store_failed: '503: the image could not be saved; the person uploading is asked to try again',
};

/** HTTP errors of ours that are not `ApiError`: each states its own refusal. A new one is added here with its 4xx. */
const HTTP_REFUSALS: Record<string, [() => HttpException, number]> = {
  IdempotencyKeyReuseError: [() => new IdempotencyKeyReuseError(), 422],
  IdempotencyInProgressError: [() => new IdempotencyInProgressError(), 409],
};

describe('every error class of the application', () => {
  const plain: Array<[string, Ctor]> = [];
  const http: string[] = [];

  beforeAll(async () => {
    for (const c of classes) {
      const ctor = await load(c);
      if (ctor === ApiError || ctor.prototype instanceof ApiError) continue;
      if (ctor.prototype instanceof HttpException) http.push(c.name);
      else plain.push([`${relative(SRC, c.file)} ${c.name}`, ctor]);
    }
  }, 60_000);

  it('is found', () => {
    expect([...errorNames]).toEqual(expect.arrayContaining(['AppError', 'ApiError', 'LedgerKeyConflictError', 'CoverageFailedError', 'PricingError', 'SoldMeanwhile', 'IdempotencyKeyReuseError']));
  });

  it('leaves one line when it escapes a route, unless it is an HTTP answer', () => {
    expect(plain.length).toBeGreaterThan(10);
    for (const [name, ctor] of plain) {
      const err = Object.assign(Object.create(ctor.prototype) as object, { code: 'guard_code' });
      const { status, lines } = answer(err);
      expect({ name, status, lines: lines.length }).toEqual({ name, status: 500, lines: 1 });
      expect(lines[0]).toMatch(/^unhandled error \{/);
    }
  });

  it('an HTTP error that is not an ApiError is one of the written refusals', () => {
    expect([...http].sort()).toEqual(Object.keys(HTTP_REFUSALS).sort());
    for (const [make, status] of Object.values(HTTP_REFUSALS)) expect(answer(make()).status).toBe(status);
  });

  it('an ApiError of 500 or more writes a line, or is one of the written silent ones', () => {
    const sites = apiErrorSites();
    expect(sites.length).toBeGreaterThan(20);
    const silent = new Set<string>();
    for (const { where, status, code } of sites) {
      // A status that cannot be read here could be any: write it as a number where the error is made.
      expect({ where, status: status && ts.isNumericLiteral(status) }).toEqual({ where, status: true });
      const value = Number((status as ts.NumericLiteral).text);
      if (value < 500) continue;
      expect({ where, code: code && ts.isStringLiteral(code) }).toEqual({ where, code: true });
      const name = (code as ts.StringLiteral).text;
      if (answer(new ApiError(value, name, 'Fixed text')).lines.length === 0) silent.add(name);
    }
    expect([...silent].sort()).toEqual(Object.keys(SILENT_5XX).sort());
  });

  it('there is one exception filter, so nothing answers for an error in its place', () => {
    expect(filters).toEqual(['platform/http/error.filter.ts Catch()']);
  });
});

describe('every console command', () => {
  /** `runCli` is where a failed command ends. These catches are the only others, and each says why it may be silent. */
  const REFUSALS = [
    "cli.ts print('The file is not a list from privacy:erasures-list')",
    "cli.ts print('The file is not a list from media:retirements-list')",
  ];

  it('a catch of a command writes the line or throws on, so no failure ends without one', () => {
    const quiet: string[] = [];
    let seen = 0;
    for (const source of sources) {
      const name = relative(SRC, source.fileName);
      if (name !== 'cli.ts' && !name.endsWith('/run.ts')) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isCatchClause(node)) {
          seen++;
          let speaks = false;
          const look = (n: ts.Node): void => {
            if (ts.isThrowStatement(n) || (ts.isCallExpression(n) && n.expression.getText() === 'traceCommandFailure')) speaks = true;
            ts.forEachChild(n, look);
          };
          look(node.block);
          if (!speaks) quiet.push(`${name} ${node.block.statements[0]?.getText().replace(/;$/, '') ?? '{}'}`);
        }
        // A rejection handler is a catch by another name; the one that ends the process is all there is.
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && (node.expression.name.text === 'catch' || (node.expression.name.text === 'then' && node.arguments.length > 1))) {
          if (!node.getText().startsWith('runCli(')) quiet.push(`${name} ${node.getText().slice(0, 80)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(seen).toBeGreaterThanOrEqual(4);
    expect(quiet).toEqual(REFUSALS);
  });
});
