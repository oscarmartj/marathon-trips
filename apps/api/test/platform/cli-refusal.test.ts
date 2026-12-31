// Task 24.5: an order run with a configuration that is not accepted says which variable to look at, in a process of its own as
// the person at the server runs it, and never what any variable holds.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000 });

const planted = 'postgresql://planted_user:planted_password@database.invalid:5432/planted_name';

function order(args: string[], over: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: planted, ...over };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: resolve(__dirname, '../..'), env, encoding: 'utf8' });
  const all = `${r.stdout}${r.stderr}`;
  return { code: r.status, printed: r.stdout.trim().split('\n').filter((l) => !l.includes('command failed {')), traces: all.split('\n').filter((l) => l.includes('command failed {')), all };
}

describe('an order with a refused configuration', () => {
  it.each([
    ['staff:create', ['staff:create', '--email', 'owner@example.test', '--owner']],
    ['maintenance:status', ['maintenance:status']],
    ['keys:status', ['keys:status']],
  ])('%s without APP_ENV names the variable, exits 1 and leaves one line in the log', (_name, args) => {
    const r = order(args, { APP_ENV: undefined });
    expect([r.code, r.printed]).toEqual([1, ['Invalid configuration: check APP_ENV']]);
    expect(r.traces).toHaveLength(1);
    expect(r.all).not.toMatch(/planted_/);
  });

  it('says the whole line of a key that is not clear, without the key', () => {
    const key = randomBytes(32).toString('base64');
    const r = order(['staff:reset', '--email', 'owner@example.test'], { APP_ENV: 'test', APP_ENCRYPTION_KEY_PREVIOUS: key });
    expect([r.code, r.printed]).toEqual([1, ['Refusing to start: APP_ENCRYPTION_KEY_PREVIOUS is set without APP_ENCRYPTION_KEY_PREVIOUS_VERSION (docs/deploy/guide.md, "Cambiar la clave de cifrado")']]);
    expect(r.all).not.toContain(key);
    expect(r.all).not.toMatch(/planted_/);
  });
});
