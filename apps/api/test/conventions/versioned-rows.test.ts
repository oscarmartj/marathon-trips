// Task 21.3: every read of a table that keeps replaced rows filters them, or is listed here with the reason it wants them.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IN_FORCE, unfilteredReads, versionedFromSchema } from './versioned-rows';

const root = join(__dirname, '../..');
const files = (dir: string, ext: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'generated' ? [] : files(join(dir, e.name), ext)) : e.name.endsWith(ext) ? [join(dir, e.name)] : []));
const v = versionedFromSchema(files(join(root, 'prisma/schema'), '.prisma').map((f) => readFileSync(f, 'utf8')).join('\n'));

const PACKAGE = 'catalogue relation of a package, hotel or pool with the same name: no booking rows';
const BY_ID = 'one line by its id, its state checked before it is used';
const HISTORY = 'export of everything held about the customer, replaced rows included';
const WAITLIST = 'waitlist_entries.travellers is a number column, not a relation';
const SUPPLIER = 'items of a supplier payment, not of a payment plan';

/** "file what" → how many such reads there are, and why they do not filter. A new one, or one that is gone, fails. */
const ALLOWED: Record<string, [number, string]> = {
  'modules/bookings/amendment.service.ts BookingTraveller.findMany': [1, 'needs the retired places to number new ones; filters them in code'],
  'modules/bookings/views.ts travellers': [1, 'the panel view returns removedInVersion with each place and the web filters on it'],
  'modules/bookings/entities.ts BookingTraveller.findMany': [1, HISTORY],
  'modules/payments/entities.ts PaymentScheduleItem.findMany': [1, HISTORY],
  'modules/payments/admin.service.ts items': [1, 'the panel shows the whole plan history with the state of each line'],
  'modules/payments/core/reminders.service.ts PaymentScheduleItem.findUnique': [2, BY_ID],
  'modules/payments/core/reminders.service.ts PaymentScheduleItem.findUniqueOrThrow': [1, BY_ID],
  'modules/pricing/price-version.service.ts BookingExtra.count': [1, 'asks whether the extra was ever booked'],
  'modules/catalogue/claims-report.ts extras': [2, PACKAGE],
  'modules/catalogue/claims-report.ts rooms': [1, PACKAGE],
  'modules/catalogue/go-live-read.ts extras': [1, PACKAGE],
  'modules/catalogue/inventory.service.ts extras': [1, PACKAGE],
  'modules/catalogue/package.service.ts rooms': [4, PACKAGE],
  'modules/catalogue/package.service.ts extras': [3, PACKAGE],
  'modules/catalogue/pricing-view.ts rooms': [1, PACKAGE],
  'modules/catalogue/pricing-view.ts extras': [1, PACKAGE],
  'modules/catalogue/public.service.ts rooms': [1, PACKAGE],
  'modules/catalogue/public.service.ts extras': [1, PACKAGE],
  'modules/catalogue/readiness.ts rooms': [1, PACKAGE],
  'modules/tripops/tripops.service.ts extras': [1, PACKAGE],
  'modules/suppliers/supplier-payment.service.ts items': [4, SUPPLIER],
  'modules/waitlist/waitlist.module.ts travellers': [1, WAITLIST],
  'modules/waitlist/waitlist.service.ts travellers': [4, WAITLIST],
};

describe('reads of rows that a change replaces', () => {
  it('knows the models with a marker column and how to filter each', () => {
    expect(v.models).toEqual(Object.keys(IN_FORCE).sort());
    for (const r of ['travellers', 'rooms', 'extras', 'bookingExtras', 'items']) expect([...v.relations.keys()], r).toContain(r);
  });

  it.each([
    ['a delegate read', `tx.bookingRoom.findMany({ where: { bookingId } })`],
    ['a count with no argument', `tx.bookingExtra.count()`],
    ['a relation in a select', `tx.booking.findMany({ select: { rooms: { select: { id: true } } } })`],
    ['a relation included whole', `tx.booking.findMany({ include: { extras: true } })`],
    ['a relation in a shared constant', `const S = { travellers: { orderBy: { slot: 'asc' } } };`],
    ['a relation filter', `tx.extra.findMany({ where: { bookingExtras: { some: { booking: { status: 'x' } } } } })`],
    ['the wrong value', `tx.bookingTraveller.findMany({ where: { removedInVersion: { not: null } } })`],
    ['raw SQL', 'db.$queryRaw`SELECT 1 FROM booking_rooms WHERE "bookingId" = ${id}`'],
  ])('catches %s', (_name, code) => expect(unfilteredReads(code, v)).toHaveLength(1));

  it.each([
    ['a filtered delegate read', `tx.bookingRoom.findMany({ where: { bookingId, removedInVersion: null } })`],
    ['a filtered relation through a constant', `const CURRENT = { removedInVersion: null }; tx.booking.findMany({ select: { rooms: { where: CURRENT } } })`],
    ['a spread into a relation filter', `const CURRENT = { removedInVersion: null }; tx.extra.findMany({ where: { bookingExtras: { some: { ...CURRENT } } } })`],
    ['data, not a query', `send({ rooms: config.rooms, extras: [] })`],
    ['filtered raw SQL', 'db.$queryRaw`SELECT 1 FROM booking_travellers WHERE "removedInVersion" IS NULL`'],
  ])('accepts %s', (_name, code) => expect(unfilteredReads(code, v)).toEqual([]));

  it('every read in the API filters them, or is listed with its reason', () => {
    const found: Record<string, number[]> = {};
    for (const f of files(join(root, 'src'), '.ts')) {
      for (const u of unfilteredReads(readFileSync(f, 'utf8'), v)) (found[`${relative(join(root, 'src'), f).replaceAll('\\', '/')} ${u.what}`] ??= []).push(u.line);
    }
    const unexpected = Object.entries(found).filter(([k, lines]) => lines.length !== ALLOWED[k]?.[0]).map(([k, lines]) => `${k} (lines ${lines.join(', ')})`);
    expect(unexpected, 'filter the replaced rows, or list the read with its reason').toEqual([]);
    expect(Object.keys(ALLOWED).filter((k) => !found[k]), 'listed reads that no longer exist').toEqual([]);
    // Parses every source file: longer than the default limit on a busy machine.
  }, 60_000);
});
