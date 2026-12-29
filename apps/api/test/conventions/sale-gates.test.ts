// Task 21.4: whether something can be sold is decided in one place (catalogue/sellability.ts) and asked by the steps every
// sale goes through. These checks fail when new code sells beside them: when it creates a booking or a payment, writes a
// waiting list entry, or reads a package's own sale status, anywhere but where that is declared below, and as many times.
//
// What it does not see, because it reads text and does not run anything:
//  - a table or column named at run time (`tx[model]`, `Prisma.raw(name)`, 'sale' + 'Status'), or a write in a trigger;
//  - code inside the catalogue module that reads a sale status: it owns it (the files that do are listed, not their use);
//  - a declared place that stops asking the rule but keeps its call: closed-edition.test.ts and its neighbours run those;
//  - a new way to move an existing booking on: only the state machine writes its status, which state.test.ts checks.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSources } from './module-boundaries';
import type { SourceFile } from './module-boundaries';

const files = readSources(join(__dirname, '../../src')).filter((f) => !f.name.endsWith('.generated.ts'));
const text = (name: string): string => files.find((f) => f.name === name)!.text;

/** How often each file that matches does so. */
const count = (among: SourceFile[], patterns: RegExp[]): Record<string, number> =>
  Object.fromEntries(among.map((f) => [f.name, patterns.reduce((n, p) => n + (f.text.match(new RegExp(p.source, 'gi'))?.length ?? 0), 0)] as const).filter(([, n]) => n > 0).sort());

const CREATE = '(?:create|createMany|createManyAndReturn|connectOrCreate|upsert)';
/** A row created through its model, nested in another model's write, or in SQL. */
const creates = (model: string, relation: string, table: string): RegExp[] => [
  new RegExp(`\\b${model}\\s*\\.\\s*${CREATE}\\s*\\(`), new RegExp(`['"]${model}['"]\\s*\\]\\s*\\.\\s*${CREATE}\\s*\\(`), new RegExp(`\\b${relation}\\s*:\\s*\\{\\s*${CREATE}\\b`), new RegExp(`INSERT\\s+INTO\\s+"?${table}"?\\b`),
];
const changes = (model: string, table: string): RegExp[] => [new RegExp(`\\b${model}\\s*\\.\\s*(?:update|updateMany|updateManyAndReturn)\\s*\\(`), new RegExp(`UPDATE\\s+"?${table}"?\\b`)];

/** Every write that starts or carries a sale, and how many each file has. A new one is a decision: it must ask the rule. */
const WRITES: Record<string, { found: (among: SourceFile[]) => Record<string, number>; declared: Record<string, number> }> = {
  'creates a booking': {
    found: (among) => count(among, creates('booking', 'bookings', 'bookings')),
    declared: { 'modules/bookings/request.service.ts': 1 },
  },
  'creates a payment': {
    found: (among) => count(among, creates('payment', 'payments', 'payments')),
    // Two by the customer, in transaction A; one records a transfer that already arrived, which is never refused.
    declared: { 'modules/payments/core/attempts.service.ts': 2, 'modules/payments/core/manual-transfers.service.ts': 1 },
  },
  'writes a waiting list entry': {
    found: (among) => count(among, [...creates('waitlistEntry', 'waitlistEntries', 'waitlist_entries'), ...changes('waitlistEntry', 'waitlist_entries')]),
    // The join, its refresh, the offer and the end of an entry; and the erasure of a customer.
    declared: { 'modules/waitlist/waitlist.module.ts': 2, 'modules/waitlist/waitlist.service.ts': 4 },
  },
};

/** Where the sale status in use comes from the rule: PackagePricingReader's view, or lockForSale's answer. */
const FROM_THE_RULE = /\b(?:view\.saleStatus|sale\?\.saleStatus)\b/g;
const ASKS_THE_RULE = /\b(?:PackagePricingReader|lockForSale)\b/;
/** Files outside the catalogue that name a package's own sale status, how often, and why they may: none of them sells. */
const OWN_STATUS: Record<string, { times: number; why: string }> = {
  'modules/automations/facts.ts': { times: 1, why: 'a condition of a rule staff wrote' },
  'modules/bookings/instant.ts': { times: 10, why: 'reads both and passes them through effectiveSaleStatus' },
  'modules/dashboard/needs-you.service.ts': { times: 4, why: 'counts packages on sale, with SELLING_EDITION beside it' },
  'modules/panel-search/search.service.ts': { times: 3, why: 'shows staff the status the package itself has' },
};
const ownStatus = (among: SourceFile[]): Record<string, number> => Object.fromEntries(among
  .filter((f) => !f.name.startsWith('modules/catalogue/'))
  .map((f) => [f.name, (ASKS_THE_RULE.test(f.text) ? f.text.replace(FROM_THE_RULE, '') : f.text).match(/saleStatus/g)?.length ?? 0] as const)
  .filter(([, n]) => n > 0).sort());

