import type { PrismaService } from '../platform/database/prisma.service';
import type { ErasureList } from './lists';

type State = 'live' | 'erased' | 'absent';

export interface ErasureState {
  customer: State;
  /** The sign-in account of the entry. Staff accounts are never looked at here. */
  account: State;
}

const stateOf = (row: { anonymisedAt: Date | null } | null): State => (!row ? 'absent' : row.anonymisedAt ? 'erased' : 'live');

/**
 * What this database still holds of one listed erasure (task 24.4). A restored backup can have the account and not yet
 * the customer record, which is only made with the first request, so both ids are looked at. `restore:report` and
 * `privacy:erasures-reapply` count with this, so that they cannot disagree.
 */
export async function erasureState(prisma: PrismaService, entry: ErasureList[number]): Promise<ErasureState> {
  const customer = entry.customerId ? await prisma.customer.findUnique({ where: { id: entry.customerId }, select: { anonymisedAt: true } }) : null;
  const account = entry.userId ? await prisma.user.findFirst({ where: { id: entry.userId, kind: 'customer' }, select: { anonymisedAt: true } }) : null;
  return { customer: stateOf(customer), account: stateOf(account) };
}

/** Still holds personal data. */
export const isPending = (s: ErasureState): boolean => s.customer === 'live' || s.account === 'live';
/** Nothing here has either id, so nothing confirms that the person is gone from this database. */
export const isUnmatched = (s: ErasureState): boolean => s.customer === 'absent' && s.account === 'absent';
