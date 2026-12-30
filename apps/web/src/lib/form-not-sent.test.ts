import { describe, expect, it } from 'vitest';
import { POST as PAYMENT_POST } from '@/app/form-not-sent/[locale]/payment/route';
import { POST } from '@/app/form-not-sent/[locale]/route';
import { formNotSentResponse } from './form-not-sent';
import { isFormPost } from './form-not-sent-path';
import { t } from './i18n';

// Task 23.10: the answer to a form the browser submitted by itself.
describe('the answer to a form sent before the scripts loaded', () => {
  const page = async (locale?: string) => {
    const res = formNotSentResponse(locale);
    return { res, html: await res.text() };
  };

  it('says what happened and what to do, is not stored, and says the address takes no submission', async () => {
    const { res, html } = await page('en-AU');
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(html).toContain('<html lang="en-AU">');
    expect(html).toContain('<h1>This page wasn&#39;t ready yet</h1>');
    expect(html).toContain('<a href="">Open the page again</a>');
    expect(html).not.toMatch(/<script|<form|\son\w+=/i);
  });

  it('is in the language of the page, and in the default one for anything else', async () => {
    expect((await page('es-ES')).html).toContain(`<h1>${t('formNotSent.title', {}, 'es-ES')}</h1>`);
    for (const other of [undefined, 'fr-FR', '"><script>']) expect((await page(other)).html).toBe((await page('en-AU')).html);
  });

  it('never reads the form nor repeats any of the request', async () => {
    const req = new Request('http://localhost:3000/form-not-sent/en-AU?typed=marker-one', { method: 'POST', body: new URLSearchParams({ typed: 'marker-two' }) });
    for (const handler of [POST, PAYMENT_POST]) {
      const res = await handler(req, { params: Promise.resolve({ locale: 'en-AU' }) });
      expect(req.bodyUsed).toBe(false);
      expect(await res.text()).not.toContain('marker');
      expect([...res.headers].join()).not.toContain('marker');
    }
  });

  it.each([['en-AU', '/account'], ['es-ES', '/es-ES/account']] as const)('where a gateway sends the customer back (%s), it never says nothing was paid', async (lang, account) => {
    const res = await PAYMENT_POST(new Request('http://localhost:3000/', { method: 'POST' }), { params: Promise.resolve({ locale: lang }) });
    expect(res.status).toBe(405);
    const text = (await res.text()).replace(/&#39;/g, "'");
    for (const key of ['title', 'payment.what', 'payment.next', 'link']) expect(text).toContain(t(`formNotSent.${key}`, {}, lang));
    expect(text).toContain(`<a href="${account}">${t('formNotSent.payment.account', {}, lang)}</a>`);
    for (const key of ['what', 'next']) expect(text).not.toContain(t(`formNotSent.${key}`, {}, lang));
  });
});

describe('which requests are a form the browser submitted', () => {
  const request = (method: string, type?: string) => ({ method, headers: new Headers(type ? { 'content-type': type } : {}) });

  it.each(['application/x-www-form-urlencoded', 'Application/X-WWW-Form-Urlencoded; charset=UTF-8', 'multipart/form-data; boundary=x'])('POST %s', (type) => expect(isFormPost(request('POST', type))).toBe(true));
  it.each([
    ['GET', 'application/x-www-form-urlencoded'], ['HEAD', undefined], ['PUT', 'multipart/form-data; boundary=x'],
    ['POST', undefined], ['POST', 'application/json'], ['POST', 'text/plain;charset=UTF-8'],
  ])('not %s %s', (method, type) => expect(isFormPost(request(method, type))).toBe(false));
});
