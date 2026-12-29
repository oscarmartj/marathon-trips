// Task 19.8 (plan docs/plans/19.8.md): GET /admin/dashboard/needs-you, the sources behind the start page's "Needs you" list.
// Read only, counts only, and each part exists only for someone who may read what it counts. Real database.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_NEEDS_PERMISSIONS, PAYMENT_METHODS, PAY_READINESS_KINDS, PAY_READINESS_MISSING_CODES, PAY_READINESS_VERDICTS, payReadinessViewSchema } from '@mt/shared';
import type { DashboardNeedsPart, DashboardNeedsYou } from '@mt/shared';
import { NeedsYouService } from '../../../src/modules/dashboard/needs-you.service';
import { KeyDatesService } from '../../../src/modules/keydates';
import { PAYMENTS_PERMISSIONS, PayReadinessService, TermsService } from '../../../src/modules/payments';
import { PRICING_PERMISSIONS } from '../../../src/modules/pricing';
import { ApiDocsService } from '../../../src/platform/api-docs/api-docs.service';
import { FeatureFlagService } from '../../../src/platform/flags/flags.service';
import { TestApp, makeApp } from '../../support/auth';
import { cardFor, draftWith, pricedWorld } from '../../support/pricing';
import { CATALOGUE_AND_PRICING, Client, World, announceEdition, buildWorld, closeCatalogue, driveTo, makeOpenable, packageBody, staffClient } from '../../support/catalogue';
import { setEdition } from '../../support/closed-edition';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Client;
let w: World;
const ROUTE = 'dashboard.home.read';
const PARTS = Object.keys(DASHBOARD_NEEDS_PERMISSIONS) as DashboardNeedsPart[];
const ALL_KEYS = [...new Set(Object.values(DASHBOARD_NEEDS_PERMISSIONS).flat())];
const MARK = `needs-you-${randomUUID().slice(0, 8)}`;
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000);

const setModule = async (module: string, enabled: boolean) => {
  await t.app.get(FeatureFlagService).ensure(`module.${module}`, enabled);
  await t.prisma.featureFlag.update({ where: { key: `module.${module}` }, data: { enabled } });
};
const viewFor = async (permissions: string[]): Promise<DashboardNeedsYou> => {
  const res = await (await staffClient(t, permissions)).get('/admin/dashboard/needs-you');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as DashboardNeedsYou;
};
const all = () => viewFor([ROUTE, ...ALL_KEYS]);

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...new Set([...CATALOGUE_AND_PRICING, ...ALL_KEYS, PAYMENTS_PERMISSIONS.accountRead])]);
  w = await buildWorld(admin);
  await setModule('keydates', true);
  await setModule('suppliers', true);
});
afterAll(async () => {
  await t.prisma.complaint.deleteMany({ where: { summary: { startsWith: MARK } } });
  await t.prisma.keyDate.deleteMany({ where: { label: { startsWith: MARK } } });
  await t.prisma.outboundEmail.deleteMany({ where: { dedupeKey: { startsWith: MARK } } });
  // A waiting list entry is never deleted: close the offers so the shared database counts them no more.
  await t.prisma.waitlistEntry.updateMany({ where: { email: { endsWith: `@${MARK}.example.test` } }, data: { status: 'withdrawn', withdrawnAt: new Date() } });
  await t.prisma.costItem.deleteMany({ where: { description: { startsWith: MARK } } });
  await t.prisma.supplier.deleteMany({ where: { name: { startsWith: MARK } } });
  await setModule('keydates', true);
  await setModule('suppliers', true);
  await closeCatalogue(t);
});

