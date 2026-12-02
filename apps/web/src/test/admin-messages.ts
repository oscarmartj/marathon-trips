// Task 6.6: the panel's copy is registered by importing `i18n-admin`; tests read it through `t()` and the catalogue as
// before, so register it for every test file.
import '@/lib/i18n-admin';

// Task 12.1: the languages served are read from the API at run time (`site-locales.ts`). Tests never reach the API: every
// test file gets a loader that answers from the `ENABLED_LOCALES` pin (en-AU only when unset) and never calls `fetch`,
// so tests that stub `fetch` and count its calls are unaffected. The loader's own test imports the real module.
import { vi } from 'vitest';
vi.mock('@/lib/site-locales', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/site-locales')>();
  const fromPin = async () => actual.pinnedLocales() ?? ['en-AU' as const];
  return { ...actual, loadSiteLocales: vi.fn(fromPin), siteLocales: vi.fn(fromPin) };
});
