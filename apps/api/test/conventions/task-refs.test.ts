// Task 20.fix-1: the reference of a system task also goes into the audit's context, which takes codes of up to 80
// characters. One that does not fit undoes the whole transaction, so the task never exists. This test finds every call
// that opens one, fills its reference with real values and passes it through the audit's own rule.
//
// What it does not see: a context, or an input, that reaches the audit through a variable or a spread; `closeSystemIn`,
// which only takes references of tasks already open; and `createAutomatedIn`, whose reference (86 characters) stays out
// of the context: automations.test.ts opens those for real.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CALENDAR_ITEM_KINDS, CLAIM_KINDS } from '@mt/shared';
import { BookingAmendmentChange } from '../../src/generated/prisma/enums';
import { editionCancelledRef } from '../../src/modules/bookings';
import { KeyDatesService } from '../../src/modules/keydates/keydates.service';
import { createAdapters } from '../../src/modules/payments/adapters';
import { creditTaskRef, overdueTaskRef } from '../../src/modules/payments/core/amendment-plan.service';
import { coverageTaskRef } from '../../src/modules/payments/core/attempt-state';
import type { CardSessionTask } from '../../src/modules/payments/core/card-sessions/store';
import { disputeReviewRef, disputeTaskRef } from '../../src/modules/payments/core/disputes.service';
import { LEDGER_CHECK_REF, ledgerCappedRef, ledgerCheckRef, ledgerUnreportedRef } from '../../src/modules/payments/core/ledger-check.service';
import type { LedgerFindingKind } from '../../src/modules/payments/core/ledger-check.service';
import { reconciliationTaskRef } from '../../src/modules/payments/core/reconciliation.service';
import { credentialsTaskRef } from '../../src/modules/payments/core/provider-health.service';
import { coverageLostTaskRef, mismatchTaskRef, refundFailedTaskRef, refundPendingTaskRef, refundReversedTaskRef, refundReviewTaskRef, externalRefundTaskRef } from '../../src/modules/payments/core/refunds.service';
import { REF } from '../../src/modules/suppliers/payment-schedule.service';
import { isAuditCode } from '../../src/platform/audit/audit.service';

const SRC = join(__dirname, '../../src');
const UUID = '3f2b8c1e-9d47-4a60-8b1f-5c7e2d9a0b34';
const DATE = '2026-12-24';
const INT = '2147483647'; // The largest value of an integer column.
const KINDS = Object.keys(LEDGER_CHECK_REF) as LedgerFindingKind[];

/** What each card session task is about: a session (cs_…), a refund intent, a charge token at its longest, or an hour. */
const SESSION = `cs_${'a'.repeat(32)}`;
const CHARGE = `ch_${'a'.repeat(40)}`;
const CARD: Record<CardSessionTask, string> = {
  extra_charge: CHARGE, reference_mismatch: CHARGE, duplicate_transaction: SESSION, reference_not_unique: SESSION, refund_conflict: UUID, refund_candidates: UUID,
  declines_spike: `${UUID}:2026122403`,
};

/** Values of the placeholders that are not an id, by the template as it is written. */
const VALUES: Record<string, () => Array<Record<string, string>>> = {
  '`bookings:amendment_inform:${e.bookingId}:v${to}`': () => [{ to: INT }],
  '`bookings:amendment_basis_drift:${b.id}:v${b.currentSnapshotVersion}`': () => [{ 'b.currentSnapshotVersion': INT }],
  '`bookings:cancellation_requested:${b.id}:${date}`': () => [{ date: DATE }],
  '`catalogue:claim_off:${raceId}:${kind}`': () => CLAIM_KINDS.map((kind) => ({ kind })),
  '`payments:card_${kind}:${subject}`': () => Object.entries(CARD).map(([kind, subject]) => ({ kind, subject })),
  // The reasons are read from the method's own type.
  '`automations:${reason}:${rule.id}`': () => {
    const union = /reason: ((?:'\w+'(?: \| )?)+), title: string/.exec(readFileSync(join(SRC, 'modules/automations/engine.ts'), 'utf8'))?.[1] ?? '';
    return [...union.matchAll(/'(\w+)'/g)].map((m) => ({ reason: m[1]! }));
  },
};

