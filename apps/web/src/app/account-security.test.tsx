import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AccountSecurityView, SessionList } from '@mt/shared';
import { DEVICE_BROWSERS, DEVICE_SYSTEMS } from '@mt/shared';
import { AccountSecurity, SessionRows, deviceLabel } from '@/components/account/account-security';
import { t } from '@/lib/i18n';

// Task 10.3: the customer's security page shows what the API sent, and offers only what the API allows.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

const view = (over: Partial<AccountSecurityView['twoFactor']> = {}): AccountSecurityView => ({
  twoFactor: { available: true, enabled: false, enabledAt: null, recoveryCodesLeft: 0, resetScheduledFor: null, ...over },
  stepUp: { needs: over.enabled ? 'second_factor' : 'email_code', emailValidUntil: null, secondFactorValidUntil: null },
});
const sessions: SessionList = {
  items: [
    { id: '0191b2c3-0000-7000-8000-000000000001', current: true, createdAt: '2026-11-20T01:00:00.000Z', lastSeenAt: '2026-11-29T01:00:00.000Z', browser: 'safari', os: 'ios' },
    { id: '0191b2c3-0000-7000-8000-000000000002', current: false, createdAt: '2026-11-10T01:00:00.000Z', lastSeenAt: '2026-11-11T01:00:00.000Z', browser: 'chrome', os: 'windows' },
  ],
  total: 2,
};

describe('account security page', () => {
  it('offers to turn two-step verification on when it is available and off', () => {
    const html = renderToStaticMarkup(<AccountSecurity initial={{ view: view(), sessions }} />);
    expect(text(html)).toContain('Turn on two-step verification');
    expect(text(html)).not.toContain('Turn off');
  });

  it('says it is not available when the API says so', () => {
    const html = text(renderToStaticMarkup(<AccountSecurity initial={{ view: view({ available: false }), sessions }} />));
    expect(html).toContain("Two-step verification isn't available yet.");
    expect(html).not.toContain('Turn on two-step verification');
  });

  it('when on: the codes left, a warning when few, turning it off, and a scheduled reset', () => {
    const html = text(renderToStaticMarkup(<AccountSecurity initial={{ view: view({ enabled: true, enabledAt: '2026-11-01T00:00:00.000Z', recoveryCodesLeft: 2, resetScheduledFor: '2026-12-06T00:00:00.000Z' }), sessions }} />));
    expect(html).toContain('Recovery codes left: 2');
    expect(html).toContain('only a few recovery codes left');
    expect(html).toContain('Turn off two-step verification');
    expect(html).toContain('We were asked to remove two-step verification');
  });

  it('lists the sessions as browser and system names; only other sessions get a sign-out button', () => {
    const html = renderToStaticMarkup(<SessionRows list={sessions} onRevoke={() => undefined} />);
    expect(text(html)).toContain('Safari on iPhone or iPad · This device');
    expect(text(html)).toContain('Chrome on Windows');
    expect((html.match(/<button/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-label="Sign out: Chrome on Windows"');
    const page = text(renderToStaticMarkup(<AccountSecurity initial={{ view: view(), sessions }} />));
    expect(page).toContain('Sign out of all other devices');
    const alone = text(renderToStaticMarkup(<AccountSecurity initial={{ view: view(), sessions: { items: [sessions.items[0]!], total: 1 } }} />));
    expect(alone).toContain("You're not signed in anywhere else.");
  });

  it('has a label for every browser and system code the API can send', () => {
    for (const browser of DEVICE_BROWSERS) for (const os of DEVICE_SYSTEMS) expect(deviceLabel({ browser, os })).not.toMatch(/\{|undefined/);
  });

  it('offers "Confirm it\'s you" on its own, for actions such as the data download', () => {
    const html = renderToStaticMarkup(<AccountSecurity initial={{ view: view({ enabled: true, enabledAt: '2026-11-01T00:00:00.000Z', recoveryCodesLeft: 10 }), sessions }} />);
    expect(html).toMatch(/<button[^>]*>Confirm it&#x27;s you<\/button>/);
  });

  it('asks the signed-out person to sign in', () => {
    expect(renderToStaticMarkup(<AccountSecurity initial={null} />)).toContain('href="/account/sign-in"');
  });

  it('has a heading for each section, so the page reads in order', () => {
    const html = renderToStaticMarkup(<AccountSecurity initial={{ view: view(), sessions }} />);
    expect(html).toContain(`<h2 id="security-two-factor">${t('account.security.twoFactor.heading')}</h2>`);
    expect(html).toContain('aria-labelledby="security-sessions"');
  });
});
