import { z } from 'zod';
import { PAYMENT_METHODS } from './payments';

// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md): "Can customers pay?". One read, built by the payments module from
// what routing itself offers (`route`, health ignored, no amount), the accounts and the booking terms. The panel's Today
// list, the go-live checklist and the gateways page all show it through one line. No amount, no secret, no bank detail.

/** How a payment method reads to a person: card-like methods, a bank transfer, or anything else. */
export const PAY_READINESS_KINDS = ['card', 'transfer', 'other'] as const;
export type PayReadinessKind = (typeof PAY_READINESS_KINDS)[number];

/** What is missing before customers can pay, each with what the panel needs to link to where it is fixed. Closed list. */
export const PAY_READINESS_MISSING_CODES = [
  'terms_unpublished',
  'no_gateway_account',
  'account_paused',
  'methods_off',
  'credentials_rejected',
  'no_test_payment',
  'bank_details_missing',
  'transfer_switched_off',
  'live_not_available',
] as const;
export type PayReadinessMissingCode = (typeof PAY_READINESS_MISSING_CODES)[number];

/** The codes that are about one gateway account (they carry its id, adapter and name). */
export const PAY_READINESS_ACCOUNT_CODES = ['account_paused', 'methods_off', 'credentials_rejected', 'no_test_payment'] as const;

/** `displayName` is a name a person typed: the Today list leaves it out (counts, ids and codes only, task 19.8). */
const accountRef = { accountId: z.uuid(), adapterKey: z.string().min(1).max(60), displayName: z.string().max(100).optional() };

export const payReadinessMissingSchema = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('terms_unpublished') }),
  z.strictObject({ code: z.literal('no_gateway_account') }),
  z.strictObject({ code: z.literal('account_paused'), ...accountRef }),
  z.strictObject({ code: z.literal('methods_off'), ...accountRef }),
  // Task 22.2: the gateway refuses the account's credentials (never which, nor why it says so).
  z.strictObject({ code: z.literal('credentials_rejected'), ...accountRef }),
  z.strictObject({ code: z.literal('no_test_payment'), ...accountRef }),
  z.strictObject({ code: z.literal('bank_details_missing') }),
  z.strictObject({ code: z.literal('transfer_switched_off') }),
  z.strictObject({ code: z.literal('live_not_available') }),
]);
export type PayReadinessMissing = z.infer<typeof payReadinessMissingSchema>;

export const PAY_READINESS_VERDICTS = ['nobody', 'test_only', 'real'] as const;
export type PayReadinessVerdict = (typeof PAY_READINESS_VERDICTS)[number];

export const payReadinessViewSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** The mode of money this environment charges: `live` only in production. */
  environmentMode: z.enum(['test', 'live']),
  /** No gateway account is in live mode (always true while `CHECK (mode = 'test')` exists). */
  allAccountsTest: z.boolean(),
  salesCountries: z.array(z.string().regex(/^[A-Z]{2}$/)),
  uncoveredCountries: z.array(z.string().regex(/^[A-Z]{2}$/)),
  /** What routing offers today, per method, with the accounts that would take it. */
  ways: z.array(z.strictObject({
    method: z.enum(PAYMENT_METHODS),
    kind: z.enum(PAY_READINESS_KINDS),
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)),
    accounts: z.array(z.strictObject({ ...accountRef, mode: z.enum(['test', 'live']) })),
  })),
  missing: z.array(payReadinessMissingSchema),
  /** `real` is unreachable while every account is in test mode; it is in the type so the panel never assumes it. */
  verdict: z.enum(PAY_READINESS_VERDICTS),
});
export type PayReadinessView = z.infer<typeof payReadinessViewSchema>;

/** The kind of a method, for the words the panel uses. */
export const payReadinessKind = (method: string): PayReadinessKind =>
  method === 'payid_transfer' || method === 'manual_other' ? 'transfer' : method === 'card' || method === 'apple_pay' || method === 'google_pay' ? 'card' : 'other';

/** The view without the accounts' names, for the Today list (task 19.8: nothing a person typed). */
export function payReadinessWithoutNames(v: PayReadinessView): PayReadinessView {
  const strip = <T extends { displayName?: string }>(x: T): T => { const { displayName: _n, ...rest } = x; return rest as T; };
  return {
    ...v,
    ways: v.ways.map((w) => ({ ...w, accounts: w.accounts.map(strip) })),
    missing: v.missing.map((m) => ('displayName' in m ? strip(m) : m)),
  };
}
