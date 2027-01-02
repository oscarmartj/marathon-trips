import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FailedEmailsControls, FailedEmailsPanel, FailedEmailsTable, confirmBody, listPath, resendBody, type FailedEmail } from './failed-emails-panel';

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

  it('warns, before sending again, that an unconfirmed one may already have arrived', () => {
    expect(confirmBody('smtp_unconfirmed')).toContain('may already have it');
    expect(confirmBody('smtp_unreachable')).not.toContain('may already have it');
    expect(render([row({ reason: 'smtp_unconfirmed' })])).toContain('It may have arrived');
  });

  it('for one from before a restore, warns that it may have been delivered and sends the confirmation (task 24.13)', () => {
    expect(confirmBody('mail_not_sendable', true)).toContain('may already have been delivered');
    expect(confirmBody('mail_not_sendable', false)).not.toContain('may already');
    expect(resendBody(row({ beforeRestore: true }))).toEqual({ confirmBeforeRestore: true });
    expect(resendBody(row({}))).toEqual({});
  });

  it('says that a refusal may be the address (task 24.13)', () => {
    expect(render([row({ reason: 'smtp_refused' })])).toContain('The address or the message was refused');
  });

  it('can be narrowed to one reason and paged', () => {
    expect(listPath('', 1)).toBe('/admin/mail/failed?page=1');
    expect(listPath('smtp_setup', 3)).toBe('/admin/mail/failed?page=3&reason=smtp_setup');
    const html = renderToStaticMarkup(<FailedEmailsControls reason="smtp_setup" page={2} pageSize={50} total={120} onReason={() => undefined} onPage={() => undefined} />);
    expect(html).toContain('What happened');
    expect(html).toContain('The mail server refused our account');
    expect(html).toContain('Page 2 of 3');
    expect(html).toContain('Previous');
    expect(html).toContain('Next');
  });
});
