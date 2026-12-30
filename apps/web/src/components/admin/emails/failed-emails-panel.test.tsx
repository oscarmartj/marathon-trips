import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FailedEmailsPanel, FailedEmailsTable, type FailedEmail } from './failed-emails-panel';

// Task 24.2: the failed emails screen. Sending end to end is covered by apps/api/test/platform/mail-retry.test.ts.
const row = (over: Partial<FailedEmail>): FailedEmail => ({ id: 'e1', templateKey: 'crm.booking_approved', status: 'failed', reason: 'smtp_unreachable', reference: 'BK-ABC123', customerId: 'c1', failedAt: new Date().toISOString(), ...over });
const render = (rows: FailedEmail[]) => renderToStaticMarkup(<FailedEmailsTable rows={rows} onSend={() => undefined} />);

describe('failed emails', () => {
  it('says in words what did not go out and why, and names the button after the row', () => {
    const html = render([row({})]);
    expect(html).toContain('Booking approved');
    expect(html).toContain('BK-ABC123');
    expect(html).toContain('The mail server did not answer');
    expect(html).toContain('aria-label="Send again: Booking approved, BK-ABC123"');
    expect(html).toContain('href="/admin/customers/c1"');
  });

  it('offers no button for an expired one, and shows an unknown kind as it is', () => {
    const html = render([row({ status: 'expired', reason: 'stale', templateKey: 'custom.welcome', reference: null, customerId: null })]);
    expect(html).not.toContain('<button');
    expect(html).toContain('Too late to send');
    expect(html).toContain('custom.welcome');
    expect(html).toContain('No booking or customer');
  });

  it('says so when there is nothing, and starts with a loading status', () => {
    expect(render([])).toContain('Every email has gone out or is still being tried.');
    expect(renderToStaticMarkup(<FailedEmailsPanel />)).toContain('role="status"');
  });
});
