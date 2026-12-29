import { describe, expect, it } from 'vitest';
import { TOKEN_PAGES, externalLocation, isReservedRedirectSource, parseRedirectTarget, raceSlugOfSource } from './redirects';

// Task 21.5: the rule on its own. The routes it must cover are read from the web app in apps/web/src/lib/redirect-sources.test.ts,
// and both sides are tested through their own doors (the admin routes, the proxy).
describe('isReservedRedirectSource', () => {
  it.each([
    ...TOKEN_PAGES, '/', '', '//', '/en-AU', '/es-ES/', '/PAY', '/pay/', '/%70ay', '/%2570ay', '/%252570ay', '/pay%2Freturn', '/pay%3Fx', '/pay%23x', '/pay%20', '//pay', '/\\pay', '/%5Cpay', '/es-ES//pay',
    '/ES-es/pay', '/%65s-ES/pay', '/en-AU/es-ES/pay', '/./pay', '/x/../pay', '/x/%2E%2E/pay', '/100%', '/%c0%ae', '/a%00b', '/%2525252525252570ay', '/races', '/es-ES/races/', '/races/x/build', '/races/x/request', '/races/x/y/z', '/races/x%2Fbuild', '/races/x.png', '/races/%2e%2e/pay', '/file.pdf', '/a/b.html/', '/icon', '/opengraph-image-1abc', '/_anything', '/.well-known/x',
  ])('reserves %j', (path) => expect(isReservedRedirectSource(path)).toBe(true));

  it.each(['/old', '/old/', '/old/pay', '/payday', '/account-types', '/pages/old', '/pages/pay', '/races/old-race', '/races/old-race/', '/es-ES/races/old-race', '/races/pay', '/es-ES/old', '/old%20page', '/a%C3%B1o', '/the-race/2019', '/iconic', '/v1.old-page', '/en'])('leaves %j free', (path) =>
    expect(isReservedRedirectSource(path)).toBe(false));
});

describe('raceSlugOfSource', () => {
  it.each([['/races/a-b', 'a-b'], ['/es-ES/Races/A-B/', 'a-b'], ['/%72aces/%61-b', 'a-b'], ['/races', null], ['/races/a/build', null], ['/pages/a', null], ['/races/%', null]])('%s -> %s', (path, slug) => expect(raceSlugOfSource(path)).toBe(slug));
});

describe('parseRedirectTarget', () => {
  it.each(['/', '/faq', '/faq/', '/faq#pay', '/races?country=AU', '/x?next=//y', '/a%20b', '/a.b/c'])('%j is on the site', (to) => expect(parseRedirectTarget(to)).toEqual({ external: false }));
  it.each(['https://a.example', 'https://a.example/', 'https://a.example:8443/x?y=1#z', 'https://a.example/x@y', 'https://a.example?x', 'https://a.example#x'])('%j leaves it', (to) => expect(parseRedirectTarget(to)).toEqual({ external: true }));
  it.each([
    '', 'faq', '//a.example', '///a.example', '/\\a.example', '\\/a.example', '/%2Fa.example', '/%252Fa.example', '/%5Ca.example', '/x//y', '/.', '/..//a.example', '/%2e/x', '/100%', '/a b', '/a\tb', '/a%0Ab', '/a\u0085b',
    'http://a.example', 'HTTPS://a.example', 'https:a.example', 'https:/a.example', 'https:///a.example', 'https://', 'https://?x', 'https://u:p@a.example', 'https://u@a.example', 'https://@a.example', 'https://:@a.example', 'https://a.example\\@b.example',
    'https://a.example:99999', 'https://a b.example', 'https://a.example/\u0000', 'javascript:alert(1)', 'java\nscript:alert(1)', ' https://a.example', 'data:text/html,x', 'blob:https://a.example/x', 'file:///x',
  ])('%j is not allowed', (to) => expect(parseRedirectTarget(to)).toBeNull());
});

describe('externalLocation', () => {
  it.each([['https://a.example', 'https://a.example/#top'], ['https://a.example/x?y=1', 'https://a.example/x?y=1#top'], ['https://a.example/x#', 'https://a.example/x#top'], ['https://a.example/x#z', 'https://a.example/x#z']])('%s is sent as %s', (to, sent) => expect(externalLocation(to)).toBe(sent));
});
