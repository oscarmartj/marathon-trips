// Tasks 24.13 and 24.11: a console order that fails says so once. The entry point as a real process.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const API = resolve(__dirname, '../..');
const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: 'postgresql://someone:do-not-print@localhost:1/none' };
  // Without APP_ENV the configuration is refused, before the order reaches anything else.
  delete e.APP_ENV;
  return e;
};
const lines = (text: string) => text.split('\n').filter((l) => l.trim() !== '');
const ARGS = ['claims:report', '--email', 'do-not-print@example.test'];

describe('a console order that fails before it can answer', () => {
  it('ends with code 1, one line on the log and one on screen, with nothing a library or the caller wrote', () => {
    const run = spawnSync('pnpm', ['--silent', 'cli', ...ARGS], { cwd: API, env: env(), encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(lines(run.stdout)).toEqual(['Invalid configuration: check APP_ENV']);
    expect(lines(run.stderr)).toHaveLength(1);
    expect(run.stderr).toContain('command failed');
    expect(run.stderr).not.toContain('Invalid configuration');
    expect(`${run.stdout}${run.stderr}`).not.toMatch(/do-not-print|postgresql:|someone|localhost/);
  }, 60_000);

  it('still says so when its own handling cannot write to the screen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-entry-'));
    try {
      const broken = join(dir, 'broken-screen.cjs');
      writeFileSync(broken, "console.log = () => { throw new TypeError('do-not-print'); };\n");
      const run = spawnSync(join(API, 'node_modules/.bin/tsx'), ['--require', broken, 'src/cli.ts', ...ARGS], { cwd: API, env: env(), encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stdout).toBe('');
      expect(lines(run.stderr)).toHaveLength(2);
      expect(lines(run.stderr)[1]).toBe("The command failed (TypeError, unexpected_error). Nothing more is printed; check the server's configuration and logs.");
      expect(`${run.stdout}${run.stderr}`).not.toMatch(/do-not-print|postgresql:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
