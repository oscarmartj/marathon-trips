import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BROWSER_SECRET_MAX, BROWSER_SECRET_MIN, BROWSER_SECRET_PATTERN, isBrowserSecret } from './browser-secret';
import { embeddedPaymentViewSchema } from './schemas/payments';

/** The shape of a real one (invented value): percent-encoded base64 after the session's id. */
const REAL = `cs_test_a1${'B2c3'.repeat(14)}_secret_${encodeURIComponent(`fidkdWxOYHwnPyd1blpxYHZxWjA0${'++//Kzav'.repeat(30)}Pw==`)}`;

describe('the browser secret is opaque', () => {
  it('takes a real-shaped one, and any other visible token, without looking for a prefix', () => {
    expect(REAL).toMatch(/%2B/);
    expect(REAL).toMatch(/%2F/);
    expect(REAL).toMatch(/%3D/);
    expect(REAL.length).toBeGreaterThan(300);
    for (const v of [REAL, decodeURIComponent(REAL), 'x'.repeat(BROWSER_SECRET_MIN), 'x'.repeat(BROWSER_SECRET_MAX), 'some.other~token:v2/abc+def==?&#@!$*(),;[]{}|^']) expect(isBrowserSecret(v), v.slice(0, 40)).toBe(true);
  });

  it('refuses only what is unsafe to carry or cannot be one', () => {
    const at = (c: string) => `${'a'.repeat(20)}${c}${'b'.repeat(20)}`;
    for (const c of [' ', '\t', '\n', '\r', '\0', '\u007f', '"', "'", '`', '<', '>', '\\', 'é', '\u2028']) expect(isBrowserSecret(at(c)), JSON.stringify(c)).toBe(false);
    // Every visible ASCII character is decided by that list alone.
    for (let i = 0x21; i < 0x7f; i++) expect(isBrowserSecret(at(String.fromCharCode(i))), String.fromCharCode(i)).toBe(!`"'\`<>\\`.includes(String.fromCharCode(i)));
    for (const v of ['', 'x'.repeat(BROWSER_SECRET_MIN - 1), 'x'.repeat(BROWSER_SECRET_MAX + 1), `${REAL}\n`, null, undefined, 42, { toString: () => REAL }]) expect(isBrowserSecret(v)).toBe(false);
  });

  it('is_the_only_definition: the contract uses it, and no other file of the three packages has a pattern of its own', () => {
    const mount = (clientSecret: string) => embeddedPaymentViewSchema.safeParse({ status: 'requires_action', amountMinor: '100', currency: 'AUD', component: 'stripe', mount: { component: 'stripe', clientSecret, publishableKey: `pk_test_${'c'.repeat(24)}` } }).success;
    for (const v of [REAL, `${REAL} `, 'short', 'x'.repeat(BROWSER_SECRET_MAX + 1), '"'.repeat(20)]) expect(mount(v), v.slice(0, 20)).toBe(isBrowserSecret(v));
    const root = join(__dirname, '..', '..', '..');
    const files = (d: string): string[] => readdirSync(d).flatMap((f) => (f === 'node_modules' || f === 'generated' ? [] : statSync(join(d, f)).isDirectory() ? files(join(d, f)) : /(?<!\.test)\.tsx?$/.test(f) ? [join(d, f)] : []));
    const own = ['packages/shared/src', 'apps/api/src', 'apps/web/src'].flatMap((d) => files(join(root, d))).filter((f) => {
      const src = readFileSync(f, 'utf8');
      // A regular expression on a line about a client secret, or the pattern the four copies had.
      return src.split('\n').some((l) => (/client_?secret/i.test(l) && /\/\^|regex\(|new RegExp/.test(l) && !/BROWSER_SECRET_PATTERN/.test(l) && !/SANDBOX/.test(l)) || /\{16,512\}/.test(l));
    }).map((f) => relative(root, f));
    // The simulator's frame token is a piece of an address of ours, not a gateway's secret: strict, and in its own two places.
    expect(own.sort()).toEqual(['apps/api/src/modules/payments/core/attempts.service.ts', 'apps/web/src/lib/embedded-page.ts']);
    expect(BROWSER_SECRET_PATTERN.flags).toBe('');
  });
});
