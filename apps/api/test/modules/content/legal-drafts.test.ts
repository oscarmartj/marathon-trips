// Task 12.3: the console command that creates the legal drafts (plan docs/plans/12.3-legal-pages.md, sections 4 and 7).
// Creation, idempotency and no-overwrite run on unique slugs; one case runs the real command on terms, privacy and
// complaints, whose en-AU rows are saved first and restored exactly afterwards.
import { business } from '@mt/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ACTOR } from '../../../src/platform/audit/audit.service';
import { ApiError } from '../../../src/platform/http/api-error';
import { ContentService } from '../../../src/modules/content/content.service';
import { type LegalDraft, MARKERS, complaintsDraft, createLegalDrafts, formatEffectiveDate, legalDrafts, termsDraft } from '../../../src/modules/content/legal-drafts';
import { LEGAL_DRAFT_REASON } from '../../../src/modules/content/legal-drafts/create-drafts';
import { TermsService } from '../../../src/modules/payments/core/terms.service';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { cleanBookingEvents } from '../../support/bookings';
import { closeCatalogue } from '../../support/catalogue';
import { contentAdmin, must } from '../../support/content';
import { pricedWorld } from '../../support/pricing';
import { approvedBooking, cleanPayments, payingCustomer, paymentsStaff } from '../../support/payments';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const REAL = ['terms', 'privacy', 'complaints'] as const;
type PageRow = Awaited<ReturnType<TestApp['prisma']['contentPage']['findMany']>>[number];

let t: TestApp;
let saved: PageRow[] = [];
beforeAll(async () => {
  t = await makeApp();
  saved = await t.prisma.contentPage.findMany({ where: { locale: 'en-AU', slug: { in: [...REAL] } } });
  await t.prisma.contentPage.deleteMany({ where: { locale: 'en-AU', slug: { in: [...REAL] } } });
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.contentPage.deleteMany({ where: { locale: 'en-AU', slug: { in: [...REAL] } } });
  for (const row of saved) await t.prisma.contentPage.create({ data: row });
  await closeCatalogue(t);
});

const content = () => t.app.get(ContentService);
/**
 * The real texts at their own addresses (task 22.5: only a legal address may hold them), with the en-AU rows cleared first;
 * this file already owns those three rows and restores them at the end.
 */
const freshDrafts = async (): Promise<LegalDraft[]> => {
  await t.prisma.contentPage.deleteMany({ where: { locale: 'en-AU', slug: { in: [...REAL] } } });
  return legalDrafts('3 December 2026').map((d) => ({ ...d }));
};
const rowsOf = (slugs: string[]) => t.prisma.contentPage.findMany({ where: { locale: 'en-AU', slug: { in: slugs } }, orderBy: { slug: 'asc' } });
const auditCount = (ids: string[]) => t.prisma.auditLog.count({ where: { action: 'content.page.created', entityId: { in: ids } } });