/** References that are not written as a template in the call: file and expression, and what they give. */
const CALLS: Record<string, () => string[]> = {
  'modules/bookings/edition-task.ts editionCancelledRef(change.editionId)': () => [editionCancelledRef(UUID)],
  'modules/keydates/keydates.service.ts ref': () => CALENDAR_ITEM_KINDS.map((k) => (KeyDatesService.prototype as unknown as { ref(kind: string, id: string, date: string): string }).ref(k, UUID, DATE)),
  'modules/payments/core/amendment-plan.service.ts ref': () => [creditTaskRef(UUID)],
  'modules/payments/core/amendment-plan.service.ts overdueTaskRef(r.bookingId, ymd(r.dueDate))': () => [overdueTaskRef(UUID, DATE)],
  'modules/payments/core/app-refunds.service.ts refundReviewTaskRef(refundId)': () => [refundReviewTaskRef(UUID)],
  'modules/payments/core/attempt-state.ts coverageTaskRef(err.paymentId)': () => [coverageTaskRef(UUID)],
  'modules/payments/core/disputes.service.ts disputeTaskRef(d.id)': () => [disputeTaskRef(UUID)],
  // An `eventId` is a webhook event's id, or what the reconciliation writes: for a known dispute and for a new one.
  'modules/payments/core/disputes.service.ts disputeReviewRef(eventId)': () => [UUID, `sweep:${UUID}:${DATE}:${UUID}`, `sweep:new:${DATE}:${UUID}`].map(disputeReviewRef),
  'modules/payments/core/ledger-check.service.ts ledgerCheckRef(f)': () => KINDS.map((kind) => ledgerCheckRef({ kind, entityId: UUID })),
  'modules/payments/core/ledger-check.service.ts ledgerCappedRef(kind)': () => KINDS.map(ledgerCappedRef),
  'modules/payments/core/ledger-check.service.ts ledgerUnreportedRef(part.map((u) => u.finding))': () => [ledgerUnreportedRef(KINDS.map((kind) => ({ kind, entityId: UUID })))],
  "modules/payments/core/ledger-check.service.ts 'payments:ledger_check:probe'": () => ['payments:ledger_check:probe'],
  'modules/payments/core/reconciliation.service.ts this.differenceTask': () => [reconciliationTaskRef('unknown_gateway_refund', 'x'.repeat(255))],
  'modules/payments/core/refunds.service.ts refundFailedTaskRef(r.id)': () => [refundFailedTaskRef(UUID)],
  'modules/payments/core/refunds.service.ts refundReviewTaskRef(r.id)': () => [refundReviewTaskRef(UUID)],
  'modules/payments/core/refunds.service.ts coverageLostTaskRef(booking.id)': () => [coverageLostTaskRef(UUID)],
  // Task 23.8.
  'modules/payments/core/refunds.service.ts refundReversedTaskRef(r.id)': () => [refundReversedTaskRef(UUID)],
  'modules/payments/core/refunds.service.ts externalRefundTaskRef(r.id)': () => [externalRefundTaskRef(UUID)],
  // Task 22.2.
  'modules/payments/core/refunds.service.ts mismatchTaskRef(paymentId)': () => [mismatchTaskRef(UUID)],
  'modules/payments/core/attempts.service.ts mismatchTaskRef(p.id)': () => [mismatchTaskRef(UUID)],
  'modules/payments/core/payment-mismatch.service.ts mismatchTaskRef(p.id)': () => [mismatchTaskRef(UUID)],
  'modules/payments/core/provider-health.service.ts credentialsTaskRef(accountId)': () => [credentialsTaskRef(UUID)],
  'modules/payments/core/refund-sync.service.ts refundPendingTaskRef(r.id)': () => [refundPendingTaskRef(UUID)],
  'modules/payments/core/refund-sync.service.ts refundPendingTaskRef(row.id)': () => [refundPendingTaskRef(UUID)],
  // The number counts the voided payments of one cost: it fits up to 9999.
  'modules/suppliers/payment-schedule.service.ts ref': () => [REF.upcoming(UUID, 9999, DATE), REF.overdue(UUID, 9999, DATE), REF.releasePassed(UUID, DATE)],
  'modules/suppliers/payment-schedule.service.ts REF.costReview(booking.packageId)': () => [REF.costReview(UUID)],
};