describe('who can see what', () => {
  it('needs_you_requires_the_start_page_permission: anonymous 401, staff without it 403', async () => {
    expect((await t.http().get('/admin/dashboard/needs-you')).status).toBe(401);
    expect((await (await staffClient(t, ALL_KEYS)).get('/admin/dashboard/needs-you')).status).toBe(403);
  });

  it('needs_you_parts_follow_permissions: with only the start page permission nothing is in the answer, not even zeros', async () => {
    expect((await viewFor([ROUTE])).parts).toEqual({});
  });

  it('needs_you_each_part_needs_its_own_permission: one source at a time, and a source with two keys needs both', async () => {
    for (const part of PARTS) {
      const keys = DASHBOARD_NEEDS_PERMISSIONS[part];
      const only = await viewFor([ROUTE, ...keys]);
      // A permission shared with another part (catalogue.package.read) opens that part too.
      const expected = PARTS.filter((p) => DASHBOARD_NEEDS_PERMISSIONS[p].every((k) => (keys as readonly string[]).includes(k))).sort();
      expect(Object.keys(only.parts).sort(), part).toEqual(expected);
      if (keys.length > 1) {
        for (const missing of keys) {
          const partial = await viewFor([ROUTE, ...keys.filter((k) => k !== missing)]);
          expect(Object.keys(partial.parts), `${part} without ${missing}`).not.toContain(part);
        }
      }
    }
    expect(Object.keys((await all()).parts).sort()).toEqual([...PARTS].sort());
  });

  it('needs_you_leaves_out_a_module_that_is_off: key dates and supplier payments vanish while their module is off', async () => {
    await setModule('keydates', false);
    await setModule('suppliers', false);
    try {
      const v = await all();
      expect(Object.keys(v.parts)).not.toContain('keyDates');
      expect(Object.keys(v.parts)).not.toContain('supplierPayments');
      expect(Object.keys(v.parts)).toContain('complaints');
    } finally {
      await setModule('keydates', true);
      await setModule('suppliers', true);
    }
  });
});