describe('createLegalDrafts', () => {
  it('creates each page as a draft legal page pending legal review, audited as the system', async () => {
    const drafts = await freshDrafts();
    const out = await createLegalDrafts(t.prisma, content(), drafts);
    expect(out.map((o) => o.result)).toEqual(['created', 'created', 'created']);
    for (const d of drafts) {
      const row = await t.prisma.contentPage.findUniqueOrThrow({ where: { locale_slug: { locale: 'en-AU', slug: d.slug } } });
      expect(row).toMatchObject({ status: 'draft', kind: 'legal', legalReviewPending: true, publishedAt: null, title: d.title, intro: d.intro, body: d.body, seoTitle: d.seoTitle, seoDescription: d.seoDescription });
      const audit = await t.prisma.auditLog.findMany({ where: { action: 'content.page.created', entityId: row.id } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorType: 'system', actorId: null });
    }
    // Task 12.8: the confirmed texts leave no marker to report.
    for (const o of out) expect(o.result === 'created' && o.markers).toEqual([]);
  });

  it('still reports the contact marker (and still sets legalReviewPending) when the business has no email', async () => {
    const [terms] = (await freshDrafts()).map((d) => ({ ...d }));
    const lacking = { ...termsDraft({ ...business, contactEmail: null }, '3 December 2026'), slug: terms!.slug };
    const out = await createLegalDrafts(t.prisma, content(), [lacking]);
    expect(out).toEqual([expect.objectContaining({ slug: lacking.slug, result: 'created', markers: [MARKERS.contact] })]);
    const row = await t.prisma.contentPage.findUniqueOrThrow({ where: { locale_slug: { locale: 'en-AU', slug: lacking.slug } } });
    expect(row).toMatchObject({ status: 'draft', legalReviewPending: true });
  });

  it('is idempotent: a second run leaves the three pages and writes nothing', async () => {
    const drafts = await freshDrafts();
    await createLegalDrafts(t.prisma, content(), drafts);
    const before = await rowsOf(drafts.map((d) => d.slug));
    const audits = await auditCount(before.map((r) => r.id));
    const again = await createLegalDrafts(t.prisma, content(), drafts);
    expect(again).toEqual(drafts.map((d) => ({ slug: d.slug, result: 'left', status: 'draft' })));
    expect(await rowsOf(drafts.map((d) => d.slug))).toEqual(before);
    expect(await auditCount(before.map((r) => r.id))).toBe(audits);
  });

  it('never overwrites: a published page with other words and no review flag stays exactly as it was', async () => {
    const drafts = await freshDrafts();
    const theirs = await t.prisma.contentPage.create({
      data: { locale: 'en-AU', slug: drafts[1]!.slug, kind: 'legal', title: 'Their privacy policy', body: 'Their words.', status: 'published', publishedAt: new Date(), legalReviewPending: false },
    });
    const out = await createLegalDrafts(t.prisma, content(), drafts);
    expect(out.map((o) => o.result)).toEqual(['created', 'left', 'created']);
    expect(out[1]).toEqual({ slug: drafts[1]!.slug, result: 'left', status: 'published' });
    expect(await t.prisma.contentPage.findUniqueOrThrow({ where: { id: theirs.id } })).toEqual(theirs);
    expect(await auditCount([theirs.id])).toBe(0);
  });

  it('a page created by someone else between the read and the write is left, not overwritten', async () => {
    const [d] = await freshDrafts();
    const racing = {
      create: async () => {
        await t.prisma.contentPage.create({ data: { locale: 'en-AU', slug: d!.slug, kind: 'legal', title: 'Racing', body: 'Theirs.' } });
        return content().create(SYSTEM_ACTOR as never, 'pages', { locale: 'en-AU', kind: 'legal', slug: d!.slug, title: d!.title, intro: '', body: d!.body, seoTitle: '', seoDescription: '', heroMediaId: null, reason: LEGAL_DRAFT_REASON });
      },
    };
    expect(await createLegalDrafts(t.prisma, racing, [d!])).toEqual([{ slug: d!.slug, result: 'left', status: null }]);
    expect((await t.prisma.contentPage.findUniqueOrThrow({ where: { locale_slug: { locale: 'en-AU', slug: d!.slug } } })).title).toBe('Racing');
  });

  it('an unexpected failure is not swallowed', async () => {
    const [d] = await freshDrafts();
    const failing = { create: async () => { throw new ApiError(500, 'boom', 'Boom'); } };
    await expect(createLegalDrafts(t.prisma, failing, [d!])).rejects.toMatchObject({ slug: d!.slug, code: 'boom' });
    expect(await t.prisma.contentPage.count({ where: { slug: d!.slug } })).toBe(0);
  });

  it('checks every draft before creating any: an invalid later draft leaves the earlier ones uncreated', async () => {
    const { runLegalDrafts } = await import('../../../src/modules/content/legal-drafts/run');
    const [a, b, c] = await freshDrafts();
    const lines: string[] = [];
    expect(await runLegalDrafts((l) => lines.push(l), [a!, b!, { ...c!, body: 'x'.repeat(50_001) }])).toBe(1);
    expect(lines).toEqual([`Failed on ${c!.slug}: legal_draft_invalid. Nothing was written.`]);
    expect(await t.prisma.contentPage.count({ where: { slug: { in: [a!.slug, b!.slug, c!.slug] } } })).toBe(0);
  });
});