/** Lists joined inside a context, which fit because their values are few. */
const JOINED: Record<string, () => string> = {
  "e.changes.join(':')": () => Object.values(BookingAmendmentChange).join(':'),
  "Object.keys(patch.credentials ?? {}).sort().join(':') || 'webhookSecret'": () =>
    createAdapters({ webOrigin: 'http://localhost:3000' }).map((a) => a.manifest.account.fields.map((f) => f.key).sort().join(':')).sort((a, b) => b.length - a.length)[0]!,
};

const isId = (expression: string) => /(^|\.)id$|Id$/.test(expression);

/** A template with its placeholders filled in. An id is a UUID; anything else needs its value. */
function fill(template: string, values: Record<string, string> = {}): string {
  return template.slice(1, -1).replace(/\$\{([^}]*)\}/g, (_, expression: string) => {
    if (expression in values) return values[expression]!;
    if (isId(expression)) return UUID;
    throw new Error(`${template}: say in VALUES what ${expression} can be`);
  });
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return e.name === 'generated' ? [] : files(path);
  return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [path] : [];
});

const calls: Array<{ at: string; file: string; ref: string }> = [];
const joins: Array<{ at: string; text: string }> = [];
for (const path of files(SRC)) {
  const text = readFileSync(path, 'utf8');
  if (!text.includes('createSystemIn(') && !text.includes('.join(')) continue;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const file = relative(SRC, path).replace(/\\/g, '/');
  const at = (n: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const visit = (n: ts.Node, inContext: boolean): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'createSystemIn') {
      const input = n.arguments[1];
      const property = input && ts.isObjectLiteralExpression(input) ? input.properties.find((p) => p.name?.getText() === 'sourceRef') : undefined;
      const ref = property && ts.isPropertyAssignment(property) ? property.initializer.getText() : input && ts.isCallExpression(input) ? input.expression.getText() : '(not readable)';
      calls.push({ at: at(n), file, ref });
    }
    const context = inContext || (ts.isPropertyAssignment(n) && n.name.getText() === 'context');
    if (inContext && ts.isPropertyAssignment(n) && n.initializer.getText().includes('.join(')) joins.push({ at: at(n), text: n.initializer.getText() });
    ts.forEachChild(n, (child) => visit(child, context));
  };
  visit(source, false);
}

/** The references a call can write. A cut (`.slice(0, 80)`) is left out: what it would cut is what must not happen. */
function refsOf(call: { file: string; ref: string }): string[] {
  const known = CALLS[`${call.file} ${call.ref}`];
  if (known) return known();
  const template = call.ref.replace(/\.slice\(0, 80\)$/, '');
  if (!/^`[^`]*`$/.test(template)) throw new Error('say in CALLS what this reference can be');
  return (VALUES[template]?.() ?? [{}]).map((v) => fill(template, v));
}

describe('what goes into the audit context fits it (task 20.fix-1)', () => {
  it('every_system_task_reference_is_an_audit_code: at most 80 characters, and only those a code may have', () => {
    expect(calls.length).toBeGreaterThanOrEqual(50);
    const problems: string[] = [];
    for (const call of calls) {
      try {
        const refs = refsOf(call);
        if (refs.length === 0) problems.push(`${call.at} ${call.ref}: no values`);
        for (const ref of refs) if (!isAuditCode(ref)) problems.push(`${call.at} ${ref} (${ref.length} characters)`);
      } catch (err) {
        problems.push(`${call.at} ${call.ref}: ${(err as Error).message}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('it would have caught the reference that failed: the ledger check wrote up to 91 characters', () => {
    const old = KINDS.map((kind) => fill('`payments:ledger_check:${f.kind}:${f.entityId}`', { 'f.kind': kind }));
    expect(Math.max(...old.map((r) => r.length))).toBe(91);
    expect(old.filter((r) => !isAuditCode(r))).toHaveLength(3);
    expect(() => fill('`payments:new:${something}`')).toThrow('VALUES');
    expect(() => refsOf({ file: 'modules/new.ts', ref: 'newRef(x)' })).toThrow('CALLS');
  });

  it('a list joined inside a context is one that is known to fit; any other goes in `after` with its field class', () => {
    expect(joins.filter((j) => !JOINED[j.text])).toEqual([]);
    expect(joins.length).toBeGreaterThanOrEqual(2);
    for (const [text, longest] of Object.entries(JOINED)) expect([text, isAuditCode(longest())]).toEqual([text, true]);
  });
});
