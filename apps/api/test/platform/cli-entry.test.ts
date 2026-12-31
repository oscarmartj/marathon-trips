// Task 24.13: an order that dies before its own handling still says so. The entry point as a real process.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('a console order that fails before it can answer', () => {
  it('ends with code 1 and one fixed line: the error class and code, nothing a library wrote', () => {
    // Without APP_ENV the configuration is refused, outside any order's own error handling.
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: 'postgresql://someone:do-not-print@localhost:1/none' };
    delete env.APP_ENV;
    const run = spawnSync('pnpm', ['--silent', 'cli', 'claims:report'], { cwd: resolve(__dirname, '../..'), env, encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`.trim()).toMatch(/^The command failed \([A-Za-z]+, [a-z0-9_]+\)\. Nothing more is printed; check the server's configuration and logs\.$/);
    expect(`${run.stdout}${run.stderr}`).not.toContain('do-not-print');
  }, 60_000);
});
