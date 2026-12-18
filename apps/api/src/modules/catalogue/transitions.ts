import type { EditionStatus, RaceStatus, SaleStatus } from '@mt/shared';

// Transition tables (plan 0.1, section 6.1). A test walks every (from, to) pair and only these pass.

export const SALE_TRANSITIONS: Readonly<Record<SaleStatus, readonly SaleStatus[]>> = {
  draft: ['coming_soon', 'open'],
  coming_soon: ['open', 'closed', 'draft'],
  open: ['waitlist', 'sold_out', 'closed'],
  waitlist: ['open', 'closed'],
  sold_out: ['open', 'waitlist', 'closed'],
  closed: ['open'],
};

export const RACE_TRANSITIONS: Readonly<Record<RaceStatus, readonly RaceStatus[]>> = {
  draft: ['published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft'],
};

export const EDITION_TRANSITIONS: Readonly<Record<EditionStatus, readonly EditionStatus[]>> = {
  draft: ['announced', 'cancelled'],
  announced: ['draft', 'active', 'cancelled', 'completed'],
  active: ['completed', 'cancelled'],
  completed: [],
  cancelled: ['draft'],
};

export const canMove = <S extends string>(table: Readonly<Record<S, readonly S[]>>, from: S, to: S): boolean => table[from].includes(to);

/** Statuses a package must have been through before the public website may show it. */
export const PUBLIC_SALE_STATUSES: readonly SaleStatus[] = ['coming_soon', 'open', 'waitlist', 'sold_out', 'closed'];
/** Task 19.5: why the website does not show a package, first reason first. */
export type HiddenReason = 'demo' | 'raceArchived' | 'raceDraft' | 'editionDraft' | 'packageDraft';

/**
 * Whether the public website shows a package, and if not why: the one rule behind `publiclyVisible` (pricing-view.ts),
 * the same conditions as the public catalogue's filters (public.service.ts PUBLIC_RACE, VISIBLE_EDITION, VISIBLE_PACKAGE).
 */
export function packageVisibility(f: { raceStatus: RaceStatus | string; isDemo: boolean; editionStatus: EditionStatus | string; saleStatus: SaleStatus | string }): { visible: boolean; reason: HiddenReason | null } {
  const reason: HiddenReason | null = f.isDemo ? 'demo'
    : f.raceStatus === 'archived' ? 'raceArchived'
      : f.raceStatus !== 'published' ? 'raceDraft'
        : f.editionStatus === 'draft' ? 'editionDraft'
          : !PUBLIC_SALE_STATUSES.includes(f.saleStatus as SaleStatus) ? 'packageDraft'
            : null;
  return { visible: reason === null, reason };
}

/** Statuses in which a package is on sale or waiting for stock; its deposit can no longer be cleared. */
export const LIVE_SALE_STATUSES: readonly SaleStatus[] = ['open', 'waitlist', 'sold_out'];
