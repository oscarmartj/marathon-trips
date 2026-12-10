import { brand } from './brand.config';

/**
 * Task 17.2: the closed list of accent colours a race can have (it tints the eyebrow, the challenge figures and the main
 * button on the race page, task 17.6, over the night colour). A race stores the key, never the colour, so the colours stay
 * here with the rest of the brand. `race-accents.test.ts` checks every entry against the night colour for WCAG 2.2 AA
 * (4.5:1 text), so adding an entry that fails is caught. Kept in its own file so brand.config.ts is not touched.
 */
export const RACE_ACCENTS = [
  { key: 'lime', name: 'Lime', hex: brand.colours.accent },
  { key: 'sky', name: 'Sky', hex: '#7fd6ff' },
  { key: 'amber', name: 'Amber', hex: '#ffb347' },
  { key: 'coral', name: 'Coral', hex: '#ff8a7a' },
] as const;

export type RaceAccentKey = (typeof RACE_ACCENTS)[number]['key'];
export const RACE_ACCENT_KEYS = RACE_ACCENTS.map((a) => a.key) as [RaceAccentKey, ...RaceAccentKey[]];

/** The colour of an accent key, or null for none or a key that is not in the list. */
export function raceAccentHex(key: string | null | undefined): string | null {
  return RACE_ACCENTS.find((a) => a.key === key)?.hex ?? null;
}
