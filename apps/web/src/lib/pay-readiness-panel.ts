// Task 20.2 (plan docs/plans/20.2-can-customers-pay.md, sections 1, 2 and 6): "Can customers pay?" as one line. The same
// function builds it for the go-live checklist, Today's "Needs you" list and the gateways page, from what the API reports
// (`PayReadinessView`). Pure: nothing is decided here, it only puts the API's facts into words with a link for each fix.
// It never says customers can pay for real unless the API says so, and every way to pay in test mode says "test mode".
import type { PayReadinessMissing, PayReadinessView } from '@mt/shared';
import { t } from './i18n-admin';

const K = 'admin.payReadiness';

/** Where each fix is made (an account's assistant, the bank details, the booking terms). */
export const TERMS_PAGE_HREF = '/admin/content/pages';
export const GATEWAYS_PAGE_HREF = '/admin/gateways';
export const CONNECT_HREF = '/admin/gateways/connect';
export const BANK_DETAILS_HREF = '/admin/gateways/connect/manual';
export const accountHref = (adapterKey: string, accountId: string) => `/admin/gateways/connect/${encodeURIComponent(adapterKey)}?account=${encodeURIComponent(accountId)}`;

/**
 * The one sentence for unpublished booking terms (criterion 7): customers can still send requests, but nobody can pay.
 * Today's "terms" line, this line and the checklist all use this key and no other.
 */
export const TERMS_FACT_KEY = `${K}.missing.terms_unpublished`;

export type PayLineState = 'done' | 'todo' | 'hidden';

export interface PayLineItem {
  code: PayReadinessMissing['code'] | 'uncovered';
  /** Full message key and its values. */
  key: string;
  values?: Record<string, string>;
  href: string;
}

export interface PayLine {
  state: PayLineState;
  /** The summary sentence: a full message key and its values. */
  key: string;
  values?: Record<string, string>;
  /** What to fix, in the API's order, each with where it is fixed. */
  items: PayLineItem[];
  /** Nobody can pay: the Today list shows it as bad, not as attention. */
  nobody: boolean;
}

const list = (words: readonly string[]): string => new Intl.ListFormat('en-AU', { style: 'long', type: 'conjunction' }).format(words);

const methodName = (m: string): string => t(`admin.gateways.method.${m}`);

/** "Card (Stripe test), PayID or bank transfer": each way with the accounts that take it, when the API named them. */
function waysText(v: PayReadinessView): string {
  return list(v.ways.map((w) => {
    const names = w.accounts.map((a) => a.displayName).filter((n): n is string => !!n);
    return names.length > 0 ? t(`${K}.wayWithAccounts`, { method: methodName(w.method), accounts: list(names) }) : methodName(w.method);
  }));
}

function itemOf(m: PayReadinessMissing): PayLineItem {
  const key = `${K}.missing.${m.code}`;
  switch (m.code) {
    case 'terms_unpublished': return { code: m.code, key: TERMS_FACT_KEY, href: TERMS_PAGE_HREF };
    case 'no_gateway_account': return { code: m.code, key, href: CONNECT_HREF };
    case 'account_paused':
    case 'methods_off':
    case 'no_test_payment':
      return { code: m.code, key, values: { account: m.displayName ?? t(`${K}.anAccount`) }, href: accountHref(m.adapterKey, m.accountId) };
    case 'bank_details_missing':
    case 'transfer_switched_off':
      return { code: m.code, key, href: BANK_DETAILS_HREF };
    case 'live_not_available': return { code: m.code, key, href: GATEWAYS_PAGE_HREF };
  }
}

/**
 * The line for the currencies given (empty: all the API sent). `views` null: the session may not read payments, so the
 * line says so; the booking terms are public and still named when they are not published.
 */
export function payReadinessLine(views: readonly PayReadinessView[] | null, termsPublished: boolean, currencies: readonly string[] = []): PayLine {
  if (views === null) {
    const items: PayLineItem[] = termsPublished ? [] : [{ code: 'terms_unpublished', key: TERMS_FACT_KEY, href: TERMS_PAGE_HREF }];
    return { state: items.length > 0 ? 'todo' : 'hidden', key: `${K}.summary.hidden`, items, nobody: false };
  }
  const relevant = views.filter((v) => currencies.length === 0 || currencies.includes(v.currency));
  const items: PayLineItem[] = [];
  const seen = new Set<string>();
  const push = (i: PayLineItem) => {
    const id = `${i.code}|${i.href}`;
    if (!seen.has(id)) (seen.add(id), items.push(i));
  };
  for (const v of relevant) for (const m of v.missing) push(itemOf(m));
  const uncovered = [...new Set(relevant.flatMap((v) => v.uncoveredCountries))].sort();
  const nobody = relevant.length === 0 || relevant.some((v) => v.verdict === 'nobody');
  if (uncovered.length > 0 && !nobody) push({ code: 'uncovered', key: `${K}.uncovered`, values: { countries: uncovered.join(', ') }, href: GATEWAYS_PAGE_HREF });
  // Unpublished terms are a fact the API states too; the line never says customers can pay while they are missing.
  const termsMissing = !termsPublished || items.some((i) => i.code === 'terms_unpublished');
  if (!termsPublished && !items.some((i) => i.code === 'terms_unpublished')) items.unshift({ code: 'terms_unpublished', key: TERMS_FACT_KEY, href: TERMS_PAGE_HREF });
  let key: string;
  let values: Record<string, string> | undefined;
  if (nobody || termsMissing) key = `${K}.summary.nobody`;
  else if (relevant.every((v) => v.verdict === 'real')) (key = `${K}.summary.real`, values = { ways: list(relevant.map(waysText)) });
  else (key = `${K}.summary.testOnly`, values = { ways: list(relevant.map(waysText)) });
  return { state: items.length === 0 && !nobody ? 'done' : 'todo', key, ...(values ? { values } : {}), items, nobody: nobody || termsMissing };
}

/** The line as plain text (summary, then each fix), for a test or a notice that cannot hold links. */
export const payLineText = (l: PayLine): string => [t(l.key, l.values), ...l.items.map((i) => t(i.key, i.values))].join(' ');

/** Task 20.2: whether the session may press "Offer … to customers" (the API checks `payments.routingRule.manage` again). */
export const canManagePaymentRules = (session: { isOwner: boolean; permissions: readonly string[] } | null): boolean =>
  !!session && (session.isOwner || session.permissions.includes('payments.routingRule.manage'));
