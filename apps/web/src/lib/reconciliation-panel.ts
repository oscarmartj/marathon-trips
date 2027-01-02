// Pure helpers of the reconciliation, customer money and receipts panels (task 4.6). Amounts are digit strings from the
// API: they are formatted, never added up here.
import { formatMoney } from './builder';
import { t } from './i18n-admin';

export interface RunRow {
  id: string;
  providerAccountId: string;
  accountName: string;
  forDate: string;
  attempt: number;
  trigger: string;
  status: string;
  errorCode: string | null;
  checkedObjects: number;
  differenceCount: number;
  /** Task 22.2: gateway items the run could not read. */
  unreadCount?: number;
}

/** Task 22.2: a gateway item a run could not read: what it is, its reference at the gateway and a code. */
export interface UnreadRow { kind: string; ref: string; code: string }

export interface DifferenceSide { status?: string; amountMinor?: string; currency?: string }
export interface DifferenceRow { code: string; entityType: string; entityId: string; ours?: DifferenceSide; gateway?: DifferenceSide }
/** Task 19.8: the booking behind each of our own objects named by a difference, by object id. */
export type RunRecords = Record<string, { bookingId: string; bookingReference: string } | { gatewayReference: string }>;

/**
 * What tells the user which record a difference is about, in words they know: the booking reference with a link to the booking
 * for one of our payments, refunds or disputes; the gateway's own reference for an object only the gateway has. Never a bare internal id.
 */
export function differenceRecord(d: DifferenceRow, records: RunRecords, canOpenBookings = true): { kind: 'booking'; reference: string; href: string | null } | { kind: 'gateway'; reference: string } | null {
  const ours = records[d.entityId];
  // The reference is only text unless the session may open bookings (the link would answer 403).
  if (ours && 'bookingReference' in ours) return { kind: 'booking', reference: ours.bookingReference, href: canOpenBookings ? `/admin/bookings/${ours.bookingId}` : null };
  // A payout or one of its lines: the gateway's own reference for it, which the API looked up.
  if (ours) return { kind: 'gateway', reference: ours.gatewayReference };
  if (/^[0-9a-f-]{36}$/.test(d.entityId)) return null;
  return { kind: 'gateway', reference: d.entityId };
}

export const RUN_STATUSES = ['running', 'matched', 'mismatch', 'partial', 'failed', 'not_applicable'] as const;

export function runStatusLabel(status: string): string {
  return (RUN_STATUSES as readonly string[]).includes(status) ? t(`admin.reconciliation.statuses.${status}`) : status;
}

export function differenceLabel(code: string): string {
  try {
    return t(`admin.reconciliation.codes.${code}`);
  } catch {
    return code;
  }
}

/** One side of a difference in words: its status and amount, as the API sent them. */
export function sideText(s: DifferenceSide | undefined): string | null {
  if (!s) return null;
  const parts = [s.status ?? null, s.amountMinor !== undefined && s.currency ? formatMoney(s.amountMinor.replace(/^-/, ''), s.currency, s.amountMinor.startsWith('-') ? '-' : '') : (s.amountMinor ?? null)].filter((x): x is string => !!x);
  return parts.length ? parts.join(', ') : null;
}

const UNREAD_KINDS = ['payment', 'refund', 'dispute'] as const;
export const unreadText = (u: UnreadRow): string =>
  t('admin.reconciliation.unreadItem', { kind: (UNREAD_KINDS as readonly string[]).includes(u.kind) ? t(`admin.reconciliation.unreadKinds.${u.kind}`) : u.kind, reference: u.ref, code: u.code });

/** Task 22.2: what to tell staff after an event was processed again, from the API's answer. */
export function processedMessage(status: number, body: { status?: string; errorCode?: string | null; code?: string } | null): { text: string; tone: 'info' | 'error' } {
  const K = 'admin.reconciliation.events';
  if (status === 200 && body?.status === 'processed') return { text: t(`${K}.processed`), tone: 'info' };
  if (status === 200 && body?.status === 'ignored' && body.errorCode === 'dismissed_by_staff') return { text: t(`${K}.dismissed`), tone: 'info' };
  if (status === 200 && body?.status === 'ignored') return { text: t(`${K}.ignored`, { code: body.errorCode ?? '-' }), tone: 'info' };
  if (status === 403) return { text: t(body?.code === 'step_up_required' ? `${K}.stepUpCancelled` : `${K}.forbidden`), tone: 'error' };
  return { text: t(`${K}.failed`, { code: body?.errorCode ?? body?.code ?? String(status) }), tone: 'error' };
}

/** One account per run list entry, newest first, for the "run now" buttons. */
export function accountsOf(runs: readonly RunRow[]): Array<{ id: string; name: string }> {
  const seen = new Map<string, string>();
  for (const r of runs) if (!seen.has(r.providerAccountId)) seen.set(r.providerAccountId, r.accountName);
  return [...seen].map(([id, name]) => ({ id, name }));
}

/** A receipt download through the API proxy, or null for anything that is not a document number. */
export function adminReceiptHref(number: string): string | null {
  return /^MT-[TR]-[1-9][0-9]{0,17}$/.test(number) ? `/api/admin/payments/receipts/${number}` : null;
}

export const moneyOrDash = (minor: string | null | undefined, currency: string): string => (minor === null || minor === undefined ? t('admin.customerMoney.notAvailable') : formatMoney(minor, currency));

const ENTITIES = ['Payment', 'Refund', 'Dispute', 'Settlement', 'SettlementLine', 'GatewayObject'] as const;
export const entityLabel = (type: string): string => ((ENTITIES as readonly string[]).includes(type) ? t(`admin.reconciliation.entities.${type}`) : type);

const RECEIPT_KINDS = ['receipt', 'refund', 'refund_reversal', 'chargeback', 'chargeback_reinstatement', 'void'] as const;
/** The document's title in the panel's own words (not the API's), by its kind. */
export const receiptKindLabel = (kind: string): string => ((RECEIPT_KINDS as readonly string[]).includes(kind) ? t(`admin.crm.receipts.kinds.${kind}`) : kind);

/** Whether the session may open a booking page (the reference of a difference is a link only then). */
export const canOpenBookings = (session: { isOwner: boolean; permissions: readonly string[] } | null): boolean => !!session && (session.isOwner || session.permissions.includes('bookings.booking.read'));
