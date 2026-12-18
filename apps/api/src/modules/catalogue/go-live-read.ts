import { Inject, Injectable } from '@nestjs/common';
import type { EditionStatus, PackageSetupStep, RaceStatus, ReadinessItem, ReadinessStepState, SaleStatus } from '@mt/shared';
import { PackageReadiness } from './readiness';
import { SALE_TRANSITIONS, canMove } from './transitions';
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
}

/**
 * Task 19.5 (plan docs/plans/19.5.md): what the go-live checklist reads from the catalogue. Plain reads; each package's
 * readiness is the same rule that guards the move to `open` (readiness.ts), so the checklist and the gate cannot diverge.
 */
@Injectable()
export class EditionGoLiveReader {
  constructor(@Inject(PackageReadiness) private readonly readiness: PackageReadiness) {}

  /** The race and the edition, or null when the edition (or its race) is gone. */
  async edition(tx: Tx, editionId: string): Promise<EditionGoLiveFacts | null> {
    const e = await tx.raceEdition.findFirst({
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

  /** The edition's packages (not deleted), each with its readiness, in slug order. */
  async packages(tx: Tx, editionId: string): Promise<PackageGoLiveFacts[]> {
    const rows = await tx.package.findMany({
      where: { editionId, deletedAt: null },
      orderBy: [{ slug: 'asc' }, { id: 'asc' }],
      select: { id: true, slug: true, name: true, currency: true, saleStatus: true, version: true, _count: { select: { extras: true } } },
    });
    const out: PackageGoLiveFacts[] = [];
    for (const p of rows) {
      const r = await this.readiness.check(tx, p.id);
      if (!r) continue;
      out.push({
        id: p.id, slug: p.slug, name: enAu(p.name), currency: p.currency, saleStatus: r.saleStatus, version: p.version, extrasCount: p._count.extras,
        ready: r.ready, canOpenNow: r.ready && canMove(SALE_TRANSITIONS, r.saleStatus, 'open'), missing: r.missing, steps: r.steps,
      });
    }
    return out;
  }
}
