import { describe, expect, it } from 'vitest';
import { brand } from './brand.config';
import { contrastRatio } from './contrast';
import { RACE_ACCENTS, RACE_ACCENT_KEYS, raceAccentHex } from './race-accents';

describe('race accent colours (task 17.2)', () => {
  it.each(RACE_ACCENTS.map((a) => [a.key, a.hex] as const))('%s (%s) meets 4.5:1 on the night colour', (_key, hex) => {
    expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(hex, brand.colours.night)).toBeGreaterThanOrEqual(4.5);
  });

  // Task 17.6: the accent is also the fill of the main button, whose label is the brand's dark text on accent.
  it.each(RACE_ACCENTS.map((a) => [a.key, a.hex] as const))('%s (%s) keeps the button label (text on accent) at 4.5:1', (_key, hex) => {
    expect(contrastRatio(brand.colours.onAccent, hex)).toBeGreaterThanOrEqual(4.5);
  });

  it('has unique keys and names, and lime is the brand accent', () => {
    expect(new Set(RACE_ACCENT_KEYS).size).toBe(RACE_ACCENTS.length);
    expect(new Set(RACE_ACCENTS.map((a) => a.name)).size).toBe(RACE_ACCENTS.length);
    expect(raceAccentHex('lime')).toBe(brand.colours.accent);
  });

  it('answers null for no key or a key outside the list', () => {
    expect(raceAccentHex(null)).toBeNull();
    expect(raceAccentHex(undefined)).toBeNull();
    expect(raceAccentHex('hotpink')).toBeNull();
  });
});
