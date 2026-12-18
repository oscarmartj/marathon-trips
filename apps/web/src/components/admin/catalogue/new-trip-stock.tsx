'use client';

import Link from 'next/link';
import { t } from '@/lib/i18n-admin';
import { ConfirmButton } from '../kit';

const M = 'admin.newTrip.rooms';

interface UseStock {
  (id: string): void;
}
interface RemoveStock {
  (id: string): Promise<string | void>;
}

export interface UnusedPool {
  id: string;
  kind: string;
  label: string;
  capacity?: number;
  usage?: { canDelete: boolean };
}

/**
 * "N lists of places in this edition are not used by any entry or room" (review 19.9): each one named, with "Use it for
 * this room" where a room is being added, "Remove" after a question (the API refuses stock in use), and the edition's
 * places under Advanced. A notice, never a blocker.
 */
export function UnusedStockNotice({ pools, editionId, busy, onUse, onRemove }: {
  pools: readonly UnusedPool[];
  editionId: string;
  busy: boolean;
  /** Offered for room stock while a room is being added. */
  onUse?: UseStock;
  onRemove: RemoveStock;
}) {
  if (pools.length === 0) return null;
  return (
    <div className="notice stack" role="note" data-testid="new-trip-stock-left" aria-labelledby="new-trip-unused-title">
      <p id="new-trip-unused-title">{pools.length === 1 ? t(`${M}.unusedOne`) : t(`${M}.unused`, { count: pools.length })}</p>
      <ul className="stack">
        {pools.map((o) => (
          <li key={o.id} id={`new-trip-stock-${o.id}`} tabIndex={-1} data-pool={o.id}>
            {t(`${M}.unusedLine`, { label: o.label, count: o.capacity ?? 0 })}
            <span className="actions">
              {onUse && o.kind === 'room' ? (
                <button type="button" className="btn" data-testid="new-trip-stock-use" disabled={busy} onClick={() => onUse(o.id)}>{t(`${M}.useStock`, { label: o.label })}</button>
              ) : null}
              <ConfirmButton text={t(`${M}.removeStock`, { label: o.label })} body={t(`${M}.removeStockBody`, { label: o.label })} className="btn btn--plain" disabled={busy} onConfirm={() => onRemove(o.id)} />
            </span>
          </li>
        ))}
      </ul>
      <p><Link className="link-block" href={`/admin/editions/${editionId}#edition-pools-title`}>{t('admin.catalogue.packages.editor.advanced.stock')}</Link></p>
    </div>
  );
}
