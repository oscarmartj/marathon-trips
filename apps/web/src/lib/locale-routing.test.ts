import { describe, expect, it } from 'vitest';
import { routeLocale } from './locale-routing';
import type { Locale } from './locales';

// Task 12.1 (criterion d): the proxy never lets the prefix of a language that is switched off through to HTML generated
// while it was on, and ignores a remembered choice of it.
const off: Locale[] = ['en-AU'];
const on: Locale[] = ['en-AU', 'es-ES'];

describe('routeLocale with es-ES switched on and off', () => {
  it.each([
    ['/es-ES', undefined, off, { kind: 'notFound' }],
    ['/es-ES/', undefined, off, { kind: 'notFound' }],
    ['/es-ES/races', undefined, off, { kind: 'notFound' }],
    ['/es-ES/legal/terms', 'es-ES', off, { kind: 'notFound' }],
    ['/es-ES/races/sample-marathon', 'en-AU', off, { kind: 'notFound' }],
    ['/es-ES', undefined, on, { kind: 'rewrite', to: '/es-ES', remember: 'es-ES' }],
    ['/es-ES/races', undefined, on, { kind: 'rewrite', to: '/es-ES/races', remember: 'es-ES' }],
    ['/es-ES/legal/terms', undefined, on, { kind: 'rewrite', to: '/es-ES/legal/terms', remember: 'es-ES' }],
    // The remembered Spanish is ignored while it is off: English, and nothing new remembered.
    ['/races', 'es-ES', off, { kind: 'rewrite', to: '/en-AU/races' }],
    ['/', 'es-ES', off, { kind: 'rewrite', to: '/en-AU' }],
    ['/races', 'es-ES', on, { kind: 'rewrite', to: '/es-ES/races' }],
    // Unchanged by the switch.
    ['/en-AU/races', 'es-ES', off, { kind: 'redirect', to: '/races', remember: 'en-AU' }],
    ['/en-AU/races', 'es-ES', on, { kind: 'redirect', to: '/races', remember: 'en-AU' }],
    ['/fr-FR/races', undefined, off, { kind: 'rewrite', to: '/en-AU/fr-FR/races' }],
    ['/opengraph-image', 'es-ES', off, { kind: 'pass' }],
  ] as const)('%s (cookie %s, enabled %j)', (path, cookie, enabled, expected) => {
    expect(routeLocale(path, cookie, enabled)).toEqual(expected);
  });
});
