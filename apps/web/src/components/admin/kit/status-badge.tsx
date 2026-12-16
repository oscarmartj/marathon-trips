import type { ReactNode } from 'react';
import { t } from '@/lib/i18n-admin';

export type Tone = 'neutral' | 'good' | 'attention' | 'bad';

// Tone is never carried by colour alone: each tone has its own shape in front of the label (WCAG 1.4.1).
const SHAPE: Record<Tone, string> = { neutral: '●', good: '✓', attention: '!', bad: '✕' };

/** A short status with a tone, a shape and a label. */
export function StatusBadge({ tone = 'neutral', label, children }: { tone?: Tone; label?: string; children?: ReactNode }) {
  return (
    <span className={`badge badge--${tone}`}>
      <span aria-hidden="true" className="badge__shape">{SHAPE[tone]}</span>
      {label ?? children}
    </span>
  );
}

export type StatusKind = 'race' | 'edition' | 'sale' | 'booking' | 'quote' | 'complaint';

const TONES: Record<StatusKind, Record<string, Tone>> = {
  race: { draft: 'attention', published: 'good', archived: 'neutral' },
  edition: { draft: 'attention', announced: 'good', active: 'good', completed: 'neutral', cancelled: 'bad' },
  sale: { draft: 'attention', coming_soon: 'attention', open: 'good', waitlist: 'attention', sold_out: 'neutral', closed: 'neutral' },
  booking: {
    requested: 'attention', approved: 'attention', deposit_paid: 'good', confirmed: 'good', balance_paid: 'good', completed: 'neutral',
    declined: 'bad', expired: 'bad', cancelled: 'bad', refunded: 'neutral',
  },
  quote: { draft: 'attention', sent: 'neutral', accepted: 'good', expired: 'bad', withdrawn: 'neutral' },
  complaint: { received: 'attention', acknowledged: 'attention', investigating: 'attention', resolved: 'good', closed: 'neutral', withdrawn: 'neutral' },
};

/** The wording of a status in plain words; a value this file does not know shows as itself with spaces, never as a key. */
export function statusLabel(kind: StatusKind, value: string): string {
  try {
    return t(`admin.kit.status.${kind}.${value}`);
  } catch {
    return value.replace(/_/g, ' ');
  }
}

/** Tone and label of one record status, ready to spread onto `StatusBadge`. */
export function entityStatus(kind: StatusKind, value: string): { tone: Tone; label: string } {
  return { tone: TONES[kind][value] ?? 'neutral', label: statusLabel(kind, value) };
}
