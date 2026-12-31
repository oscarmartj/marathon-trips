import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/platform/config/config';

// Task 21.2: what the API needs before it starts with live mail, and what it refuses for SMTP credentials.
const key = () => randomBytes(32).toString('base64url');
const env = (APP_ENV: string, extra: Record<string, string> = {}): Record<string, string> => ({
  APP_ENV, DATABASE_URL: 'postgresql://mt_app:x@db:5432/marathon_trips', WEB_ORIGIN: 'https://trips.example.com', API_BASE_URL: 'https://trips.example.com/api',
  EMAIL_HASH_KEY: key(), FILE_SIGNING_KEY: key(), AUTH_HMAC_KEY: key(), APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), ...extra,
});
const SMTP = { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'mailer', SMTP_PASSWORD: 'a-very-secret-password', SMTP_TLS: 'starttls' };
const live = { MAIL_MODE: 'live', MAIL_FROM: 'Tabiso Run <no-reply@tabisorun.com.au>', ...SMTP };
const failure = (e: Record<string, string>): string => {
  try {
    loadConfig(e);
    return '';
  } catch (err) {
    return (err as Error).message;
  }
};

describe.each(['production', 'staging'])('SMTP settings in %s', (APP_ENV) => {
  it.each(['starttls', 'implicit'])('live mail starts with host, user, password and %s', (SMTP_TLS) => {
    expect(loadConfig(env(APP_ENV, { ...live, SMTP_TLS }))).toMatchObject({ SMTP_TLS, SMTP_USER: 'mailer', SMTP_HOST: 'smtp.example.com' });
  });

  it.each(['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_TLS'])('live mail refuses to start without %s, missing or empty', (name) => {
    const { [name]: _omit, ...without } = env(APP_ENV, live);
    for (const e of [without, { ...without, [name]: '' }]) {
      const message = failure(e);
      expect(message).toMatch(new RegExp(`check .*${name}`));
      expect(message).not.toContain(SMTP.SMTP_PASSWORD);
    }
  });

  it.each(['', 'Tabiso Run <no-reply@example.test>', 'no-reply@example.com', 'a@mail.example.org', 'Tabiso <a@host.invalid>', 'a@localhost', 'not-an-address'])(
    'live mail refuses a sender no provider would accept: %j', (MAIL_FROM) => {
      const { MAIL_FROM: _omit, ...without } = env(APP_ENV, live);
      expect(failure(MAIL_FROM ? { ...without, MAIL_FROM } : without)).toMatch(/check .*MAIL_FROM/);
    });

  it('live mail refuses an unencrypted mode', () => {
    expect(failure(env(APP_ENV, { ...live, SMTP_TLS: 'none' }))).toMatch(/check .*SMTP_TLS/);
  });

  it('credentials are never sent unencrypted, live or not', () => {
    expect(failure(env(APP_ENV, { ...SMTP, SMTP_TLS: 'none' }))).toMatch(/check .*SMTP_TLS/);
  });

  it('mail that stays on a mailbox needs none of them', () => {
    expect(loadConfig(env(APP_ENV))).toMatchObject({ MAIL_MODE: 'catch', SMTP_HOST: 'localhost', SMTP_TLS: 'none', SMTP_PORT: 1025 });
    expect(loadConfig(env(APP_ENV, { SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', SMTP_TLS: 'starttls' }))).toMatchObject({ SMTP_HOST: 'localhost' });
  });
});

describe('SMTP settings everywhere', () => {
  it.each(['development', 'test', 'ci'])('%s starts with live mail and no provider (the guard ignores live there)', (APP_ENV) => {
    expect(loadConfig({ APP_ENV, DATABASE_URL: 'postgresql://x', MAIL_MODE: 'live' }).SMTP_TLS).toBe('none');
  });

  it('a user without a password, or the reverse, is refused', () => {
    expect(failure({ APP_ENV: 'development', DATABASE_URL: 'postgresql://x', SMTP_USER: 'mailer' })).toMatch(/check .*SMTP_PASSWORD/);
    expect(failure({ APP_ENV: 'development', DATABASE_URL: 'postgresql://x', SMTP_PASSWORD: 'a-very-secret-password' })).toMatch(/check .*SMTP_USER/);
  });

  it('an unknown TLS mode is refused without echoing any value', () => {
    const message = failure(env('production', { ...live, SMTP_TLS: 'ssl3-please' }));
    expect(message).toMatch(/check .*SMTP_TLS/);
    expect(message).not.toMatch(/ssl3-please|a-very-secret-password/);
  });
});