describe('pnpm api:cli content:legal-drafts', () => {
  it('prints the remaining contact marker for a draft that lacks an email, and nothing for the confirmed texts', async () => {
    const { runLegalDrafts } = await import('../../../src/modules/content/legal-drafts/run');
    const [ok, , c] = await freshDrafts();
    const lacking = { ...complaintsDraft({ ...business, contactPhone: null }, '3 December 2026'), slug: c!.slug };
    const lines: string[] = [];
    expect(await runLegalDrafts((l) => lines.push(l), [ok!, lacking])).toBe(0);
    expect(lines).toEqual([`created ${ok!.slug} (draft, pending legal review)`, `created ${lacking.slug} (draft, pending legal review)`, `  to confirm before publishing: ${MARKERS.contact}`]);
  });

  it('exits 1 naming the page when a draft breaks the content rules, and writes nothing for it', async () => {
    const { runLegalDrafts } = await import('../../../src/modules/content/legal-drafts/run');
    const [d] = await freshDrafts();
    const lines: string[] = [];
    expect(await runLegalDrafts((l) => lines.push(l), [{ ...d!, title: '' }])).toBe(1);
    expect(lines).toEqual([`Failed on ${d!.slug}: legal_draft_invalid. Nothing was written.`]);
    expect(await t.prisma.contentPage.count({ where: { slug: d!.slug } })).toBe(0);
  });

  it('checks every draft before creating any: an invalid later draft leaves the earlier ones uncreated', async () => {
    const { runLegalDrafts } = await import('../../../src/modules/content/legal-drafts/run');
    const [a, b, c] = await freshDrafts();
    const lines: string[] = [];
    expect(await runLegalDrafts((l) => lines.push(l), [a!, b!, { ...c!, body: 'x'.repeat(50_001) }])).toBe(1);
    expect(lines).toEqual([`Failed on ${c!.slug}: legal_draft_invalid. Nothing was written.`]);
    expect(await t.prisma.contentPage.count({ where: { slug: { in: [a!.slug, b!.slug, c!.slug] } } })).toBe(0);
  });

  it('creates terms, privacy and complaints as drafts, then leaves them on a second run; the terms then work at checkout', async () => {
    const { runCli } = await import('../../../src/cli');
    const lines: string[] = [];
    expect(await runCli(['content:legal-drafts'], (l) => lines.push(l))).toBe(0);
    expect(lines.filter((l) => l.startsWith('created '))).toEqual(REAL.map((s) => `created ${s} (draft, pending legal review)`));
    expect(lines.some((l) => l.includes('to confirm before publishing'))).toBe(false); // task 12.8: no marker left
    const rows = await rowsOf([...REAL]);
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toMatchObject({ status: 'draft', kind: 'legal', legalReviewPending: true });
    const drafted = legalDrafts(formatEffectiveDate(new Date())).find((d) => d.slug === 'terms')!;
    expect(rows.find((r) => r.slug === 'terms')).toMatchObject({ title: drafted.title, intro: drafted.intro, body: drafted.body });

    const again: string[] = [];
    expect(await runCli(['content:legal-drafts'], (l) => again.push(l))).toBe(0);
    expect(again).toEqual(REAL.map((s) => `left ${s}: a page with this address already exists (draft)`));
    expect(await rowsOf([...REAL])).toEqual(rows);

    // Task 3.5 reused: Oscar publishes the drafted terms in the panel; checkout shows and accepts exactly those words.
    const admin = await contentAdmin(t);
    const terms = rows.find((r) => r.slug === 'terms')!;
    const pub = must(await admin.post(`/admin/content/pages/${terms.id}/status`, { status: 'published', version: terms.version }), 'publish terms').body;
    expect(pub.legalReviewPending).toBe(true);
    const staff = await paymentsStaff(t);
    const customer = await payingCustomer(t);
    const { reference, bookingId } = await approvedBooking(t, staff, await pricedWorld(staff), customer, { acceptTerms: false });
    const view = await t.http().get(`/booking-requests/${reference}/checkout-terms`).set('Cookie', customer.cookie);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ slug: 'terms', title: drafted.title, intro: drafted.intro, body: drafted.body });
    const ok = await t.http().post(`/booking-requests/${reference}/terms-acceptance`).set(STATE_HEADERS).set('Cookie', customer.cookie).send({ version: view.body.version, digest: view.body.digest });
    expect(ok.status).toBe(200);
    await t.app.get(TermsService).assertAccepted(bookingId);

    // One character changes: a new digest, the old one is refused, and the next payment needs a new acceptance (T21).
    must(await admin.patch(`/admin/content/pages/${terms.id}`, { body: `${drafted.body}.`, version: pub.version }), 'edit terms');
    const changed = await t.http().get(`/booking-requests/${reference}/checkout-terms`).set('Cookie', customer.cookie);
    expect(changed.body.digest).not.toBe(view.body.digest);
    expect(changed.body.acceptedAt).toBeNull();
    const stale = await t.http().post(`/booking-requests/${reference}/terms-acceptance`).set(STATE_HEADERS).set('Cookie', customer.cookie).send({ version: view.body.version, digest: view.body.digest });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('terms_changed');
    await expect(t.app.get(TermsService).assertAccepted(bookingId)).rejects.toMatchObject({ code: 'terms_not_accepted' });
    // The review notice was never touched by any of this.
    expect((await t.prisma.contentPage.findUniqueOrThrow({ where: { id: terms.id } })).legalReviewPending).toBe(true);
  });
});
