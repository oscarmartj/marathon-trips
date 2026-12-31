import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// Task 24.7: the address in a marketing email's List-Unsubscribe header, through the web app's /api proxy (the public door
// in staging and production), as a mail provider calls it: no cookie, no Origin, no CSRF header (RFC 8058).
const apiDir = join(__dirname, '..', '..', 'api');
const script = <T>(...args: string[]): T =>
  JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-marketing-mail.ts', ...args], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as T;
const scope = (email: string) => script<{ scope: string | null }>('--state', email).scope;

test('one_click_unsubscribe_through_the_web_proxy', async ({ request, baseURL }) => {
  test.setTimeout(120_000);
  const mine = script<{ email: string; headers: Record<string, string> }>();
  const other = script<{ email: string; headers: Record<string, string> }>();
  expect(mine.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  // Locally the header points at the API itself; deployments set it to https://<site>/api/..., which is this path.
  const path = `/api${new URL(mine.headers['List-Unsubscribe']!.slice(1, -1)).pathname}`;

  const opened = await request.get(path, { maxRedirects: 0 });
  expect(opened.status()).toBe(303);
  expect(opened.headers().location).toBe(`${baseURL}/unsubscribe#ref=${path.split('/').at(-1)}`);
  expect(scope(mine.email)).toBeNull();

  const posted = await request.post(path, { form: { 'List-Unsubscribe': 'One-Click' } });
  expect(posted.status()).toBe(200);
  expect(scope(mine.email)).toBe('marketing');
  expect(scope(other.email)).toBeNull();
});
