import { Inject, Injectable } from '@nestjs/common';
import type { EditionStatus, PackageSetupStep, RaceStatus, ReadinessItem, ReadinessStepState, SaleStatus } from '@mt/shared';
import { PackageReadiness } from './readiness';
import { SALE_TRANSITIONS, canMove, packageVisibility } from './transitions';
import type { HiddenReason } from './transitions';
import type { Tx } from './support';

const enAu = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const pick = o['en-AU'] ?? o.en ?? Object.values(o).find((x) => typeof x === 'string');
    if (typeof pick === 'string') return pick;
  }
  return '';
};

export interface EditionGoLiveFacts {
  race: { id: string; slug: string; name: string; status: RaceStatus; version: number; isDemo: boolean; distanceCount: number };
  edition: { id: string; year: number; status: EditionStatus; version: number };
}

export interface PackageGoLiveFacts {
  id: string;
  slug: string;
  name: string;
  currency: string;
  saleStatus: SaleStatus;
  version: number;
  extrasCount: number;
  ready: boolean;
  canOpenNow: boolean;
  missing: ReadinessItem[];
  steps: Record<PackageSetupStep, ReadinessStepState>;
  /** What the public website shows, by the same rule as the public catalogue (transitions.ts `packageVisibility`). */
  publiclyVisible: boolean;
  hiddenReason: HiddenReason | null;
}

/** The checklist reads at most this many packages of an edition (each is a handful of queries); the answer says so. */
export const GO_LIVE_PACKAGE_LIMIT = 20;

/**
 * Task 19.5 (plan docs/plans/19.5.md): what the go-live checklist reads from the catalogue. Plain reads; each package's
 * readiness is the same rule that guards the move to `open` (readiness.ts), so the checklist and the gate cannot diverge.
 */
@Injectable()
export class EditionGoLiveReader {
  constructor(@Inject(PackageReadiness) private readonly readiness: PackageReadiness) {}

  /** The race and the edition, or null when the edition (or its race) is gone. Plain reads, no lock. */
  async edition(db: Tx, editionId: string): Promise<EditionGoLiveFacts | null> {
    const e = await db.raceEdition.findFirst({
      where: { id: editionId, race: { deletedAt: null } },
      select: {
        id: true, year: true, status: true, version: true,
        race: { select: { id: true, slug: true, name: true, status: true, version: true, isDemo: true, _count: { select: { distances: true } } } },
      },
    });
    if (!e) return null;
    return {
      race: { id: e.race.id, slug: e.race.slug, name: enAu(e.race.name), status: e.race.status as RaceStatus, version: e.race.version, isDemo: e.race.isDemo, distanceCount: e.race._count.distances },
      edition: { id: e.id, year: e.year, status: e.status as EditionStatus, version: e.version },
    };
  }

  /**
   * The edition's packages (not deleted), at most GO_LIVE_PACKAGE_LIMIT in slug order, each with its readiness read
   * without row locks (`PackageReadiness.peek`), and how many there are in all. Not for deciding anything: opening goes
   * through the locked check. Task 19.6: `wanted` (the package page asking) is added after them when it belongs to this
   * edition, is not deleted and is not among them; a package of another edition is ignored, never read.
   */
  async packages(db: Tx, editionId: string, facts: EditionGoLiveFacts, wanted?: string): Promise<{ items: PackageGoLiveFacts[]; total: number }> {
    const where = { editionId, deletedAt: null };
    const select = { id: true, slug: true, name: true, currency: true, saleStatus: true, version: true, _count: { select: { extras: { where: { deletedAt: null } } } } } as const;
    const [total, first] = await Promise.all([
      db.package.count({ where }),
      db.package.findMany({ where, orderBy: [{ slug: 'asc' }, { id: 'asc' }], take: GO_LIVE_PACKAGE_LIMIT, select }),
    ]);
    const rows = [...first];
    if (wanted && !rows.some((p) => p.id === wanted)) {
      const extra = await db.package.findFirst({ where: { ...where, id: wanted }, select });
      if (extra) rows.push(extra);
    }
    const items: PackageGoLiveFacts[] = [];
    for (const p of rows) {
      const r = await this.readiness.peek(db, p.id);
      if (!r) continue;
      const vis = packageVisibility({ raceStatus: facts.race.status, isDemo: facts.race.isDemo, editionStatus: facts.edition.status, saleStatus: r.saleStatus });
      items.push({
        id: p.id, slug: p.slug, name: enAu(p.name), currency: p.currency, saleStatus: r.saleStatus, version: p.version, extrasCount: p._count.extras,
        ready: r.ready, canOpenNow: r.ready && canMove(SALE_TRANSITIONS, r.saleStatus, 'open'), missing: r.missing, steps: r.steps,
        publiclyVisible: vis.visible, hiddenReason: vis.reason,
      });
    }
    return { items, total };
  }
}
