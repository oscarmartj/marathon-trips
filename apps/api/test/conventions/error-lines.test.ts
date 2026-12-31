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
 */
const SRC = resolve(__dirname, '../../src');

interface Found { file: string; name: string; base: string; exported: boolean }
const found: Found[] = [];
const filters: string[] = [];

function read(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'generated') read(path);
      continue;
    }
    if (!path.endsWith('.ts')) continue;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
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

  it('there is one exception filter, so nothing answers for an error in its place', () => {
    expect(filters).toEqual(['platform/http/error.filter.ts Catch()']);
  });
});
