// Task 24.5: the service that opens every stored secret, to change their key, belongs to the console and to the start-up. No
// route may reach it, neither its controller nor anything that controller uses, however far down.
import { join, resolve } from 'node:path';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_COLUMNS } from '../../src/platform/crypto/encrypted-columns';
import { SecretKeysService } from '../../src/platform/crypto/secret-keys.service';
import { SystemMonitorService } from '../../src/platform/monitor/system-monitor.service';
import { PlatformModule } from '../../src/platform/platform.module';
import { readSources } from '../conventions/module-boundaries';
import { makeApp, type TestApp } from '../support/auth';

vi.setConfig({ hookTimeout: 120_000 });

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(async () => {
  await t.close();
});

type Token = unknown;
const nameOf = (token: Token) => (typeof token === 'function' ? token.name : String(token));

/** What the application gives to a class or a factory when it makes it. */
function graph() {
  const uses = new Map<Token, Token[]>();
  const controllers: Token[] = [];
  const entries: Token[] = [];
  const plain = (d: unknown): Token => {
    const inner = d && typeof d === 'object' && 'token' in d ? (d as { token: Token }).token : d;
    return inner && typeof inner === 'object' && 'forwardRef' in inner ? (inner as { forwardRef: () => Token }).forwardRef() : inner;
  };
  for (const m of t.app.get(ModulesContainer).values()) {
    for (const [kind, list] of [['controller', m.controllers], ['provider', m.providers], ['provider', m.injectables]] as const) {
      for (const [token, w] of list) {
        const type = w.metatype as (abstract new (...a: never[]) => unknown) | null;
        const made = w.inject ?? (typeof type === 'function' ? [...((Reflect.getMetadata('self:paramtypes', type) ?? []) as Array<{ param: Token }>).map((p) => p.param), ...((Reflect.getMetadata('design:paramtypes', type) ?? []) as Token[]), ...((Reflect.getMetadata('self:properties_metadata', type) ?? []) as Array<{ type: Token }>).map((p) => p.type)] : []);
        uses.set(token, [...(uses.get(token) ?? []), ...made.map(plain)]);
        if (kind === 'controller') controllers.push(token);
        // Guards, interceptors, pipes and filters run on requests too, whether global or of one route.
        if (list === m.injectables || /^APP_(GUARD|INTERCEPTOR|PIPE|FILTER)/.test(String(token))) entries.push(token);
      }
    }
  }
  return { uses, controllers, entries };
}

function pathTo(target: Token, starts: Token[], uses: Map<Token, Token[]>): string | null {
  const seen = new Set<Token>(starts);
  const queue = starts.map((s) => ({ token: s, path: nameOf(s) }));
  for (let next = queue.shift(); next; next = queue.shift()) {
    for (const u of uses.get(next.token) ?? []) {
      if (u === target) return `${next.path} > ${nameOf(u)}`;
      if (!seen.has(u)) { seen.add(u); queue.push({ token: u, path: `${next.path} > ${nameOf(u)}` }); }
    }
  }
  return null;
}

describe('the service that changes the encryption key', () => {
  it('is reached by no controller, guard, interceptor, pipe or filter', () => {
    const { uses, controllers, entries } = graph();
    expect(controllers.length).toBeGreaterThan(20);
    // The walk does follow what a route uses: the monitor is two steps from one.
    expect(pathTo(SystemMonitorService, controllers, uses)).toBe('SystemController > SystemMonitorService');
    expect(uses.get(SecretKeysService)?.length).toBeGreaterThan(0);
    expect(pathTo(SecretKeysService, [...controllers, ...entries], uses)).toBeNull();
  });

  it('has no other name, and neither has the list of columns: nothing in the application is given them, to be asked for by a token', () => {
    const { uses } = graph();
    const givenTo = (target: Token) => [...uses].filter(([, list]) => list.includes(target)).map(([token]) => nameOf(token));
    // An alias (useExisting) or a factory that takes it would be one more here, whatever its own name is.
    expect(givenTo(SecretKeysService)).toEqual([]);
    expect(givenTo(ENCRYPTED_COLUMNS)).toEqual(['SecretKeysService']);
  });

  it('is not offered to other modules, and only the console and the start-up name it', () => {
    expect((Reflect.getMetadata('exports', PlatformModule) as unknown[]).includes(SecretKeysService)).toBe(false);
    expect(Reflect.getMetadata('controllers', PlatformModule) ?? []).toEqual([]);
    const files = readSources(join(resolve(__dirname, '../..'), 'src')).filter((f) => /SecretKeysService|secret-keys\.service/.test(f.text)).map((f) => f.name).sort();
    // secret-health.ts names it in a comment: it holds the counts the service leaves for the monitor.
    expect(files).toEqual(['cli.ts', 'main.ts', 'platform/crypto/secret-health.ts', 'platform/crypto/secret-keys.service.ts', 'platform/platform.module.ts']);
  });
});