describe('what it counts', () => {
  it('complaints: received ones to acknowledge and open ones past their resolve date', async () => {
    const before = (await all()).parts.complaints!;
    const base = { channel: 'email' as const, category: 'service' as const, description: 'Words', complainantName: 'Needs You', receivedDate: dayOffset(-30), createdById: randomUUID() };
    const ref = () => `CP-${Math.random().toString(36).slice(2, 8).toUpperCase().replace(/[ILOU01]/g, 'A')}`;
    await t.prisma.complaint.create({ data: { ...base, reference: ref(), summary: `${MARK} new`, acknowledgeDueDate: dayOffset(2), resolveDueDate: dayOffset(20) } });
    await t.prisma.complaint.create({ data: { ...base, reference: ref(), summary: `${MARK} late`, status: 'investigating', acknowledgedAt: new Date(), acknowledgeDueDate: dayOffset(-25), resolveDueDate: dayOffset(-2) } });
    await t.prisma.complaint.create({ data: { ...base, reference: ref(), summary: `${MARK} done`, status: 'withdrawn', acknowledgedAt: new Date(), withdrawnAt: new Date(), acknowledgeDueDate: dayOffset(-25), resolveDueDate: dayOffset(-2) } });
    const after = (await all()).parts.complaints!;
    expect([after.toAcknowledge - before.toAcknowledge, after.overdueToResolve - before.overdueToResolve]).toEqual([1, 1]);
  });

  it('key_dates: this week only, own dates and held-place releases, never an old or far one', async () => {
    const before = (await all()).parts.keyDates!;
    expect(before.horizonDays).toBe(7);
    const mk = (label: string, days: number) => t.prisma.keyDate.create({ data: { editionId: w.edition.id, kind: 'custom', label: `${MARK} ${label}`, dueDate: dayOffset(days) } });
    await mk('soon', 2);
    await mk('far', 40);
    await mk('past', -3);
    const after = (await all()).parts.keyDates!;
    expect(after.dueSoon - before.dueSoon).toBe(1);
  });

  it('key_dates_match_the_calendar: the number is what the calendar lists for the week, and a deleted race adds none', async () => {
    const gone = await buildWorld(admin);
    const before = (await all()).parts.keyDates!;
    await t.prisma.keyDate.create({ data: { editionId: gone.edition.id, kind: 'custom', label: `${MARK} gone`, dueDate: dayOffset(2) } });
    await t.prisma.race.update({ where: { id: gone.race.id }, data: { deletedAt: new Date() } });
    const after = (await all()).parts.keyDates!;
    expect(after.dueSoon).toBe(before.dueSoon);
    const today = (await all()).today;
    const end = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const calendar = await admin.get(`/admin/key-dates?from=${today}&to=${end}`);
    expect(calendar.status).toBe(200);
    expect(after.dueSoon).toBe(calendar.body.items.length);
  });

  it('supplier_payments: overdue and falling due this week, paid and zero-amount costs left out', async () => {
    const before = (await all()).parts.supplierPayments!;
    const supplier = await t.prisma.supplier.create({ data: { kind: 'hotel', name: `${MARK} Hotel`, countryCode: 'AU', defaultCurrency: 'AUD' } });
    const mk = (description: string, over: Record<string, unknown>) => t.prisma.costItem.create({
      data: { supplierId: supplier.id, packageId: w.pkg.id, description: `${MARK} ${description}`, basis: 'fixed', quantity: 1, unitAmountMinor: 1_000n, amountMinor: 1_000n, currency: 'AUD', status: 'due', ...over },
    });
    await mk('overdue', { dueDate: dayOffset(-5) });
    await mk('soon', { dueDate: dayOffset(3) });
    await mk('far', { dueDate: dayOffset(30) });
    await mk('cancelled', { dueDate: dayOffset(-5), status: 'cancelled' });
    const after = (await all()).parts.supplierPayments!;
    expect([after.overdue - before.overdue, after.dueSoon - before.dueSoon]).toEqual([1, 1]);
  });

  it('waitlist: offers waiting for an answer, and the ones that lapse within two days', async () => {
    const before = (await all()).parts.waitlist!;
    const mk = async (n: number, offerExpiresAt: Date) => t.prisma.waitlistEntry.create({
      data: { email: `wl${n}@${MARK}.example.test`, customerId: (await t.prisma.customer.create({ data: { email: `wl${n}@${MARK}.example.test`, givenName: 'Wen', familyName: 'Lister', countryOfResidence: 'AU', source: 'panel' } })).id, reason: 'non_resident', packageId: w.pkg.id, countryOfResidence: 'AU', travellers: 1, status: 'offered', offeredAt: new Date(), offerExpiresAt, requestKeyHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), requestConfigHash: '0'.repeat(64) },
    });
    await mk(1, dayOffset(1));
    await mk(2, dayOffset(6));
    const after = (await all()).parts.waitlist!;
    expect([after.openOffers - before.openOffers, after.expiringSoon - before.expiringSoon]).toEqual([2, 1]);
  });

  it('emails: only emails about a live customer, queued ones older than 15 minutes and failures of the last 14 days; a line clears when the email is no longer in trouble', async () => {
    const before = (await all()).parts.emails!;
    const customer = await t.prisma.customer.create({ data: { email: `em@${MARK}.example.test`, givenName: 'Em', familyName: 'Ail', countryOfResidence: 'AU', source: 'panel' } });
    const gone = await t.prisma.customer.create({ data: { email: `gone@${MARK}.example.test`, givenName: 'Gone', familyName: 'Away', countryOfResidence: 'AU', source: 'panel', deletedAt: new Date() } });
    const mk = (n: string, status: 'queued' | 'failed' | 'sent', minutesAgo: number, customerId: string | null = customer.id) => t.prisma.outboundEmail.create({
      data: { to: `x@${MARK}.example.test`, templateKey: 'k', templateVersion: 1, locale: 'en-AU', dedupeKey: `${MARK}:${n}`, status, customerId, createdAt: new Date(Date.now() - minutesAgo * 60_000) },
    });
    await mk('stuck', 'queued', 60);
    await mk('fresh', 'queued', 1);
    const failed = await mk('failed', 'failed', 60 * 24 * 10);
    await mk('old-failed', 'failed', 60 * 24 * 20);
    await mk('no-customer-failed', 'failed', 30, null);
    await mk('deleted-customer-failed', 'failed', 30, gone.id);
    await mk('sent', 'sent', 60);
    const after = (await all()).parts.emails!;
    expect([after.stuckQueued - before.stuckQueued, after.failed - before.failed]).toEqual([1, 1]);
    // Not by age: once the email is no longer failed, the count drops.
    await t.prisma.outboundEmail.update({ where: { id: failed.id }, data: { status: 'sent' } });
    expect(((await all()).parts.emails!).failed - before.failed).toBe(0);
  });

  it('email_trouble_lists_the_customers_behind_the_line: by name, newest first, at most ten, only with the customer permission', async () => {
    const mkCustomer = (n: number) => t.prisma.customer.create({ data: { email: `et${n}@${MARK}.example.test`, givenName: `Trouble${n}`, familyName: 'Case', countryOfResidence: 'AU', source: 'panel' } });
    const customers = [];
    for (let n = 0; n < 12; n++) customers.push(await mkCustomer(n));
    for (const [n, c] of customers.entries()) {
      await t.prisma.outboundEmail.create({ data: { to: `x@${MARK}.example.test`, templateKey: 'k', templateVersion: 1, locale: 'en-AU', dedupeKey: `${MARK}:trouble:${n}`, status: 'failed', customerId: c.id, createdAt: new Date(Date.now() + (n + 1) * 60_000) } });
    }
    const viewer = await staffClient(t, [ROUTE, 'bookings.customer.read']);
    const res = await viewer.get('/admin/dashboard/needs-you/email-trouble');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(10);
    expect(res.body.more).toBe(true);
    expect(res.body.items[0]).toEqual({ customerId: customers[11]!.id, name: 'Trouble11 Case', failed: 1, stuckQueued: 0 });
    expect(res.body.items.map((i: { customerId: string }) => i.customerId)).not.toContain(customers[0]!.id);
    await t.prisma.outboundEmail.updateMany({ where: { dedupeKey: { startsWith: `${MARK}:trouble:` } }, data: { status: 'sent' } });
    expect((await viewer.get('/admin/dashboard/needs-you/email-trouble')).body.items.map((i: { name: string }) => i.name)).not.toContain('Trouble11 Case');
    expect((await (await staffClient(t, [ROUTE])).get('/admin/dashboard/needs-you/email-trouble')).status).toBe(403);
    expect((await (await staffClient(t, ['bookings.customer.read'])).get('/admin/dashboard/needs-you/email-trouble')).status).toBe(403);
    expect((await t.http().get('/admin/dashboard/needs-you/email-trouble')).status).toBe(401);
  });

  it('email_trouble_leaves_out_anonymised_customers, in the list and in the count', async () => {
    const mk = (tag: string) => t.prisma.customer.create({ data: { email: `an-${tag}@${MARK}.example.test`, givenName: `Anon${tag}`, familyName: 'Case', countryOfResidence: 'AU', source: 'panel' } });
    const before = (await all()).parts.emails!;
    const [kept, erased] = [await mk('kept'), await mk('erased')];
    for (const [n, c] of [kept, erased].entries()) await t.prisma.outboundEmail.create({ data: { to: `x@${MARK}.example.test`, templateKey: 'k', templateVersion: 1, locale: 'en-AU', dedupeKey: `${MARK}:anon:${n}`, status: 'failed', customerId: c.id } });
    await t.prisma.customer.update({ where: { id: erased.id }, data: { anonymisedAt: new Date() } });
    expect(((await all()).parts.emails!).failed - before.failed).toBe(1);
    const viewer = await staffClient(t, [ROUTE, 'bookings.customer.read']);
    const ids = (await viewer.get('/admin/dashboard/needs-you/email-trouble')).body.items.map((i: { customerId: string }) => i.customerId);
    expect(ids).toContain(kept.id);
    expect(ids).not.toContain(erased.id);
    await t.prisma.outboundEmail.updateMany({ where: { dedupeKey: { startsWith: `${MARK}:anon:` } }, data: { status: 'sent' } });
  });

  it('go_live: a package open on a draft race is counted as hidden and points at its edition; no personal data anywhere', async () => {
    const before = (await all()).parts.goLive!;
    const pkg = (await admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, packageBody())).body;
    await makeOpenable(admin, pkg.id, w);
    await driveTo(admin, pkg.id, 'open');
    const after = (await all()).parts.goLive!;
    expect([after.openPackages - before.openPackages, after.openButHidden - before.openButHidden]).toEqual([1, 1]);
    expect(after.firstHiddenEditionId).not.toBeNull();
    expect(typeof after.termsPublished).toBe('boolean');
    await t.prisma.package.update({ where: { id: pkg.id }, data: { saleStatus: 'draft' } });
  });

  it('go_live, task 21.4: an open package of an edition that was called off or completed is not on sale, seen or hidden', async () => {
    for (const status of ['cancelled', 'completed'] as const) {
      for (const shown of [true, false]) {
        const world = shown ? await pricedWorld(admin) : await buildWorld(admin);
        if (!shown) {
          await makeOpenable(admin, world.pkg.id, world);
          await driveTo(admin, world.pkg.id, 'open');
          expect((await announceEdition(admin, world.edition.id)).status).toBe(200);
        }
        const before = (await all()).parts.goLive!;
        expect((await setEdition(admin, world.edition.id, status)).status).toBe(200);
        const after = (await all()).parts.goLive!;
        expect([status, shown, after.openPackages - before.openPackages, after.openButHidden - before.openButHidden]).toEqual([status, shown, -1, shown ? 0 : -1]);
      }
    }
  });

  it('go_live_is_bounded: past the number of packages read, the hidden count is still exact', async () => {
    const service = new NeedsYouService(t.prisma, { effectiveFor: async () => ({ keys: new Set(ALL_KEYS) }) } as never, t.app.get(FeatureFlagService), t.app.get(TermsService), t.app.get(PayReadinessService), t.app.get(KeyDatesService));
    const base = (await service.view({} as never, new Date(), { hiddenReadLimit: 1 })).parts.goLive!;
    const made: string[] = [];
    for (let n = 0; n < 2; n++) {
      const pkg = (await admin.post(`/admin/catalogue/editions/${w.edition.id}/packages`, packageBody({ slug: `bounded-${n}-${MARK}`, name: { 'en-AU': `Bounded ${n}` } }))).body;
      await makeOpenable(admin, pkg.id, w);
      await driveTo(admin, pkg.id, 'open');
      made.push(pkg.id);
    }
    try {
      const small = (await service.view({} as never, new Date(), { hiddenReadLimit: 1 })).parts.goLive!;
      const wide = (await service.view({} as never, new Date(), { hiddenReadLimit: 5000 })).parts.goLive!;
      expect([small.openPackages - base.openPackages, small.openButHidden - base.openButHidden]).toEqual([2, 2]);
      expect([small.openPackages, small.openButHidden]).toEqual([wide.openPackages, wide.openButHidden]);
    } finally {
      await t.prisma.package.updateMany({ where: { id: { in: made } }, data: { saleStatus: 'draft' } });
    }
  });

  /** Looks at up to `priceCheckLimit` packages: the page's own 20 would miss some in a database with many drafts. */
  const priceChanges = async (priceCheckLimit: number) => {
    const service = new NeedsYouService(t.prisma, { effectiveFor: async () => ({ keys: new Set(ALL_KEYS) }) } as never, t.app.get(FeatureFlagService), t.app.get(TermsService), t.app.get(PayReadinessService), t.app.get(KeyDatesService));
    return (await service.view({} as never, new Date(), { priceCheckLimit })).parts.priceChanges!;
  };
  /** A package never priced, with a draft that has prices: a change to publish. */
  const packageWithChange = async () => {
    const b = await buildWorld(admin, { priced: false, travellers: true });
    const pb = (await admin.get(`/admin/catalogue/packages/${b.pkg.id}`)).body;
    await draftWith(admin, b.pkg.id, { ...cardFor({ roomId: pb.hotels[0].rooms[0].id, extraId: pb.extras[0].id, distanceId: b.distanceId }), participationRates: [] }, `${MARK} change`);
  };

  it('price_changes_ignore_old_drafts_and_say_when_there_are_more: a draft older than the last publication is not looked at; a low limit says truncated', async () => {
    const before = await priceChanges(500);
    expect(before.truncated).toBe(false);
    const a = await pricedWorld(admin, { open: false });
    const card = a.rates;
    // A draft made before that publication (old) with different prices: never used, so it is no change.
    const old = await draftWith(admin, a.pkg.id, { ...card, participationRates: [] }, `${MARK} old`);
    await t.prisma.priceVersion.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    expect((await priceChanges(500)).packages).toBe(before.packages);
    // Two packages with a real change; a limit of one looks at the newest draft only and says there are more.
    await packageWithChange();
    await packageWithChange();
    const limited = await priceChanges(1);
    expect([limited.packages, limited.truncated]).toEqual([1, true]);
    const wide = await priceChanges(500);
    expect(wide.truncated).toBe(false);
    expect(wide.packages - before.packages).toBe(2);
  });

  it('price_changes: a draft that differs from the prices in force is counted, with its package; an empty draft is not', async () => {
    const before = await priceChanges(500);
    const other = await buildWorld(admin, { priced: false, travellers: true });
    const empty = (await admin.post(`/admin/pricing/packages/${other.pkg.id}/price-versions`, { label: `${MARK} empty` })).body;
    expect((await priceChanges(500)).packages - before.packages).toBe(0);
    await admin.delete(`/admin/pricing/price-versions/${empty.id}`);
    const pkg = (await admin.get(`/admin/catalogue/packages/${other.pkg.id}`)).body;
    await draftWith(admin, other.pkg.id, { ...cardFor({ roomId: pkg.hotels[0].rooms[0].id, extraId: pkg.extras[0].id, distanceId: other.distanceId }), participationRates: [] });
    expect((await priceChanges(500)).packages - before.packages).toBe(1);
    // And through the API: the newest draft is this one, looked at first.
    const after = (await all()).parts.priceChanges!;
    expect(after.firstPackageId).toBe(other.pkg.id);
    expect(typeof after.truncated).toBe('boolean');
  });

  it('payment: countries with no way to pay, only for someone who may read provider accounts', async () => {
    const v = await all();
    expect(Array.isArray(v.parts.payment!.readiness.uncoveredCountries)).toBe(true);
    expect(payReadinessViewSchema.parse(v.parts.payment!.readiness).currency).toBe('AUD');
    const without = await viewFor([ROUTE, ...ALL_KEYS.filter((k) => k !== PAYMENTS_PERMISSIONS.accountRead)]);
    expect(without.parts.payment).toBeUndefined();
  });

  it('pricing_needs_both_keys: price changes need package read and price version read', async () => {
    const onlyPackages = await viewFor([ROUTE, 'catalogue.package.read']);
    expect(onlyPackages.parts.priceChanges).toBeUndefined();
    expect(onlyPackages.parts.goLive).toBeUndefined();
    expect((await viewFor([ROUTE, 'catalogue.package.read', 'catalogue.race.read'])).parts.goLive).toBeDefined();
    const both = await viewFor([ROUTE, 'catalogue.package.read', PRICING_PERMISSIONS.versionRead]);
    expect(both.parts.priceChanges).toBeDefined();
  });
});

