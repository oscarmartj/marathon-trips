import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/platform/config/config';

// Task 8.5 (S-05): outside development, test and ci, the API refuses configurations that would run with published keys,
// with one key reused for two purposes, with every address trusted as a proxy, or with a plain-http web origin.
const key = () => randomBytes(32).toString('base64url');
const good = () => ({
  APP_ENV: 'production', DATABASE_URL: 'postgresql://mt_app:x@db:5432/marathon_trips', WEB_ORIGIN: 'https://trips.example.com',
  API_BASE_URL: 'https://trips.example.com/api',
  EMAIL_HASH_KEY: key(), FILE_SIGNING_KEY: key(), AUTH_HMAC_KEY: key(), APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  TRUST_PROXY: 'uniquelocal',
});
const refused = (env: Record<string, string>, name: string) => expect(() => loadConfig(env)).toThrow(new RegExp(`check .*${name}`));

describe('production configuration refusals (S-05)', () => {
  it('a complete production configuration loads, and no error ever shows a value', () => {
    const env = good();
    expect(loadConfig(env).WEB_ORIGIN).toBe('https://trips.example.com');
    let message = '';
    try {
      loadConfig({ ...env, AUTH_HMAC_KEY: env.EMAIL_HASH_KEY });
    } catch (e) {
      message = String(e);
    }
    expect(message).toMatch(/Invalid configuration: check .*AUTH_HMAC_KEY/);
    expect(message).not.toContain(env.EMAIL_HASH_KEY);
  });

  it.each(['production', 'staging'])('refuses the published dev-only keys in %s', (APP_ENV) => {
    refused({ ...good(), APP_ENV, EMAIL_HASH_KEY: 'dev-only-email-hash-key-not-a-secret-0001' }, 'EMAIL_HASH_KEY');
    refused({ ...good(), APP_ENV, FILE_SIGNING_KEY: 'dev-only-file-signing-key-not-a-secret-01' }, 'FILE_SIGNING_KEY');
    refused({ ...good(), APP_ENV, AUTH_HMAC_KEY: 'dev-only-auth-hmac-key-not-a-secret-00001' }, 'AUTH_HMAC_KEY');
    refused({ ...good(), APP_ENV, APP_ENCRYPTION_KEY: Buffer.from('dev-only-encryption-key-32-bytes').toString('base64') }, 'APP_ENCRYPTION_KEY');
  });

  it('refuses one value used for two keys', () => {
    const env = good();
    refused({ ...env, AUTH_HMAC_KEY: env.EMAIL_HASH_KEY }, 'AUTH_HMAC_KEY');
    refused({ ...env, FILE_SIGNING_KEY: env.AUTH_HMAC_KEY }, 'FILE_SIGNING_KEY');
  });

  it('refuses a TRUST_PROXY that trusts (almost) every address, which would let any client choose its address', () => {
    for (const v of ['true', '0.0.0.0/0', '::/0', '0.0.0.0/0,::/0', '10.0.0.0/8,0.0.0.0/0', '1.0.0.0/4', '2000::/3', '99', '4', '0.0.0.0', '::', 'uniquelocal,', 'not-an-address', '10.0.0.0/x',
      // Review round 2: IPv4-mapped ranges that proxy-addr would turn into (nearly) every IPv4 address.
      '::ffff:0:0/96', '::ffff:0.0.0.0/96', '::ffff:0.0.0.0/97', '::ffff:0:0/103', '0:0:0:0:0:ffff:0:0/100', '::1/16', '::ffff:0:0/80', '::ffff:10.0.0.0/96']) {
      expect(() => loadConfig({ ...good(), TRUST_PROXY: v }), v).toThrow(/check .*TRUST_PROXY/);
    }
    for (const v of ['1', '3', 'uniquelocal', 'loopback', 'loopback,uniquelocal', '172.18.0.0/16', '10.0.0.0/8', '192.168.1.10', 'fd00::/16', 'false', '::ffff:0:0/104', '::ffff:10.0.0.0/104', '::ffff:172.18.0.0/112', '::ffff:10.0.0.1', '2001:db8::/32', '::1']) {
      expect(() => loadConfig({ ...good(), TRUST_PROXY: v }), v).not.toThrow();
    }
    expect(loadConfig({ ...good(), TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
  });

  it('refuses a web origin that is not https', () => {
    refused({ ...good(), WEB_ORIGIN: 'http://trips.example.com' }, 'WEB_ORIGIN');
  });

  it.each(['production', 'staging'])('refuses a missing, empty or plain-http API_BASE_URL in %s (links sent in mail are built from it)', (APP_ENV) => {
    const { API_BASE_URL: _omit, ...without } = good();
    refused({ ...without, APP_ENV }, 'API_BASE_URL');
    refused({ ...good(), APP_ENV, API_BASE_URL: '' }, 'API_BASE_URL');
    refused({ ...good(), APP_ENV, API_BASE_URL: 'http://trips.example.com/api' }, 'API_BASE_URL');
    refused({ ...good(), APP_ENV, API_BASE_URL: 'http://localhost:4000' }, 'API_BASE_URL');
    expect(loadConfig({ ...good(), APP_ENV }).API_BASE_URL).toBe('https://trips.example.com/api');
  });

  it.each(['production', 'staging'])('refuses an API_BASE_URL with a query, a fragment, a trailing slash, another origin or another path in %s', (APP_ENV) => {
    for (const API_BASE_URL of [
      'https://trips.example.com/api?x=1', 'https://trips.example.com/api?', 'https://trips.example.com/api#x', 'https://trips.example.com/api/',
      'https://other.example.com/api', 'https://trips.example.com:8443/api', 'https://trips.example.com', 'https://trips.example.com/other',
    ]) refused({ ...good(), APP_ENV, API_BASE_URL }, 'API_BASE_URL');
  });

  it('MEDIA_PROCESSING: compose passes it empty (on by default), and "off" switches uploads off', () => {
    expect(loadConfig({ ...good(), MEDIA_PROCESSING: '' }).MEDIA_PROCESSING).toBe('on');
    expect(loadConfig({ ...good(), MEDIA_PROCESSING: 'off' }).MEDIA_PROCESSING).toBe('off');
    refused({ ...good(), MEDIA_PROCESSING: 'no' }, 'MEDIA_PROCESSING');
  });

  it('development keeps its defaults, http://localhost and TRUST_PROXY=true', () => {
    const c = loadConfig({ APP_ENV: 'development', DATABASE_URL: 'postgresql://x', TRUST_PROXY: 'true' });
    expect(c.WEB_ORIGIN).toBe('http://localhost:3000');
    expect(c.TRUST_PROXY).toBe(true);
    expect(c.API_BASE_URL).toBe('http://localhost:4000');
  });

  it('a limit passed empty by compose means "not set": the default applies', () => {
    const empty = { API_KEY_RATE_LIMIT_PER_MINUTE: '', API_KEY_FAILED_PER_MINUTE: '', BOOKING_REQUESTS_PER_HOUR_PER_USER: '', BOOKING_REQUESTS_PER_HOUR_PER_IP: '' };
    expect(loadConfig({ ...good(), ...empty })).toMatchObject({ API_KEY_RATE_LIMIT_PER_MINUTE: 120, API_KEY_FAILED_PER_MINUTE: 30, BOOKING_REQUESTS_PER_HOUR_PER_USER: 10, BOOKING_REQUESTS_PER_HOUR_PER_IP: 30 });
    refused({ ...good(), API_KEY_RATE_LIMIT_PER_MINUTE: '0' }, 'API_KEY_RATE_LIMIT_PER_MINUTE');
  });
});
