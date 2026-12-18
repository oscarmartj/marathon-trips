// What is paid and still owed on one booking, for the panel (task 19.7, plan docs/plans/19.7.md, section 3.2). Built on
// payable() and allocate(), the same numbers the customer area shows: nothing here decides what can be charged.
import { allocate } from './allocation';
import { payable } from './payable';

export interface SummaryItem {
  kind: string;
  sequence: number;
  amountMinor: bigint;
  dueDate: Date;
}

export interface MoneySummary {
  planned: boolean;
  paidMinor: bigint;
  outstandingMinor: bigint;
  overpaidMinor: bigint;
  nextDue: { kind: string; dueDate: string; amountMinor: bigint } | null;
  lastDueDate: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * `allocatableMinor` is bookingCash().allocatableMinor in this environment's mode: what fills the plan (negative is a
 * receivable, shown as nothing paid). `nextDue` is the first active item not fully covered, with what is left of it;
 * `lastDueDate` the due date of the last item not fully covered.
 */
export function moneySummary(items: readonly SummaryItem[], allocatableMinor: bigint): MoneySummary {
  const p = payable(items, allocatableMinor);
  const split = allocate(items, allocatableMinor);
  const bySeq = new Map(items.map((i) => [i.sequence, i]));
  const open = split.items.filter((i) => i.paidMinor < i.amountMinor);
  const first = open[0];
  const last = open[open.length - 1];
  return {
    planned: items.length > 0,
    paidMinor: p.collectedMinor,
    outstandingMinor: p.outstandingMinor,
    overpaidMinor: split.overpaidMinor,
    nextDue: first ? { kind: bySeq.get(first.sequence)!.kind, dueDate: day(bySeq.get(first.sequence)!.dueDate), amountMinor: first.amountMinor - first.paidMinor } : null,
    lastDueDate: last ? day(bySeq.get(last.sequence)!.dueDate) : null,
  };
}

export const summaryJson = (s: MoneySummary) => ({
  planned: s.planned,
  paidMinor: s.paidMinor.toString(),
  outstandingMinor: s.outstandingMinor.toString(),
  overpaidMinor: s.overpaidMinor.toString(),
  nextDue: s.nextDue ? { ...s.nextDue, amountMinor: s.nextDue.amountMinor.toString() } : null,
  lastDueDate: s.lastDueDate,
});