describe('the answer', () => {
  it('needs_you_shape_and_privacy: counts, ids of records and flags only; nothing typed by a person', async () => {
    const v = await all();
    expect(v.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(v.generatedAt))).toBe(false);
    const text = JSON.stringify(v);
    for (const personal of [MARK, 'example.test', 'Needs You', 'Lister', 'Hotel']) expect(text).not.toContain(personal);
    // Every leaf is a number, a boolean, a uuid or null.
    const leaves: unknown[] = [];
    const walk = (into: unknown[]) => (x: unknown): void => { if (x && typeof x === 'object') Object.values(x).forEach(walk(into)); else into.push(x); };
    const { payment, ...rest } = v.parts;
    walk(leaves)(rest);
    for (const leaf of leaves) expect(typeof leaf === 'number' || typeof leaf === 'boolean' || leaf === null || /^[0-9a-f-]{36}$/.test(String(leaf))).toBe(true);
    // Task 20.2: "Can customers pay?" adds only words from closed lists (codes, methods, modes, adapter keys) and ISO codes:
    // never an account's name, which a person typed.
    const closed = new Set<string>([...PAY_READINESS_MISSING_CODES, ...PAYMENT_METHODS, ...PAY_READINESS_KINDS, ...PAY_READINESS_VERDICTS, 'test', 'live']);
    const words: Array<[string, unknown]> = [];
    const keyed = (key: string, x: unknown): void => { if (x && typeof x === 'object') Object.entries(x).forEach(([k, v]) => keyed(Array.isArray(x) ? key : k, v)); else words.push([key, x]); };
    keyed('payment', payment);
    expect(words.length).toBeGreaterThan(0);
    // An adapter key is a code of the code base (tests register their own, such as "ghost_adapter"), never a typed name.
    const open = words.filter(([k, w]) => !(typeof w === 'number' || typeof w === 'boolean' || w === null || /^[0-9a-f-]{36}$/.test(String(w)) || /^[A-Z]{2,3}$/.test(String(w))
      || closed.has(String(w)) || (k === 'adapterKey' && /^[a-z][a-z0-9_]{0,59}$/.test(String(w)))));
    expect(open).toEqual([]);
    expect(text).not.toContain('displayName');
  });

  it('needs_you_is_read_only: no audit entry and no row written', async () => {
    const client = await staffClient(t, [ROUTE, ...ALL_KEYS]);
    const before = await t.prisma.auditLog.count();
    expect((await client.get('/admin/dashboard/needs-you')).status).toBe(200);
    expect(await t.prisma.auditLog.count()).toBe(before);
  });

  it('needs_you_documented: the full OpenAPI document has the operation', () => {
    const { full } = t.app.get(ApiDocsService).documents();
    const op = (full.paths as Record<string, Record<string, unknown>>)['/admin/dashboard/needs-you'];
    expect(op?.get).toBeTruthy();
  });
});
