// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 9): the stored copy of an event without the
// browser's secret, with every other byte as received.
import { describe, expect, it } from 'vitest';
import { fakeClientSecret } from '../../contract/subjects/stripe-fake';
import { secretLeaks } from '../../support/secret-forms';
import { BROWSER_SECRET_KEYS, redactBrowserSecrets } from '../../../src/modules/payments/core/browser-secrets';

const r = (s: string) => redactBrowserSecrets(Buffer.from(s, 'utf8'));
const text = (s: string) => {
  const out = r(s);
  if (out.kind !== 'redacted') throw new Error(`not redacted: ${out.kind}`);
  return out.body.toString('utf8');
};

describe('redactBrowserSecrets', () => {
  it('the closed list is client_secret only', () => {
    expect(BROWSER_SECRET_KEYS).toEqual(['client_secret']);
  });

  it('replaces_the_string_value_only, at any depth, and keeps every other byte (decimals and big integers as sent)', () => {
    const body = '{"id":"evt_1","data":{"object":{"client_secret":"cs_test_a_secret_b","amount":12.500,"big":12345678901234567890123,"nested":[{"client_secret" :  "x\\"y"}]}}}';
    expect(text(body)).toBe('{"id":"evt_1","data":{"object":{"client_secret":null,"amount":12.500,"big":12345678901234567890123,"nested":[{"client_secret" :  null}]}}}');
    const out = r(body);
    expect(out.kind === 'redacted' && out.count).toBe(2);
  });

  it('removes_a_secret_of_the_real_shape (percent-encoded base64, hundreds of characters), whole and in every form', () => {
    const secret = fakeClientSecret('cs_test_a1B2');
    expect(secret.length).toBeGreaterThan(280);
    // As sent, and with the escapes JSON allows for the same text.
    for (const written of [JSON.stringify(secret), JSON.stringify(secret).replace(/%/g, '\\u0025')]) {
      const body = `{"id":"evt_1","data":{"object":{"id":"cs_test_a1B2","client_secret":${written},"amount_total":51237}}}`;
      expect(JSON.parse(body).data.object.client_secret).toBe(secret);
      const stored = text(body);
      expect(stored).toBe('{"id":"evt_1","data":{"object":{"id":"cs_test_a1B2","client_secret":null,"amount_total":51237}}}');
      expect(secretLeaks(stored, secret)).toEqual([]);
    }
  });

  it('never_touches_text_inside_a_string_value, a_null_or_a_non_string_value', () => {
    expect(r('{"note":"\\"client_secret\\":\\"abc\\"","client_secret":null}').kind).toBe('none');
    expect(r('{"client_secret":42,"x":{"client_secret":{"a":"b"}}}').kind).toBe('none');
    expect(r('{"secret":"keep","client_secret_hint":"keep"}').kind).toBe('none');
  });

  it('matches_an_escaped_member_name_as_json_reads_it', () => {
    expect(text('{"client\\u005fsecret":"s3cr3t"}')).toBe('{"client\\u005fsecret":null}');
  });

  it('is_unsafe_for_a_body_it_cannot_read: not json, not utf-8', () => {
    expect(r('not json "client_secret":"x"').kind).toBe('unsafe');
    expect(redactBrowserSecrets(Buffer.from([0x7b, 0xff, 0x7d])).kind).toBe('unsafe');
    expect(r('{"a":1}').kind).toBe('none');
  });
});
