import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CustomerExportRateLimitGuard } from '../../../src/modules/privacy/rate-limit.guard';
import type { CustomerStepUpPolicy } from '../../../src/platform/auth/customer-step-up.policy';
import { forbidden } from '../../../src/platform/http/api-error';

// Task 10.3, review round 2: every export request counts against its IP, but one refused for want of a step-up uses
// none of the user's hourly allowance.

const context = (ip: string, userId: string) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ ip, auth: { via: 'session', kind: 'customer', userId, sessionId: `s-${userId}`, mfaVerifiedAt: null } }) }) }) as unknown as ExecutionContext;

function guardWith(stepUpOk: () => boolean) {
  const policy = { requireIfTwoFactor: async () => { if (!stepUpOk()) throw forbidden('step_up_required', 'Confirm it is you'); } } as unknown as CustomerStepUpPolicy;
  return new CustomerExportRateLimitGuard(policy);
}

const outcome = (p: Promise<boolean>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

describe('customer export limits', () => {
  it('requests refused for a step-up end in 429 for their IP after 30, and leave the user\'s 5 untouched', async () => {
    let stepUpOk = false;
    const guard = guardWith(() => stepUpOk);
    const fromAttacker = await Promise.all(Array.from({ length: 31 }, () => outcome(guard.canActivate(context('203.0.113.7', 'u1')))));
    expect(fromAttacker.slice(0, 30).every((s) => s === 403)).toBe(true);
    expect(fromAttacker[30]).toBe(429);
    stepUpOk = true;
    const fromOwner = [];
    for (let i = 0; i < 6; i++) fromOwner.push(await outcome(guard.canActivate(context('198.51.100.9', 'u1'))));
    expect(fromOwner).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
