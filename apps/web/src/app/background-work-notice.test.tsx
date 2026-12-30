import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BackgroundWorkNotice } from '@/components/admin/background-work-notice';

describe('the notice that background work is paused (task 24.4)', () => {
  it('is a named section that says what does not happen', () => {
    const html = renderToStaticMarkup(<BackgroundWorkNotice />);
    expect(html).toMatch(/<section[^>]* aria-labelledby="background-work-title"/);
    expect(html).toContain('<h2 id="background-work-title">Background work is paused</h2>');
    expect(html).toContain('no email is sent, nothing expires and no reminder goes out');
  });
});
