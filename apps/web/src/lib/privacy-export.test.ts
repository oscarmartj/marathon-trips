import { describe, expect, it } from 'vitest';
import { firstAsk } from '@/components/account/customer-step-up';
import { fetchExport } from './privacy-export';

// Task 10.3 (review point 1): the data download and the step-up prompt act on what the API answers.

describe('the data download', () => {
  it('a step-up refusal comes back as an answer, never as a file to save', async () => {
    const fake = (async () => new Response(JSON.stringify({ code: 'step_up_required', message: 'Confirm it is you' }), { status: 403, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const r = await fetchExport(fake);
    expect(r).toMatchObject({ status: 403, body: { code: 'step_up_required' } });
    expect(r.blob).toBeUndefined();
  });

  it('a download comes back as a file with the name the API gave, sent with the CSRF header', async () => {
    let seen: RequestInit | undefined;
    const fake = (async (_url: string, init?: RequestInit) => {
      seen = init;
      return new Response('{"account":{}}', { status: 200, headers: { 'content-disposition': 'attachment; filename="marathon-trips-data-2026-11-29.json"' } });
    }) as unknown as typeof fetch;
    const r = await fetchExport(fake);
    expect(r.status).toBe(200);
    expect(r.filename).toBe('marathon-trips-data-2026-11-29.json');
    expect(await r.blob!.text()).toBe('{"account":{}}');
    expect((seen?.headers as Record<string, string>)['X-MT-CSRF']).toBe('1');
  });
});

describe('what the step-up asks for first', () => {
  it.each([
    [{ needs: 'email_code', emailValidUntil: null, secondFactorValidUntil: null }, 'email'],
    [{ needs: 'second_factor', emailValidUntil: null, secondFactorValidUntil: null }, 'second_factor'],
    [{ needs: 'second_factor', emailValidUntil: null, secondFactorValidUntil: '2026-11-29T00:10:00.000Z' }, 'email'],
    [{ needs: 'second_factor', emailValidUntil: '2026-11-29T00:10:00.000Z', secondFactorValidUntil: null }, 'second_factor'],
    [null, 'email'],
  ] as const)('%o → %s', (state, ask) => expect(firstAsk(state)).toBe(ask));
});
