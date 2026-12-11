import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import enAU from '../../messages/en-AU.json';
import esES from '../../messages/es-ES.json';
import { DEFAULT_LOCALE, REGISTERED_LOCALES } from './locales';
import { messageCatalogue } from './i18n';

// Task 10.5: es-ES is not a partial translation. Whatever the public site and the customer area say in en-AU, they say in
// es-ES, in step. This file is what fails when one language gets ahead of the other.
// Decision by Oscar, 2026-11-29: the staff panel stays in English only. Its copy is outside every check here (see STAFF_ONLY).

type Json = { [key: string]: string | Json };
const leaves = (node: Json, prefix = ''): Array<[string, string]> =>
  Object.entries(node).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`)));
const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

/**
 * STAFF_ONLY: English-only by decision of Oscar. The `admin` namespace lives in messages/en-AU.admin.json (not compared at all);
 * the staff sign-in, set-up and step-up messages share en-AU.json with the public copy, so they are excluded by prefix here.
 * `auth.staff.rateLimited` is NOT excluded: the customer sign-in form uses it. Nothing here is translated, and `t()` shows the
 * English for these keys if es-ES is ever asked for them.
 */
const STAFF_ONLY = [/^admin\./, /^auth\.enrol\./, /^auth\.stepUp\./, /^auth\.staff\.(?!rateLimited$)/];
const forCustomers = ([key]: [string, string]) => !STAFF_ONLY.some((re) => re.test(key));
const english = new Map(leaves(enAU as Json).filter(forCustomers));
const spanish = new Map(leaves(esES as Json));

/**
 * Messages that are the same in both languages on purpose: product and payment-scheme names, names of browsers and systems,
 * and words that are spelt the same in Spanish. Anything else that is identical to the English is an untranslated message.
 */
const SAME_AS_ENGLISH = new Set([
  'common.legal',
  // Task 18.1: "API" is the same word in Spanish.
  'footer.apiDocs',
  // Task 15.2c: product names of the two video providers.
  'races.media.providers.youtube',
  'races.media.providers.vimeo',
  'races.distanceKinds.ten_k',
  'races.distanceKinds.five_k',
  'races.distanceKinds.ultra',
  'races.raceTypes.ultra',
  'checkout.methods.apple_pay',
  'checkout.methods.google_pay',
  'checkout.methods.payto',
  'checkout.methods.bpay',
  'checkout.transfer.payIdType.abn',
  'checkout.transfer.bsb',
  'builder.extrasHeading',
  'builder.total',
  'builder.subtotals.extras',
  'builder.subtotals.subtotal',
  'builder.line.extraQuantity',
  'waitlist.offer.total',
  'quote.lines.extras',
  'account.detail.subtotal.extras',
  'account.receipts.link',
  'account.security.browsers.edge',
  'account.security.browsers.chrome',
  'account.security.browsers.firefox',
  'account.security.browsers.safari',
  'account.security.browsers.samsung',
  'account.security.browsers.opera',
  'account.security.systems.windows',
  'account.security.systems.macos',
  'account.security.systems.android',
  'account.security.systems.chromeos',
  'account.security.systems.linux',
  'amendments.kinds.extras',
  'amendments.extrasLegend',
]);

const others = REGISTERED_LOCALES.filter((l) => l !== DEFAULT_LOCALE);

describe('es-ES has exactly the messages en-AU has', () => {
  it('registers es-ES, and the catalogue the site reads is the file checked here', () => {
    expect(others).toContain('es-ES');
    expect(new Map(leaves(messageCatalogue('es-ES') as Json)).size).toBeGreaterThanOrEqual(spanish.size);
  });

  it('has no key in en-AU that es-ES lacks', () => {
    expect([...english.keys()].filter((k) => !spanish.has(k))).toEqual([]);
  });

  it('has no staff-only key in es-ES (the panel is English only)', () => {
    expect([...spanish.keys()].filter((k) => STAFF_ONLY.some((re) => re.test(k)))).toEqual([]);
  });

  it('has no key in es-ES that en-AU lacks', () => {
    expect([...spanish.keys()].filter((k) => !english.has(k))).toEqual([]);
  });

  it('uses the same {placeholders} in both languages, for every key', () => {
    const bad = [...english].filter(([k, v]) => spanish.has(k) && placeholders(v).join() !== placeholders(spanish.get(k)!).join()).map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it('has no empty translation unless the English is empty too', () => {
    const bad = [...spanish].filter(([k, v]) => v.trim() === '' && (english.get(k) ?? '').trim() !== '').map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it('has no message left as the English text, apart from the listed exceptions', () => {
    const letters = (s: string) => s.replace(/\{\w+\}/g, '').replace(/[^A-Za-z]/g, '');
    const same = [...english].filter(([k, v]) => spanish.get(k) === v && letters(v).length > 0 && !SAME_AS_ENGLISH.has(k)).map(([k]) => k);
    expect(same).toEqual([]);
  });

  it('keeps every exception real: a listed key exists and is still identical', () => {
    const stale = [...SAME_AS_ENGLISH].filter((k) => !english.has(k) || spanish.get(k) !== english.get(k));
    expect(stale).toEqual([]);
  });
});

describe('what the translation must not do', () => {
  it('never types the brand name into a message: it comes from the brand configuration', () => {
    expect([...spanish].filter(([, v]) => /tabiso|marathon trips/i.test(v)).map(([k]) => k)).toEqual([]);
  });

  it('does not use the English spelling "cancelled" in Spanish ("cancelada" and "cancelación" are the words)', () => {
    expect([...spanish].filter(([, v]) => /\bcancell?(ed|ing)\b/i.test(v)).map(([k]) => k)).toEqual([]);
    expect([...spanish].filter(([, v]) => /\bcancelad[oa]s?\b|\bcancelaci[oó]n\b/i.test(v)).length).toBeGreaterThan(0);
  });

  it('makes no claim of accreditation or guaranteed entry that the English does not make (web rule: only when the API flags it)', () => {
    const claim = /oficial|acreditad|garantiz|garantía/i;
    const englishClaim = /official|accredit|guarantee/i;
    const bad = [...spanish].filter(([k, v]) => claim.test(v) && !englishClaim.test(english.get(k) ?? '')).map(([k]) => k);
    expect(bad).toEqual([]);
    // And the other way round, so a claim is never dropped silently where the API does flag it.
    const dropped = [...english].filter(([k, v]) => englishClaim.test(v) && !claim.test(spanish.get(k) ?? '')).map(([k]) => k);
    expect(dropped).toEqual([]);
  });

  it('keeps the unit text of the English where the figure is a fact (no invented numbers or amounts)', () => {
    const digits = (s: string) => (s.match(/\d+/g) ?? []).join(',');
    const bad = [...english].filter(([k, v]) => spanish.has(k) && digits(v) !== digits(spanish.get(k)!)).map(([k]) => k);
    expect(bad).toEqual([]);
  });
});

// ---- No fixed text in the source ----

const SRC = join(__dirname, '..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'test' ? [] : sources(p);
    return /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}
// The staff panel is English only by decision of Oscar (2026-11-29).
const isStaffPanel = (f: string): boolean => /(^|\/)(components\/admin|app\/admin|lib\/[\w-]*-panel|lib\/i18n-admin)/.test(relative(SRC, f));

/**
 * Strings in the code that are meant for people but are not in the translation layer, found in the syntax tree:
 * text and label attributes in JSX, sentence-like string literals, and the words between the parts of a template string.
 */
function fixedText(file: string, text: string = readFileSync(file, 'utf8')): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const words = (s: string) => /[A-Za-z]{2,}/.test(s);
  const labelled = new Set(['alt', 'title', 'aria-label', 'aria-description', 'aria-placeholder', 'placeholder', 'label']);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isJsxText(n) && words(n.getText().trim())) found.push(`text "${n.getText().trim()}"`);
    if (ts.isJsxAttribute(n) && n.initializer && labelled.has(n.name.getText())) {
      const v = ts.isJsxExpression(n.initializer) ? n.initializer.expression : n.initializer;
      if (v && (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) && words(v.text)) found.push(`${n.name.getText()}="${v.text}"`);
    }
    if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent)) && (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression)) && words(n.expression.text)) found.push(`{"${n.expression.text}"}`);
    // A sentence in a string: starts with a capital and has two words (CSS classes and message keys are lower case).
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && /^[A-Z][A-Za-z']+ [A-Za-z]{2,}/.test(n.text) && !(ts.isExpressionStatement(n.parent) && n.text === 'use client')) found.push(`string "${n.text}"`);
    // A word between the parts of a template string (" to ", " km"), as opposed to a path or a query.
    if ((ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && words(n.text) && !/[/.?&=_:]/.test(n.text) && /(^ | $)/.test(n.text)) found.push(`template "${n.text}"`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** Not shown to people: the answers the API proxy gives to programs, and the errors thrown for developers. */
const NOT_FOR_PEOPLE = new Set([
  'app/api/[...path]/route.ts',
  'lib/account.ts',
  'lib/catalogue.ts',
  'lib/checkout.ts',
  'lib/csp.ts',
  'lib/i18n.ts',
  'lib/redirects.ts',
  // Task 15.2a: the API proxy's streamed upload route; its answers are codes the panel translates, like route.ts.
  'lib/upload-proxy.ts',
]);

describe('no fixed text in the code', () => {
  it('has no user-facing text, label or sentence outside the translation layer (the staff panel and developer messages aside)', () => {
    const offenders = sources(SRC)
      .filter((f) => !isStaffPanel(f))
      .flatMap((f) => {
        const rel = relative(SRC, f);
        return fixedText(f)
          .filter((s) => !(NOT_FOR_PEOPLE.has(rel) && (s.startsWith('string ') || s.startsWith('template '))))
          .map((s) => `${rel}: ${s}`);
      });
    expect(offenders).toEqual([]);
  });

  it('finds fixed text when there is some (the check itself works)', () => {
    const probe = 'export const a = <p aria-label="Close">Hello there</p>; export const b = `${1} to ${2}`; export const c = "Something went wrong"; export const d = <p>{"Hi there"}</p>;';
    expect(fixedText('probe.tsx', probe)).toEqual(['aria-label="Close"', 'text "Hello there"', 'template " to "', 'string "Something went wrong"', '{"Hi there"}', 'string "Hi there"']);
    expect(fixedText('probe.tsx', 'export const ok = <p className="card stack">{t("home.title")}</p>; const u = `/races/${1}/build?x=${2}`;')).toEqual([]);
  });
});

describe('every page sets its language', () => {
  // Layouts and pages render separately, so a page that does not call `localeFromParams` renders in English on /es-ES while
  // its client components hydrate in Spanish. This fails for any page under src/app/[locale] that forgets.
  it('has localeFromParams (or setRequestLocale) in every page.tsx under [locale]', () => {
    const dir = join(SRC, 'app', '[locale]');
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n === 'page.tsx' ? [join(d, n)] : []));
    const missing = walk(dir).filter((f) => !/localeFromParams|setRequestLocale/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f));
    expect(missing).toEqual([]);
  });
});
