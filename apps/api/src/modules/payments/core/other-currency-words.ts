// What staff read about a dispute of money a gateway collected in another currency than the booking's (task 25.1). Written
// from what is recorded now, never added to: a refund that fails later, or money that comes back, would leave an older line
// saying what is no longer so. Amounts are the recorded ones, in the currency they happened in.
import { formatMinor } from './format';
import type { ProviderDispute, ProviderDisputeStatus } from './provider';

export interface DisputedMoney {
  amountMinor: bigint;
  currency: string;
  askedMinor: bigint;
  askedCurrency: string;
}
export interface DisputedNow {
  /** Given back to the customer by refunds that stand. */
  givenBackMinor: bigint;
  /** What left beyond what came in. */
  owedMinor: bigint;
}
export interface DisputeFacts {
  amountMinor: bigint;
  status: ProviderDisputeStatus;
  evidenceDueBy: Date | null;
  fundsWithdrawnAt: Date | null;
  fundsReinstatedAt: Date | null;
}

const brisbaneDay = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Brisbane', day: 'numeric', month: 'long', year: 'numeric' });

/** The task of one dispute, open or ended. `news`: what has just changed, when it is not the dispute itself. */
export function disputeWords(m: DisputedMoney, now: DisputedNow, d: DisputeFacts, news?: string): string {
  const say = (minor: bigint) => formatMinor(minor, m.currency);
  const taken = d.fundsWithdrawnAt !== null && d.fundsReinstatedAt === null;
  const open = d.status === 'open' || d.status === 'evidence_submitted';
  const collected = `We had asked for ${formatMinor(m.askedMinor, m.askedCurrency)} and the payment gateway collected ${say(m.amountMinor)}`;
  const nothingOwed = `Nothing is owed in ${m.currency} for this payment.`;
  const out = news ? [news] : [];
  if (open) {
    out.push(`The cardholder disputed ${say(d.amountMinor)} with their bank. ${collected}${now.givenBackMinor > 0n ? `, of which ${say(now.givenBackMinor)} has already been given back to the customer: the refund is in the evidence package, and it is the best answer to the bank` : ''}.`);
    if (taken) out.push(`The bank has taken ${say(d.amountMinor)}. ${now.owedMinor > 0n ? `More has left than came in: the customer owes ${say(now.owedMinor)}, which is our own money, unless a dispute is won.` : nothingOwed}`);
    out.push(`Download the evidence package from the booking's payments, submit it at the payment gateway ${d.evidenceDueBy ? `before ${brisbaneDay.format(d.evidenceDueBy)}` : 'before its due date'}, then mark it as submitted. Reminders and new payments are stopped while the dispute is open.`);
    return out.join('\n\n');
  }
  // Lost, but what the bank took is not in the ledger: not told yet, or more than was collected (which has its own task).
  const missing = d.status === 'lost' && d.fundsWithdrawnAt === null;
  out.push(`${d.status === 'lost' ? `The bank decided for the cardholder, on ${say(d.amountMinor)}.` : d.status === 'won' ? `The dispute of ${say(d.amountMinor)} was won.` : `The dispute of ${say(d.amountMinor)} was closed.`} ${collected}.`);
  if (missing) out.push(`The withdrawal of ${say(d.amountMinor)} is not recorded yet, so what the customer owes can still change. Check it at the payment gateway.`);
  else if (d.status !== 'lost' && taken) out.push(`The bank has not given ${say(d.amountMinor)} back yet, as far as the payment gateway has told us.`);
  if (now.owedMinor > 0n) out.push(`The customer owes ${say(now.owedMinor)}: it was given back to them and their bank has taken it too. That is not part of what the booking owes in ${m.askedCurrency}, and a payment in ${m.askedCurrency} does not settle it.`);
  else if (!missing) out.push(nothingOwed);
  out.push(now.owedMinor > 0n || missing
    ? `The booking stays closed to payments until the owner decides on this case: closing its review task allows it to be charged again in ${m.askedCurrency}.`
    : 'Check the booking, then close its review task if there is one, to allow reminders and payments again.');
  return out.join('\n\n');
}

/** A dispute that cannot be recorded as the gateway tells it. */
export function refusedDisputeWords(m: DisputedMoney, said: ProviderDispute, code: string): string {
  const funds = said.fundsReinstated ? 'the bank took the money and gave it back' : said.fundsWithdrawn ? 'the bank has taken the money' : 'the bank has not taken the money yet';
  return [
    `The payment gateway reports a dispute of ${formatMinor(said.amount.amountMinor, said.amount.currency)} (reference ${said.ref}, ${said.status.replace('_', ' ')}; ${funds}) that cannot be recorded as it is (${code}). We had asked for ${formatMinor(m.askedMinor, m.askedCurrency)} and it collected ${formatMinor(m.amountMinor, m.currency)}. Nothing was posted.`,
    'Check it at the payment gateway and answer the bank there. The booking stays closed to payments until its review task is closed: if the bank has money that was also given back, the customer owes it.',
  ].join('\n\n');
}