/** The body of a method, up to the next one, and whether `first` comes before `then` in it. */
const asksFirst = (file: string, method: string, first: string, then: string): boolean => {
  const body = text(file).slice(text(file).indexOf(method));
  return body.indexOf(first) > 0 && body.indexOf(first) < body.indexOf(then);
};

describe('one place decides whether something can be sold', () => {
  it.each(Object.entries(WRITES))('%s only where it is declared', (_what, w) => {
    expect(w.found(files)).toEqual(w.declared);
  });

  it('each of those steps asks the rule first', () => {
    expect(asksFirst('modules/bookings/request.service.ts', 'async insertBooking(', 'assertEditionTakesSales(', 'createManyAndReturn(')).toBe(true);
    expect(asksFirst('modules/payments/core/attempts.service.ts', 'async createOrResume(', 'lockPaymentsOpen(', 'payment.create(')).toBe(true);
    expect(asksFirst('modules/bookings/waitlist-offers.service.ts', 'async promoteIn(', 'lockEditionTakesSales(', '.offerIn(')).toBe(true);
    // The offer itself is one write, made for promoteIn alone.
    expect(count(files, [/status:\s*'offered',\s*offeredAt/, /SET\s+status\s*=\s*'offered'/])).toEqual({ 'modules/waitlist/waitlist.service.ts': 1 });
    expect(count(files, [/\.offerIn\(/])).toEqual({ 'modules/bookings/waitlist-offers.service.ts': 1 });
  });

  it('no other module reads the sale status a package itself has: it takes the effective one from the catalogue', () => {
    expect(ownStatus(files)).toEqual(Object.fromEntries(Object.entries(OWN_STATUS).map(([n, { times }]) => [n, times])));
    expect(text('modules/bookings/instant.ts')).toContain('effectiveSaleStatus(edition, f.saleStatus)');
    expect(text('modules/dashboard/needs-you.service.ts')).toContain('...SELLING_EDITION');
  });

  it('inside the catalogue, the files that name it are these', () => {
    expect(files.filter((f) => f.name.startsWith('modules/catalogue/') && f.text.includes('saleStatus')).map((f) => f.name).sort()).toEqual([
      'admin.controller', 'automation-read', 'csv.service', 'go-live-read', 'package.service', 'panel.service', 'pricing-view', 'public.service', 'race-extras.service', 'readiness', 'sellability', 'transitions',
    ].map((n) => `modules/catalogue/${n}.ts`));
  });

  it('only the catalogue looks at an edition being cancelled or completed', () => {
    const names = Object.keys(count(files.filter((f) => !f.name.startsWith('modules/catalogue/')), [/edition[^\n]{0,60}(?:!==?|===?|IN|not)[^\n]{0,20}'(?:cancelled|completed)'/]));
    expect(names).toEqual([]);
  });
});

describe('it notices what a new file could do beside the rule', () => {
  const at = (body: string): SourceFile[] => [{ name: 'modules/flash-sales/service.ts', text: body }];
  const NEW = { 'modules/flash-sales/service.ts': 1 };
  it.each<[string, string, string]>([
    ['creates a booking', 'a booking', 'await tx.booking.create({ data });'],
    ['creates a booking', 'one nested in its customer', 'await tx.customer.update({ where, data: { bookings: { create: b } } });'],
    ['creates a booking', 'one in SQL', 'await tx.$executeRaw`INSERT INTO bookings (id) VALUES (1)`;'],
    ['creates a payment', 'a payment', 'await tx.payment.create({ data });'],
    ['creates a payment', 'many payments', 'await this.prisma.payment\n      .createMany({ data });'],
    ['creates a payment', 'one in SQL', 'await tx.$executeRaw`insert into "payments" (id) VALUES (1)`;'],
    ['writes a waiting list entry', 'an offer', "await tx.waitlistEntry.update({ where, data: { status: 'offered' } });"],
    ['writes a waiting list entry', 'an offer in SQL', "await tx.$executeRaw`UPDATE waitlist_entries SET status = 'offered'`;"],
  ])('%s: %s', (what, _name, body) => {
    expect(WRITES[what]!.found(at(body))).toEqual(NEW);
  });

  it.each<[string, string]>([
    ['Prisma', "const p = await tx.package.findFirst({ where: { id, saleStatus: 'open' } });"],
    ['a whole row', 'const p = await tx.package.findUnique({ where: { id } }); if (p.saleStatus) sell();'],
    ['SQL', 'const rows = await tx.$queryRaw`SELECT "saleStatus" FROM packages`;'],
    ['a row called view, without the rule', "const view = await tx.package.findUnique({ where: { id } }); if (view.saleStatus === 'open') sell();"],
  ])('the sale status read with %s', (_name, body) => {
    expect(ownStatus(at(body))).toEqual(NEW);
  });
});
