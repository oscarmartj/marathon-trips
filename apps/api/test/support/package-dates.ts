// Task 22.1: packages whose dates move while they have bookings. Everything goes through the API.
import { randomUUID } from 'node:crypto';
import { STATE_HEADERS } from './auth';
import type { TestApp } from './auth';
import type { AmendWorld } from './amendments';
import { requestIn, runner, supporter } from './amendments';
import { shownPolicy } from './cancellations';
import type { Client } from './catalogue';
import type { SalesFlows, Sold } from './closed-edition';
import { acceptCurrentTerms, payingCustomer } from './payments';
import type { PayingCustomer } from './payments';
import { must } from './pricing';

export interface PackageDates {
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
}
export type Answer = Awaited<ReturnType<Client['post']>>;

/** The dates every world of the amendment helpers is sold with. */
export const SOLD: PackageDates = { checkInDate: '2027-06-18', checkOutDate: '2027-06-21', balanceDueDate: '2027-04-18' };

export const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export const addDays = (date: string, days: number): string => ymd(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000));
export const shifted = (days: number, from: PackageDates = SOLD): PackageDates => ({
  checkInDate: addDays(from.checkInDate, days), checkOutDate: addDays(from.checkOutDate, days), balanceDueDate: addDays(from.balanceDueDate, days),
});
export const todayHere = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date());
export const daysUntil = (date: string): number => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${todayHere()}T00:00:00Z`)) / 86_400_000);

type PackageRow = PackageDates & { version: number; deposit: unknown };
export const packageOf = async (admin: Client, id: string): Promise<PackageRow> => (await must(admin.get(`/admin/catalogue/packages/${id}`), 'package')).body as PackageRow;

/** The ordinary change of a package, by its admin route. */
export async function editPackage(admin: Client, id: string, change: object): Promise<Answer> {
  return admin.patch(`/admin/catalogue/packages/${id}`, { version: (await packageOf(admin, id)).version, reason: 'Test', ...change });
}

/** The explicit move of a package and its bookings. */
export async function moveDates(admin: Client, id: string, dates: PackageDates, opts: { key?: string; version?: number; reason?: string; confirm?: string } = {}): Promise<Answer> {
  const version = opts.version ?? (await packageOf(admin, id)).version;
  return admin.post(`/admin/bookings/packages/${id}/move-dates`, { version, ...dates, reason: opts.reason ?? 'The organiser moved the race', ...(opts.confirm ? { confirmationDigest: opts.confirm } : {}) }).set('Idempotency-Key', opts.key ?? randomUUID());
}

/** The move of somebody who reads the list the API asks about and says yes to it. */
export async function moveConfirmed(admin: Client, id: string, dates: PackageDates): Promise<{ asked: Answer; moved: Answer }> {
  const asked = await moveDates(admin, id, dates);
  if (asked.body.code !== 'package_move_needs_confirmation') throw new Error(`nothing to confirm: ${asked.status} ${JSON.stringify(asked.body)}`);
  return { asked, moved: await must(moveDates(admin, id, dates, { confirm: asked.body.confirmationDigest as string }), 'confirmed move', 201) };
}

/** A request for a runner and a supporter in the double room (A$1,325; deposit A$1,000), or the rooms given. */
export async function requested(t: TestApp, w: AmendWorld, over: Record<string, unknown> = {}, who?: PayingCustomer): Promise<Sold> {
  const c = who ?? (await payingCustomer(t));
  const policy = await shownPolicy(t, w.pkgId);
  const b = await requestIn(t, c.cookie, w, { rooms: [{ roomOptionId: w.doubleId, travellers: [runner(w), supporter] }], ...(policy ? { cancellationPolicy: policy } : {}), ...over });
  return { c, ...b };
}

export type LiveState = 'requested' | 'approved' | 'deposit_paid' | 'confirmed' | 'balance_paid';

/** A booking taken to a state by the real steps: request, approval, terms, and card payments the gateway confirms. */
export async function soldIn(f: SalesFlows, w: AmendWorld, state: LiveState, over: Record<string, unknown> = {}): Promise<Sold> {
  const s = await requested(f.t, w, over);
  if (state === 'requested') return s;
  await must(f.approve(s.bookingId), 'approve');
  await acceptCurrentTerms(f.t, s.c, s.reference);
  if (state === 'approved') return s;
  await f.payNext(s);
  if (state === 'balance_paid') await f.payNext(s);
  const { status } = await f.booking(s.bookingId);
  if (status !== state) throw new Error(`the booking is ${status}, not ${state}`);
  return s;
}

/** The staff body that keeps the booking as it is, with changes on top. */
export async function keepAll(t: TestApp, bookingId: string, over: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { snapshots: true } });
  const conf = b.snapshots.find((s) => s.version === b.currentSnapshotVersion)!.configuration as { rooms: Array<{ roomOptionId: string; travellers: Array<{ slot: number }> }>; extraNightsBefore: number; extraNightsAfter: number };
  return {
    expectedSnapshotVersion: b.currentSnapshotVersion, rooms: conf.rooms.map((r) => ({ roomOptionId: r.roomOptionId, travellers: r.travellers.map((x) => ({ keepSlot: x.slot })) })),
    extraNightsBefore: conf.extraNightsBefore, extraNightsAfter: conf.extraNightsAfter, extras: [], reasonCode: 'customer_request', ...over,
  };
}

/** Previews a staff change of a booking and applies it. */
export async function amend(t: TestApp, admin: Client, bookingId: string, over: Record<string, unknown>): Promise<{ price: Record<string, unknown>; [k: string]: unknown }> {
  const body = await keepAll(t, bookingId, over);
  const p = (await must(admin.post(`/admin/bookings/${bookingId}/amendments/preview`, body), 'preview')).body;
  await must(admin.post(`/admin/bookings/${bookingId}/amendments`, { ...body, previewDigest: p.previewDigest }).set('Idempotency-Key', randomUUID()), 'amendment', 201);
  return p;
}

/** The customer cancels their own booking with the quote they were shown. */
export async function cancelOwn(t: TestApp, s: Sold): Promise<{ quote: Answer; cancelled: Answer }> {
  const quote = await t.http().get(`/account/bookings/${s.reference}/cancellation-quote`).set('Cookie', s.c.cookie);
  const cancelled = await t.http().post(`/account/bookings/${s.reference}/cancel`).set(STATE_HEADERS).set('Cookie', s.c.cookie).set('Idempotency-Key', randomUUID()).send({ quoteDigest: quote.body.quoteDigest });
  return { quote, cancelled };
}

export const snapshotOf = (t: TestApp, bookingId: string, version: number) => t.prisma.bookingSnapshot.findUniqueOrThrow({ where: { bookingId_version: { bookingId, version } } });
export const planOf = async (t: TestApp, bookingId: string): Promise<Array<[string, bigint, string]>> =>
  (await t.prisma.paymentScheduleItem.findMany({ where: { bookingId, state: 'active' }, orderBy: { sequence: 'asc' } })).map((i) => [i.kind, i.amountMinor, ymd(i.dueDate)]);

/** Everything of a booking that a refused move must leave alone. */
export async function footprint(t: TestApp, packageId: string): Promise<string> {
  const db = t.prisma;
  const bookings = await db.booking.findMany({ where: { packageId }, orderBy: { id: 'asc' }, include: { snapshots: { orderBy: { version: 'asc' } }, amendments: true, paymentSchedules: { include: { items: { orderBy: { id: 'asc' } } } }, paymentLinks: { orderBy: { id: 'asc' } } } });
  const pkg = await db.package.findUniqueOrThrow({ where: { id: packageId } });
  return JSON.stringify([pkg, bookings], (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}
