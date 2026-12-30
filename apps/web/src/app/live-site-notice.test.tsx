import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LiveSiteNoticeView } from '@/components/admin/live-site-notice';
import { canReadSwitches, liveSiteSwitches } from '@/lib/live-site';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const off = [{ key: 'auth.customer_sign_in', reason: 'Without it, customers cannot sign in.' }];

describe('the switches notice in the panel (task 23.7)', () => {
  it('names each switch that is off, with its reason and a link to the switches page', () => {
    const html = renderToStaticMarkup(<LiveSiteNoticeView off={[...off, { key: 'other.switch', reason: 'Without it, nothing works.' }]} />);
    expect(text(html)).toContain('auth.customer_sign_in');
    expect(text(html)).toContain('Without it, customers cannot sign in.');
    expect(text(html)).toContain('other.switch');
    expect(html).toContain('<a class="link-block" href="/admin/flags">Open the switches</a>');
  });

  it('is a region named by its heading', () => {
    const html = renderToStaticMarkup(<LiveSiteNoticeView off={off} />);
    expect(html).toMatch(/<section[^>]* aria-labelledby="live-site-title"/);
    expect(html).toContain('<h2 id="live-site-title">Switches a live site needs</h2>');
  });

  it('is not there when every needed switch is on', () => {
    expect(renderToStaticMarkup(<LiveSiteNoticeView off={[]} />)).toBe('<div role="status"></div>');
  });

  it('arrives inside a polite status region that is there beforehand, not an alert', () => {
    for (const list of [off, null]) {
      const html = renderToStaticMarkup(<LiveSiteNoticeView off={list} />);
      expect(html).toMatch(/^<div role="status"><section /);
      expect(html).not.toMatch(/role="alert"|aria-live="assertive"/);
    }
  });

  it('says so when it could not check, rather than staying silent', () => {
    expect(text(renderToStaticMarkup(<LiveSiteNoticeView off={null} />))).toContain('We could not check');
  });

  it('shows the list the API sent, nothing after a refusal, and a failed check after anything else', () => {
    expect(liveSiteSwitches({ status: 200, body: off as never })).toEqual(off);
    expect(liveSiteSwitches({ status: 403, body: { code: 'forbidden' } })).toEqual([]);
    expect(liveSiteSwitches({ status: 500, body: {} })).toBeNull();
    expect(liveSiteSwitches({ status: 200, body: {} })).toBeNull();
  });

  it('is asked for only by someone who may read the switches', () => {
    expect(canReadSwitches({ isOwner: true, permissions: [] })).toBe(true);
    expect(canReadSwitches({ isOwner: false, permissions: ['platform.flag.read'] })).toBe(true);
    expect(canReadSwitches({ isOwner: false, permissions: ['platform.flag.manage', 'platform.system.read'] })).toBe(false);
    expect(canReadSwitches(null)).toBe(false);
  });
});
