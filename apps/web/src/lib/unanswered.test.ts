import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorMessage } from '@/components/admin/step-up';
import { catalogueError } from '@/components/admin/catalogue/kit';
import { crmError } from '@/components/admin/crm/crm-kit';
import { complaintError } from '@/components/admin/complaints/complaints-kit';
import { automationError } from '@/components/admin/automations/rule-editor';
import { errorText } from '@/components/admin/templates/templates-panel';
import { errText } from '@/components/admin/table/shared';
import { pricingError } from '@/components/admin/pricing/pricing-kit';
import { mediaMessage } from '@/components/admin/catalogue/race-media/race-media';
import { payLinkErrorKey } from './account';
import { amendmentErrorKey } from './amendments';
import { api } from './api-client';
import { requestErrorKey } from './booking-request';
import { cardPageErrorKey } from './card-page';
import { checkoutErrorKey, refreshErrorOf } from './checkout';
import { embeddedPageErrorKey } from './embedded-page';
import { exportErrorMessage } from './finance-panel';
import { actionProblemText } from './gateway-wizard-panel';
import { t } from './i18n-admin';
import { offerAfter, startErrorKey } from './payment-start';
import { secureFieldsErrorKey } from './secure-fields-page';
import { paymentErrorMessage } from './supplier-payments';
import { saveErrorKey } from './travellers';
import { ERROR_REFERENCE_EVENT } from './error-reference';
import { OUTCOME_UNCONFIRMED as CODE, serverFailureText } from './unanswered';

// Task 24.1: a 503 `outcome_unconfirmed` means the database ran out of time and what was asked may or may not have been done.

/** Every function that turns an answer into a customer's text, with the text it gives for the code. */
const customer: Record<string, string> = {
  checkout: `checkout.errors.${checkoutErrorKey(503, CODE)}`,
  'start of a payment': `checkout.errors.${startErrorKey(503, { code: CODE })}`,
  'payment link': `payLink.errors.${payLinkErrorKey(503, CODE)}`,
  'embedded page': `embeddedPage.errors.${embeddedPageErrorKey(503, CODE)}`,
  'card page': `cardPage.errors.${cardPageErrorKey(503, CODE)}`,
  'secure fields': `cardPage.errors.${secureFieldsErrorKey(503, CODE)}`,
  'payment return': `paymentReturn.${refreshErrorOf(503, CODE)}`,
  'booking request': requestErrorKey(503, CODE),
  travellers: `account.travellers.errors.${saveErrorKey(503, CODE)}`,
  amendments: amendmentErrorKey(CODE),
};
const answer = { status: 503, body: { code: CODE, message: 'We could not confirm this. Check before trying again.' } };
const staff: Record<string, string> = {
  general: errorMessage(answer), catalogue: catalogueError(answer), crm: crmError(answer), complaints: complaintError(answer), automations: automationError(answer),
  templates: errorText(answer), tables: errText(answer), pricing: pricingError(answer), media: mediaMessage(answer, 1), export: exportErrorMessage(answer),
  gateways: actionProblemText(answer), suppliers: paymentErrorMessage(CODE, 503),
};

describe('an outcome the API could not confirm', () => {
  it.each(Object.entries(customer))('%s: says so and to check first, in both languages', (_where, key) => {
    expect(t(key, {}, 'en-AU')).toMatch(/could not confirm/);
    expect(t(key, {}, 'en-AU')).toMatch(/before you try/);
    expect(t(key, {}, 'en-AU')).not.toMatch(/nothing|not answering/i);
    expect(t(key, {}, 'es-ES')).toMatch(/No hemos podido confirmar/);
  });

  it.each(Object.entries(staff))('staff panel, %s: says so and to check first', (_where, text) => {
    expect(text).toBe(t('admin.common.unconfirmed'));
  });

  it('is not taken for a gateway that does not answer: the provider page is not offered', () => {
    const plan = { methods: ['card'], liveAttempt: { method: 'card', status: 'requires_action', embeddedComponent: 'stripe_embedded', resumable: true } } as never;
    expect(offerAfter({ status: 503, body: { code: 'provider_unavailable' } }, plan)).toBe('providerPage');
    expect(offerAfter({ status: 503, body: { code: CODE } }, plan)).toBeNull();
  });

  it('the other 503 answers keep their texts', () => {
    expect([checkoutErrorKey(503, 'provider_unavailable'), checkoutErrorKey(503, undefined), payLinkErrorKey(503, undefined), embeddedPageErrorKey(503, 'provider_unavailable')]).toEqual(['provider_unavailable', 'provider_unavailable', 'provider_unavailable', 'unavailable']);
    expect([refreshErrorOf(503, 'payment_processing_delayed'), refreshErrorOf(503, 'provider_unavailable')]).toEqual(['delayed', 'unavailable']);
  });

  it('a failure of the server is never "this link or code is wrong"', () => {
    for (const status of [500, 502, 503]) expect(serverFailureText(status)).toBe(t('common.unconfirmed'));
    for (const status of [200, 400, 404, 410, 422, 429]) expect(serverFailureText(status)).toBeNull();
  });

  it('no file reads a 503 without having looked at this code, but for the listed ones', () => {
    const src = join(__dirname, '..');
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
    });
    const readers = files(src).filter((p) => /(===|!==|>=) ?50[03]\b/.test(readFileSync(p, 'utf8')) && !readFileSync(p, 'utf8').includes('isUnconfirmed')).map((p) => relative(src, p)).sort();
    expect(readers).toEqual([
      // Falls to errorMessage(), which looks at the code.
      'components/admin/reconciliation-panel.tsx',
      // Looks up the code's own text first; this is only for a failure with no text.
      'components/admin/templates/templates-panel.tsx',
      // Only decides whether to read the plan again; the words come from checkoutErrorKey.
      'lib/payment-start.ts',
    ]);
  });
});

describe('the reference of an unexpected failure', () => {
  afterEach(() => vi.unstubAllGlobals());
  const announced = async (status: number, body: unknown): Promise<unknown[]> => {
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener(ERROR_REFERENCE_EVENT, (e) => seen.push((e as CustomEvent).detail));
    vi.stubGlobal('window', target);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
    await api('/anything');
    return seen;
  };
  const id = '7d9b1c52-1111-4222-8333-0123456789ab';

  it('is announced for a 500 and for an unconfirmed outcome', async () => {
    expect(await announced(500, { code: 'unexpected_error', requestId: id })).toEqual([id]);
    expect(await announced(503, { code: CODE, requestId: id })).toEqual([id]);
  });

  it('is not announced without one, for a handled answer, or in another shape', async () => {
    expect(await announced(503, { code: 'maintenance' })).toEqual([]);
    expect(await announced(409, { code: 'x', requestId: id })).toEqual([]);
    expect(await announced(500, { requestId: '<b>jane@example.com</b>' })).toEqual([]);
    expect(await announced(200, { requestId: id })).toEqual([]);
  });

  it('both layouts have the notice, which brings no message catalogue to every page', () => {
    for (const f of ['app/[locale]/layout.tsx', 'app/admin/layout.tsx']) expect(readFileSync(join(__dirname, '..', f), 'utf8')).toContain("<ErrorReference label={t('common.errorReference')} close={t('common.closeReference')} />");
    for (const f of ['components/error-reference.tsx', 'lib/error-reference.ts']) expect(readFileSync(join(__dirname, '..', f), 'utf8')).not.toMatch(/from '[^']*(i18n|unanswered)/);
  });
});
