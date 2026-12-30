import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../platform/database/prisma.service';
import { notFound } from '../../platform/http/api-error';
import { view } from './support';
import { PUBLIC_RACE, withNotApplied } from './redirect-rules';
import { NO_CLAIMS, claimsIn, isLegalAddress, makesUnapprovedClaim, omitClaims, publicString, type ClaimModel } from '../../platform/claims';
import { raceClaimsAllowed } from '../catalogue';

/** Task 22.5: a global entry that uses a claim word is not served; the image's words are emptied instead. */
const clean = (model: ClaimModel) => (row: object) => claimsIn(model, row as Record<string, unknown>, NO_CLAIMS).length === 0;
const cleanMedia = <T extends { altText: string } | null>(m: T, allowed: ReadonlySet<string> = NO_CLAIMS): T =>
  m && makesUnapprovedClaim(m.altText, allowed) ? { ...m, altText: '' } : m;

const UNTITLED = 'Information';

/**
 * Task 22.5: a published page is never taken down. One that is not on a legal address is served without the paragraphs that
 * make a claim (the report and a staff task list them); the stored page is not changed.
 */
function words(p: { slug: string; title: string; intro: string; body: string; seoTitle: string; seoDescription: string }) {
  const { slug, title, intro, body, seoTitle, seoDescription } = p;
  if (isLegalAddress(slug)) return { title, intro, body, seoTitle, seoDescription, beingUpdated: false };
  const shown = omitClaims(body, NO_CLAIMS);
  return {
    // Every paragraph left out: the website says the page is being updated, in its own words, instead of showing nothing.
    beingUpdated: shown.omitted.length > 0 && shown.text === '',
    title: publicString(title, NO_CLAIMS, UNTITLED), intro: omitClaims(intro, NO_CLAIMS).text, body: shown.text,
    seoTitle: publicString(seoTitle, NO_CLAIMS), seoDescription: publicString(seoDescription, NO_CLAIMS),
  };
}

const media = { select: { src: true, altText: true, decorative: true, width: true, height: true } } as const;

/** What the public site reads: published content only, plain text, no ids of staff and no drafts. */
@Injectable()
export class PublicContentService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async page(slug: string, locale: string) {
    const p = await this.prisma.contentPage.findFirst({ where: { slug, locale, status: 'published' }, include: { heroMedia: media } });
    if (!p) throw notFound('not_found', 'Not found');
    return view({
      slug: p.slug, locale: p.locale, kind: p.kind, ...words(p),
      legalReviewPending: p.kind === 'legal' && p.legalReviewPending, publishedAt: p.publishedAt, updatedAt: p.updatedAt, heroMedia: isLegalAddress(p.slug) ? p.heroMedia : cleanMedia(p.heroMedia),
    });
  }

  /** Published general pages, for the sitemap and the `/pages/[slug]` route. */
  async pages(locale: string) {
    const rows = await this.prisma.contentPage.findMany({ where: { locale, status: 'published', kind: 'general' }, select: { slug: true, title: true, updatedAt: true }, orderBy: { slug: 'asc' }, take: 500 });
    return view({ items: rows.map((r) => (isLegalAddress(r.slug) ? r : { ...r, title: publicString(r.title, NO_CLAIMS, UNTITLED) })) });
  }

  async guide(raceSlug: string, locale: string) {
    const g = await this.prisma.contentGuide.findFirst({
      where: { locale, status: 'published', race: { slug: raceSlug, ...PUBLIC_RACE } },
      include: { heroMedia: media, race: { select: { claims: { where: { enabled: true }, select: { kind: true } } } } },
    });
    if (!g) throw notFound('not_found', 'Not found');
    const allowed = raceClaimsAllowed(g.race.claims);
    const text = (s: string) => publicString(s, allowed);
    return view({
      raceSlug, locale: g.locale, course: text(g.course), climate: text(g.climate), entry: text(g.entry), travelTips: text(g.travelTips), seoTitle: text(g.seoTitle), seoDescription: text(g.seoDescription),
      publishedAt: g.publishedAt, updatedAt: g.updatedAt, heroMedia: cleanMedia(g.heroMedia, allowed),
    });
  }

  async faqs(locale: string) {
    const rows = await this.prisma.contentFaq.findMany({
      where: { locale, status: 'published' }, select: { id: true, category: true, question: true, answer: true, sortOrder: true },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }], take: 500,
    });
    return view({ items: rows.filter(clean('ContentFaq')) });
  }

  /** Banners that are published and inside their window right now. */
  async banners(locale: string, now = new Date()) {
    const rows = await this.prisma.contentBanner.findMany({
      where: { locale, status: 'published', AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] },
      select: { id: true, message: true, linkLabel: true, linkHref: true, tone: true },
      orderBy: [{ createdAt: 'desc' }], take: 50,
    });
    return view({ items: rows.filter(clean('ContentBanner')).slice(0, 5) });
  }

  async menu(locale: string) {
    const rows = await this.prisma.contentMenuItem.findMany({
      where: { locale, status: 'published' }, select: { location: true, label: true, href: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], take: 200,
    });
    const out: Record<'header' | 'footer_company' | 'footer_legal', Array<{ label: string; href: string }>> = { header: [], footer_company: [], footer_legal: [] };
    for (const r of rows.filter(clean('ContentMenuItem'))) out[r.location].push({ label: r.label, href: r.href });
    return out;
  }

  async redirects() {
    const rows = await this.prisma.contentRedirect.findMany({ where: { enabled: true }, select: { fromPath: true, toPath: true, statusCode: true }, orderBy: { fromPath: 'asc' }, take: 1000 });
    // A race that is public now wins its address back from a redirect made when no race had it (task 21.5). Decided here, when
    // the web app refreshes its list (at most every 30 seconds), so page requests cost nothing more. Rows that break the
    // shared rule are for the web app to refuse, by that same rule.
    return { items: (await withNotApplied(this.prisma, rows)).filter((r) => r.notApplied !== 'race_exists').map(({ fromPath, toPath, statusCode }) => ({ fromPath, toPath, statusCode })) };
  }
}
