// Task 10.4 (plan docs/plans/10.4-instant-booking.md, section 4): which gateway accounts can confirm a booking on their
// own. Pure: the adapter's manifest, the account and the environment's mode decide; nothing is read here.
import type { PaymentMethod } from '@mt/shared';
import { MANUAL_KEY } from '../adapters/manual/manual';
import type { AccountForCall } from './gateway';
import type { AdapterManifest, PaymentModeName } from './provider';

/**
 * The only methods whose success can confirm a booking request without Oscar: a card or a card wallet, final when the
 * gateway reports it. Transfers, PayID, BPAY, direct debits (PayTo, BECS), buy now pay later and anything manual never.
 */
export const INSTANT_METHODS: readonly PaymentMethod[] = ['card', 'apple_pay', 'google_pay'];

/** Whether a payment through this account and method may confirm a booking request on its own. */
export function instantCapable(manifest: AdapterManifest | undefined, account: Pick<AccountForCall, 'adapterKey' | 'mode' | 'status'>, method: PaymentMethod, mode: PaymentModeName): boolean {
  if (!manifest || manifest.key !== account.adapterKey) return false;
  if (!INSTANT_METHODS.includes(method) || !manifest.methods.includes(method)) return false;
  if (!(manifest.capabilities.instantConfirmation ?? []).includes(method)) return false;
  if (manifest.key === MANUAL_KEY || manifest.capabilities.gatewayEvents === 'none' || manifest.capabilities.deferredCapture || manifest.status === 'planned') return false;
  if (account.status !== 'active' || account.mode !== mode) return false;
  // In live mode only a verified adapter, never a test-only one, with a live account (checked here as well as by routing).
  if (mode === 'live' && (manifest.status !== 'verified' || manifest.testOnly || account.mode !== 'live')) return false;
  return true;
}

/** Checked at start-up with the other manifest problems (registry.ts). */
export function instantManifestProblems(m: AdapterManifest): string[] {
  const declared = m.capabilities.instantConfirmation;
  if (!declared) return [];
  const problems: string[] = [];
  if (m.key === MANUAL_KEY) problems.push(`${m.key}: a manual method can never confirm a booking on its own`);
  if (m.capabilities.gatewayEvents === 'none') problems.push(`${m.key}: instant confirmation needs signed gateway events`);
  if (m.capabilities.deferredCapture) problems.push(`${m.key}: instant confirmation needs captured payments`);
  if (m.status === 'planned') problems.push(`${m.key}: a planned adapter cannot declare instant confirmation`);
  for (const method of declared) {
    if (!INSTANT_METHODS.includes(method)) problems.push(`${m.key}: ${method} can never confirm a booking on its own`);
    if (!m.methods.includes(method)) problems.push(`${m.key}: instant confirmation for ${method}, which it does not take`);
  }
  return problems;
}
