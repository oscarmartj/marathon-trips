// Task 24.7: "config:check" validates the deployment variables as the API will at start-up, before anything is stopped.
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli';

const key = () => randomBytes(32).toString('base64url');
/** A production environment whose database does not exist: the order must not try to reach it. */
const stub = (over: Record<string, string> = {}) => {
  const env = {
    APP_ENV: 'production', DATABASE_URL: 'postgresql://mt_app:x@database.invalid:5432/none', WEB_ORIGIN: 'https://trips.example.com',
    API_BASE_URL: 'https://trips.example.com/api', EMAIL_HASH_KEY: key(), FILE_SIGNING_KEY: key(), AUTH_HMAC_KEY: key(),
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), TRUST_PROXY: 'uniquelocal', COOKIE_SECURE: 'true', MAIL_MODE: 'catch', SMTP_TLS: 'starttls',
    SMTP_USER: '', SMTP_PASSWORD: '', ...over,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};
const run = async () => {
  const lines: string[] = [];
  const code = await runCli(['config:check'], (line) => lines.push(line));
  return { code, lines };
};

afterEach(() => vi.unstubAllEnvs());

describe('config:check', () => {
  it('exits 0 for a configuration the API would start with, without reaching the database', async () => {
    stub();
    expect(await run()).toEqual({ code: 0, lines: ['Configuration ok: the API would start with these variables.'] });
  });

  it('exits 1 with the line the API would print', async () => {
    stub({ API_BASE_URL: 'https://https://trips.example.com/api' });
    const r = await run();
    expect(r.code).toBe(1);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^Refusing to start: SITE_ADDRESS must be the host name only/);
  });

  it('names any other bad variable, never its value', async () => {
    stub({ FILE_SIGNING_KEY: 'too-short' });
    expect(await run()).toEqual({ code: 1, lines: ['Invalid configuration: check FILE_SIGNING_KEY'] });
  });

  it('says the line the API would refuse with when the encryption key being changed is not clear (task 24.5)', async () => {
    const previous = randomBytes(32).toString('base64');
    stub({ APP_ENCRYPTION_KEY_VERSION: '1', APP_ENCRYPTION_KEY_PREVIOUS: previous, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '1' });
    const r = await run();
    expect(r.code).toBe(1);
    expect(r.lines).toEqual(['Refusing to start: APP_ENCRYPTION_KEY_PREVIOUS_VERSION is the same number as APP_ENCRYPTION_KEY_VERSION (docs/deploy/guide.md, "Cambiar la clave de cifrado")']);
  });
});
