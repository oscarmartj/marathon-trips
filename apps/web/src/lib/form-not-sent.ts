import { brand, brandCssVariables } from '@mt/shared/brand';
import { t } from './i18n';
import { DEFAULT_LOCALE, isRegistered, localePath } from './locales';

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
body{margin:0;background:var(--color-surface);color:var(--color-ink);font:1.0625rem/1.6 var(--font-body)}
main{max-width:40rem;margin:0 auto;padding:3rem 1.25rem}
h1{font-size:1.75rem;line-height:1.2}
.brand{color:var(--color-ink-muted);font-weight:700}
a{display:inline-block;margin:.5rem .5rem 0 0;padding:.75rem 1.25rem;background:var(--color-primary);color:var(--color-on-primary);font-weight:700}
a:hover{background:var(--color-primary-strong)}
a:focus-visible{outline:3px solid var(--color-focus);outline-offset:3px}
`;

/**
 * Task 23.10: the answer to a form the browser submitted by itself, before the page's scripts had loaded or without them
 * (docs/plans/23.10-forms-before-scripts.md). Nothing was processed, and nothing of the request is repeated: the link has
 * an empty `href`, which is the address already in the browser. 405 is what happened (no page takes a submission), and it
 * keeps the browser from treating it as one that worked. A plain document, because it has to read without scripts.
 * `payment` is the answer on the addresses a gateway sends the customer back to, where we cannot say that nothing was paid.
 */
export function formNotSentResponse(locale: string | undefined, about: 'form' | 'payment' = 'form'): Response {
  const lang = isRegistered(locale) ? locale : DEFAULT_LOCALE;
  const text = (key: string) => escapeHtml(t(`formNotSent.${key}`, {}, lang));
  const body = about === 'payment' ? ['payment.what', 'payment.next'] : ['what', 'next', 'fromEmail', 'stillHappening'];
  const account = about === 'payment' ? `\n<a href="${localePath('/account', lang)}">${text('payment.account')}</a>` : '';
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text('title')} | ${escapeHtml(brand.name)}</title>
<style>${brandCssVariables()}${STYLE}</style>
</head>
<body>
<main>
<p class="brand">${escapeHtml(brand.name)}</p>
<h1>${text('title')}</h1>
${body.map((key) => `<p>${text(key)}</p>`).join('\n')}
<p><a href="">${text('link')}</a>${account}</p>
</main>
</body>
</html>
`;
  return new Response(html, { status: 405, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Allow: 'GET, HEAD' } });
}
