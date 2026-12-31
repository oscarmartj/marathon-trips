import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SystemMonitorPanel, SystemMonitorView, setAlertEmail } from './system-monitor-panel';

// Task 24.6: what the panel shows of the system monitor, and its one control: the daily email to the owners.
afterEach(() => vi.unstubAllGlobals());

const status = { status: 'attention' as const, reasons: ['job_overdue:payments.ledger', 'backup_stale'], alertEmail: { enabled: true, recipients: 1 } };
const view = (over: Partial<typeof status> = {}, canManage = true) =>
  renderToStaticMarkup(<SystemMonitorView status={{ ...status, ...over }} canManage={canManage} busy={false} onToggle={() => undefined} />);

describe('system monitor on the settings page', () => {
  it('lists the reason codes and offers to turn the email off', () => {
    const html = view();
    expect(html).toContain('job_overdue:payments.ledger');
    expect(html).toContain('backup_stale');
    expect(html).toContain('Turn off the email');
  });

  it('offers to turn it on again, and says when there is nothing to report', () => {
    const html = view({ status: 'ok' as never, reasons: [], alertEmail: { enabled: false, recipients: 1 } });
    expect(html).toContain('Turn on the email');
    expect(html).toContain('Nothing needs attention');
  });

  it('has no control for someone who may not change settings', () => {
    expect(view({}, false)).not.toContain('<button');
  });

  it('saves the setting with the version it read, through the settings route', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Response.json(init.method === 'PUT' ? { version: 4 } : [{ key: 'monitorAlertEmail', version: 3 }]);
    }));
    expect((await setAlertEmail(false)).status).toBe(200);
    expect(calls.map(([u, i]) => [i.method, u])).toEqual([['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings/monitorAlertEmail']]);
    expect(JSON.parse(calls[1]![1].body as string)).toEqual({ value: false, version: 3 });
    expect(calls[1]![1].headers).toMatchObject({ 'X-MT-CSRF': '1' });
  });

  it('starts with a loading status for screen readers', () => {
    expect(renderToStaticMarkup(<SystemMonitorPanel canManage />)).toContain('role="status"');
  });
});
