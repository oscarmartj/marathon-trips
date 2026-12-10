import { describe, expect, it } from 'vitest';
import { brand, brandCssVariables, business, isValidAbn, isValidContactEmail, isValidPhone } from './brand.config';
import { contrastRatio } from './contrast';

describe('brand colours', () => {
  it('computes known contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });

  it.each(brand.contrastPairs)('%s on %s meets 4.5:1 (WCAG 2.2 AA text)', (fg, bg) => {
    expect(contrastRatio(brand.colours[fg], brand.colours[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(brand.nonTextPairs)('%s against %s meets 3:1 (WCAG 2.2 AA non-text)', (fg, bg) => {
    expect(contrastRatio(brand.colours[fg], brand.colours[bg])).toBeGreaterThanOrEqual(3);
  });

  it('every colour is a six-digit hex value', () => {
    for (const v of Object.values(brand.colours)) expect(v).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('emits one custom property per colour plus the fonts', () => {
    const css = brandCssVariables();
    for (const k of Object.keys(brand.colours)) {
      expect(css).toContain(`--color-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:`);
    }
    expect(css).toContain('--font-display:');
  });
});

describe('brand typography (17.1)', () => {
  it('names the self-hosted headline and text families first, with system fallbacks', () => {
    expect(brand.fonts.display.startsWith('"Archivo Black"')).toBe(true);
    expect(brand.fonts.body.startsWith('"Inter Variable"')).toBe(true);
    expect(brand.fonts.display).toMatch(/sans-serif$/);
    expect(brand.fonts.body).toMatch(/sans-serif$/);
  });

  it('never points at an outside host', () => {
    expect(JSON.stringify(brand.fonts)).not.toMatch(/https?:|\/\//);
    expect(brandCssVariables()).not.toMatch(/https?:|@import/);
  });

  it('checks every text pair the redesigned blocks use: lime band, red band, tint, muted text on night, small labels', () => {
    const has = (a: string, b: string) => brand.contrastPairs.some(([x, y]) => x === a && y === b);
    for (const [a, b] of [['onAccent', 'accent'], ['onPrimary', 'primary'], ['onNight', 'primary'], ['inkSoft', 'surfaceTint'], ['primary', 'surfaceTint'], ['onNightMuted', 'night'], ['accent', 'night'], ['primary', 'surface']] as const) {
      expect(has(a, b), `${a} on ${b}`).toBe(true);
    }
  });
});

describe('business details', () => {
  it('have a valid ABN, trading name equal to the brand name, and the confirmed contact details', () => {
    expect(isValidAbn(business.abn)).toBe(true);
    expect(business.tradingName).toBe(brand.name);
    expect(business.contactEmail).toBe('hello@tabisorun.com');
    expect(business.contactPhone).toBe('+61 451 186 841');
  });

  it('validate phone numbers and email addresses', () => {
    for (const ok of ['+61 451 186 841', '+61 7 3000 0000', '+34 612 345 678']) expect(isValidPhone(ok), ok).toBe(true);
    for (const bad of ['0451 186 841', '+61451186841', '+61 451 186 84a', '', '+61']) expect(isValidPhone(bad), bad).toBe(false);
    for (const ok of ['hello@tabisorun.com']) expect(isValidContactEmail(ok), ok).toBe(true);
    for (const bad of ['hello@tabisorun', 'hello tabisorun.com', '@tabisorun.com', 'a@b@c.com', '']) expect(isValidContactEmail(bad), bad).toBe(false);
  });
});
