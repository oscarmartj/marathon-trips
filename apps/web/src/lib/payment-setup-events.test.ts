import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCOUNTS_CHANGED, RULES_CHANGED, notifyRulesChanged, onPaymentSetupChanged } from './payment-setup-events';

// Task 20.2 (review of the code, point 1): "Can customers pay?" on the gateways page is read again after any account or
// rule change on that page, so it never keeps a promise that a pause, a retirement or a switched-off rule took away.

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('payment set-up events', () => {
  it('a reader hears account and rule changes, and nothing after it stops listening', () => {
    const page = new EventTarget();
    let reads = 0;
    const stop = onPaymentSetupChanged(page, () => (reads += 1));
    page.dispatchEvent(new Event(ACCOUNTS_CHANGED));
    notifyRulesChanged(page);
    expect(reads).toBe(2);
    stop();
    page.dispatchEvent(new Event(ACCOUNTS_CHANGED));
    page.dispatchEvent(new Event(RULES_CHANGED));
    expect(reads).toBe(2);
  });

  it('the gateways page wires them: the rules section tells, the line and the accounts listen', () => {
    const routing = src('components/admin/routing-panel.tsx');
    // After every rule change that the API accepted, once the rules are read again.
    expect(routing).toMatch(/await load\(\);\s*\/\/[^\n]*\n\s*notifyRulesChanged\(window\);/);
    expect(src('components/admin/pay-readiness-panel.tsx')).toMatch(/onPaymentSetupChanged\(window, read\)/);
    expect(src('components/admin/gateways-panel.tsx')).toMatch(/addEventListener\(RULES_CHANGED, reload\)/);
    expect(src('components/admin/gateways-panel.tsx')).toMatch(/dispatchEvent\(new Event\(ACCOUNTS_CHANGED\)\)/);
  });
});
