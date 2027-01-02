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
const ADDRESS_LINE = 'Refusing to start: SITE_ADDRESS must be the host name only (no https://, no trailing dot or slash, one name) and WEB_ORIGIN must be https:// followed by that same name (API_BASE_URL is built from SITE_ADDRESS)';
const message = (env: Record<string, string>): string => {
  try {
    loadConfig(env);
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
const badAddress = (env: Record<string, string>) => expect(message(env), env.API_BASE_URL).toBe(ADDRESS_LINE);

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
    badAddress({ ...good(), WEB_ORIGIN: 'http://trips.example.com' });
    // With no API_BASE_URL at all, nothing but the web origin's own check names WEB_ORIGIN.
    const { API_BASE_URL: _omit, ...without } = good();
    refused({ ...without, WEB_ORIGIN: 'http://trips.example.com' }, 'WEB_ORIGIN');
  });

  it.each(['production', 'staging'])('refuses both addresses in http:// in %s', (APP_ENV) => {
    badAddress({ ...good(), APP_ENV, WEB_ORIGIN: 'http://trips.example.com', API_BASE_URL: 'http://trips.example.com/api' });
  });

  it('refuses an API_BASE_URL that is not an address in development', () => {
    refused({ APP_ENV: 'development', DATABASE_URL: 'postgresql://x', API_BASE_URL: 'not an address' }, 'API_BASE_URL');
  });

  it.each(['production', 'staging'])('refuses a missing, empty or plain-http API_BASE_URL in %s (links sent in mail are built from it)', (APP_ENV) => {
    const { API_BASE_URL: _omit, ...without } = good();
    refused({ ...without, APP_ENV }, 'API_BASE_URL');
    refused({ ...good(), APP_ENV, API_BASE_URL: '' }, 'API_BASE_URL');
    badAddress({ ...good(), APP_ENV, API_BASE_URL: 'http://trips.example.com/api' });
    badAddress({ ...good(), APP_ENV, API_BASE_URL: 'http://localhost:4000' });
    expect(loadConfig({ ...good(), APP_ENV }).API_BASE_URL).toBe('https://trips.example.com/api');
  });

  it.each(['production', 'staging'])('refuses an API_BASE_URL with a query, a fragment, a trailing slash, another origin or another path in %s', (APP_ENV) => {
    for (const API_BASE_URL of [
      'https://trips.example.com/api?x=1', 'https://trips.example.com/api?', 'https://trips.example.com/api#x', 'https://trips.example.com/api/',
      'https://other.example.com/api', 'https://trips.example.com:8443/api', 'https://trips.example.com', 'https://trips.example.com/other',
    ]) badAddress({ ...good(), APP_ENV, API_BASE_URL });
  });

  // What the compose files make of the env file: API_BASE_URL is https://${SITE_ADDRESS}/api.
  const deployed = (SITE_ADDRESS: string, WEB_ORIGIN: string) => ({ ...good(), WEB_ORIGIN, API_BASE_URL: `https://${SITE_ADDRESS}/api` });

  it.each([
    ['with https://', 'https://trips.example.com', 'https://trips.example.com'],
    ['with http://', 'http://trips.example.com', 'https://trips.example.com'],
    ['with a trailing dot', 'trips.example.com.', 'https://trips.example.com'],
    ['with a trailing slash', 'trips.example.com/', 'https://trips.example.com'],
    ['with two names', 'trips.example.com, www.trips.example.com', 'https://trips.example.com'],
    ['with two names and no space', 'trips.example.com,www.trips.example.com', 'https://trips.example.com'],
    ['different from WEB_ORIGIN', 'www.trips.example.com', 'https://trips.example.com'],
    ['right, with a plain-http WEB_ORIGIN', 'trips.example.com', 'http://trips.example.com'],
  ])('a SITE_ADDRESS %s is refused with one line naming what to edit', (_name, site, origin) => {
    badAddress(deployed(site, origin));
    badAddress({ ...deployed(site, origin), APP_ENV: 'staging' });
  });

  it.each([
    ['trips.example.com', 'https://trips.example.com/'], ['www.trips.example.com', 'https://www.trips.example.com'], ['TRIPS.example.com', 'https://trips.example.com'],
    ['trips.example.com:443', 'https://trips.example.com'], ['trips.example.com:8443', 'https://trips.example.com:8443'], ['1.2.3.4.sslip.io', 'https://1.2.3.4.sslip.io'],
    ['m\u00e1laga.example.com', 'https://m\u00e1laga.example.com'],
  ])('a SITE_ADDRESS %s with WEB_ORIGIN %s starts', (site, origin) => {
    expect(message(deployed(site, origin))).toBe('');
  });

  it('the address line names other bad variables too, without repeating WEB_ORIGIN or showing a value', () => {
    const env = { ...deployed('a b', 'http://trips.example.com'), AUTH_HMAC_KEY: 'short-secret' };
    const line = message({ ...deployed('www.trips.example.com', 'http://trips.example.com'), TRUST_PROXY: 'true' });
    expect(line).toBe(`${ADDRESS_LINE}; also check TRUST_PROXY`);
    expect(message(env)).not.toContain('short-secret');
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

describe('the key that encrypts stored secrets, while it is being changed (task 24.5)', () => {
  const b64 = () => randomBytes(32).toString('base64');
  const load = (env: Record<string, string>) => {
    try {
      loadConfig(env);
      return 'loaded';
    } catch (e) {
      return (e as Error).message;
    }
  };
  const GUIDE = '(docs/deploy/guide.md, "Cambiar la clave de cifrado")';

  it.each(['production', 'staging', 'development'])('refuses an unclear pair of keys in %s, in one line that names the variable and never its value', (APP_ENV) => {
    const current = b64();
    const previous = b64();
    const env = { ...good(), APP_ENV, APP_ENCRYPTION_KEY: current, APP_ENCRYPTION_KEY_VERSION: '2' };
    const cases: Array<[Record<string, string>, string]> = [
      [{ APP_ENCRYPTION_KEY_PREVIOUS: previous }, 'APP_ENCRYPTION_KEY_PREVIOUS is set without APP_ENCRYPTION_KEY_PREVIOUS_VERSION'],
      [{ APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '1' }, 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION is set without APP_ENCRYPTION_KEY_PREVIOUS'],
      [{ APP_ENCRYPTION_KEY_PREVIOUS: previous, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '2' }, 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION is the same number as APP_ENCRYPTION_KEY_VERSION'],
      [{ APP_ENCRYPTION_KEY_PREVIOUS: current, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '1' }, 'APP_ENCRYPTION_KEY_PREVIOUS is the same key as APP_ENCRYPTION_KEY'],
      ...['too-short', previous.slice(0, -1), `${previous} `, Buffer.alloc(31, 1).toString('base64')].map((bad): [Record<string, string>, string] => [{ APP_ENCRYPTION_KEY_PREVIOUS: bad, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '1' }, 'APP_ENCRYPTION_KEY_PREVIOUS is not base64 of exactly 32 bytes']),
      ...['0', '-1', '1.5', 'one', '01', '2147483648'].map((bad): [Record<string, string>, string] => [{ APP_ENCRYPTION_KEY_PREVIOUS: previous, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: bad }, 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION is not a whole number from 1 up']),
    ];
    for (const [over, what] of cases) {
      const message = load({ ...env, ...over });
      expect(message).toBe(`Refusing to start: ${what} ${GUIDE}`);
      for (const value of [current, previous]) expect(message).not.toContain(value.slice(0, 12));
    }
    expect(load({ ...env, APP_ENCRYPTION_KEY_VERSION: '2147483648' })).toBe('Invalid configuration: check APP_ENCRYPTION_KEY_VERSION');
  });

  it('refuses the published development key and another key of the server as the previous one', () => {
    const env = { ...good(), APP_ENCRYPTION_KEY_VERSION: '2', APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '1' };
    expect(load({ ...env, APP_ENCRYPTION_KEY_PREVIOUS: Buffer.from('dev-only-encryption-key-32-bytes').toString('base64') })).toMatch(/PREVIOUS is the published development key/);
    const shared = b64();
    expect(load({ ...env, AUTH_HMAC_KEY: shared, APP_ENCRYPTION_KEY_PREVIOUS: shared })).toMatch(/PREVIOUS is the same value as AUTH_HMAC_KEY/);
  });

  it('accepts a clear pair, up or down; a blank variable, as Compose passes it, means "not set"', () => {
    const previous = b64();
    const pair = loadConfig({ ...good(), APP_ENCRYPTION_KEY_VERSION: '1', APP_ENCRYPTION_KEY_PREVIOUS: previous, APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '2' });
    expect(pair.APP_ENCRYPTION_PREVIOUS).toEqual({ key: Buffer.from(previous, 'base64'), version: 2 });
    expect(Object.keys(pair).filter((k) => k.startsWith('APP_ENCRYPTION_KEY_PREVIOUS'))).toEqual([]);
    const blank = loadConfig({ ...good(), APP_ENCRYPTION_KEY_VERSION: '', APP_ENCRYPTION_KEY_PREVIOUS: '', APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '' });
    expect([blank.APP_ENCRYPTION_KEY_VERSION, blank.APP_ENCRYPTION_PREVIOUS]).toEqual([1, null]);
  });
});
