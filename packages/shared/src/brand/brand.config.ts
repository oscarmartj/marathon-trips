/**
 * The single brand configuration file: name, colours, typography and logo.
 * Change the brand here and nowhere else. The web app turns this into CSS custom properties
 * (see `brandCssVariables`) and reads the name and logo from it. Colour pairs listed in
 * `contrastPairs` are checked against WCAG 2.2 AA by `brand.test.ts`.
 */
export interface BrandColours {
  /** Page background and cards. */
  surface: string;
  /** Subtle section background. */
  surfaceMuted: string;
  /** Body text. */
  ink: string;
  /** Secondary text. */
  inkMuted: string;
  /** Hairlines and input borders (non-text, 3:1 on surface). */
  border: string;
  /** Main brand colour: buttons, links, key shapes. */
  primary: string;
  /** Text on `primary`. */
  onPrimary: string;
  /** Hover state of `primary`. */
  primaryStrong: string;
  /** High-energy highlight. */
  accent: string;
  /** Text on `accent`. */
  onAccent: string;
  /** Dark hero and admin sidebar background. */
  night: string;
  /** Text on `night`. */
  onNight: string;
  /** Visible keyboard focus ring. */
  focus: string;
  /** Error and warning text on `surface`. */
  danger: string;
  /** Notice banners such as "pending legal review". */
  notice: string;
  onNotice: string;
  /** Task 17.1: full-width section band that sets one block apart from the white page (home, race page). */
  surfaceTint: string;
  /** Task 17.1: body copy on `surface`, `surfaceTint` and `accent`: softer than `ink`, still AA. */
  inkSoft: string;
  /** Task 17.1: secondary text on `night` and `nightRaised`. */
  onNightMuted: string;
  /** Task 17.1: a slightly lifted dark, for placeholder art and tiles on `night`. */
  nightRaised: string;
  /** Task 17.1: decorative hairline between regions (not the only cue for anything, so no contrast rule). */
  hairline: string;
}

export interface BrandConfig {
  name: string;
  /** Used where space is tight, such as the admin sidebar. */
  shortName: string;
  colours: BrandColours;
  fonts: { display: string; body: string };
  logo: {
    /** SVG path data for the mark, drawn in a 0 0 32 32 box and filled with the primary colour. */
    markPath: string;
    markViewBox: string;
  };
  /** Pairs of [foreground, background] colour keys that must meet WCAG 2.2 AA for text (4.5:1). */
  contrastPairs: ReadonlyArray<readonly [keyof BrandColours, keyof BrandColours]>;
  /** Pairs that only need the 3:1 non-text ratio (borders, focus ring, icons). */
  nonTextPairs: ReadonlyArray<readonly [keyof BrandColours, keyof BrandColours]>;
}

export const brand: BrandConfig = {
  name: 'Tabiso Run',
  shortName: 'TR',
  colours: {
    surface: '#ffffff',
    surfaceMuted: '#f2f4f8',
    ink: '#0b1220',
    inkMuted: '#4a5568',
    border: '#7b8494',
    primary: '#c92a00',
    onPrimary: '#ffffff',
    primaryStrong: '#9c2000',
    accent: '#c8f031',
    onAccent: '#0b1220',
    night: '#0b1220',
    onNight: '#ffffff',
    focus: '#1a4fd6',
    danger: '#b00020',
    notice: '#fff1b8',
    onNotice: '#3d2f00',
    surfaceTint: '#eef1f4',
    inkSoft: '#3c4656',
    onNightMuted: '#c9d1dc',
    nightRaised: '#1b2a41',
    hairline: '#e3e7ec',
  },
  // Task 17.1: Archivo Black for headlines and Inter for text, both SIL OFL 1.1 and self-hosted (the @fontsource packages
  // are imported in apps/web/src/app/fonts.ts, so the files are served from our own origin and the CSP is unchanged).
  // The fallbacks are what shows until a file loads (font-display: swap) or if it ever fails.
  fonts: {
    display: '"Archivo Black", "Arial Black", "Helvetica Neue", Impact, system-ui, sans-serif',
    body: '"Inter Variable", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  logo: {
    // A forward-leaning chevron pair: motion and a finish line.
    markPath: 'M4 6h8l8 10-8 10H4l8-10L4 6Zm12 0h8l8 10-8 10h-8l8-10-8-10Z',
    markViewBox: '0 0 32 32',
  },
  contrastPairs: [
    ['ink', 'surface'],
    ['ink', 'surfaceMuted'],
    ['inkMuted', 'surface'],
    ['inkMuted', 'surfaceMuted'],
    ['onPrimary', 'primary'],
    ['onPrimary', 'primaryStrong'],
    ['primary', 'surface'],
    ['onAccent', 'accent'],
    ['onNight', 'night'],
    ['accent', 'night'],
    ['danger', 'surface'],
    ['onNotice', 'notice'],
    // Task 17.1: the text pairs the redesigned blocks use.
    ['inkSoft', 'surface'],
    ['inkSoft', 'surfaceTint'],
    ['inkSoft', 'accent'],
    ['ink', 'surfaceTint'],
    ['primary', 'surfaceTint'],
    ['onNightMuted', 'night'],
    ['onNightMuted', 'nightRaised'],
    ['onNight', 'nightRaised'],
    ['accent', 'nightRaised'],
    ['onNight', 'primary'],
  ],
  nonTextPairs: [
    ['border', 'surface'],
    ['focus', 'surface'],
    ['primary', 'night'],
    // Task 17.1: focus rings and shapes on the coloured bands (lime ring on night and on the red band, blue ring on lime
    // and on the tint) and the dark button on the red band.
    ['accent', 'night'],
    ['accent', 'primary'],
    ['focus', 'accent'],
    ['focus', 'surfaceTint'],
    ['night', 'primary'],
    ['night', 'accent'],
  ],
};

/**
 * Who the business is, for the legal pages (task 12.3): the single place for the legal name, ABN and address. The
 * trading name is the brand name, by reference, so the two cannot drift. A detail Oscar has not given is null, and the
 * legal drafts print a visible "[TO CONFIRM: ...]" marker for it instead of inventing one.
 */
export interface BusinessDetails {
  legalName: string;
  /** Legal structure, in words, such as "sole trader". */
  structure: string;
  /** Australian Business Number, as displayed (groups of digits). */
  abn: string;
  tradingName: string;
  address: { street: string; suburb: string; state: string; postcode: string; country: string };
  contactEmail: string | null;
  /** Contact phone number in international format, such as "+61 4XX XXX XXX". */
  contactPhone: string | null;
}

export const business: BusinessDetails = {
  legalName: 'Óscar Martínez Jiménez',
  structure: 'sole trader',
  abn: '12 614 022 636',
  tradingName: brand.name,
  address: { street: '403/7 Hope St', suburb: 'South Brisbane', state: 'QLD', postcode: '4101', country: 'Australia' },
  contactEmail: 'hello@tabisorun.com',
  contactPhone: '+61 451 186 841',
};

/** The postal address on one line. */
export const businessAddress = (b: BusinessDetails = business): string =>
  `${b.address.street}, ${b.address.suburb} ${b.address.state} ${b.address.postcode}, ${b.address.country}`;

/** True when a phone number is in the international format with spaces, such as "+61 451 186 841" (country code, then 8 to 10 digits in groups). */
export const isValidPhone = (phone: string): boolean => /^\+\d{1,3}( \d{1,4}){2,4}$/.test(phone);

/** True when an email address has a plain local part, one "@" and a dotted domain (no spaces). */
export const isValidContactEmail = (email: string): boolean => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email);

/** True when an ABN passes the Australian Business Register check digit rule (weights, modulus 89). */
export function isValidAbn(abn: string): boolean {
  const digits = abn.replace(/\s/g, '');
  if (!/^\d{11}$/.test(digits)) return false;
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const sum = [...digits].reduce((acc, c, i) => acc + (Number(c) - (i === 0 ? 1 : 0)) * weights[i]!, 0);
  return sum % 89 === 0;
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS custom properties for the brand, as a `:root { ... }` rule. */
export function brandCssVariables(b: BrandConfig = brand): string {
  const lines = [
    ...Object.entries(b.colours).map(([k, v]) => `--color-${kebab(k)}:${v};`),
    `--font-display:${b.fonts.display};`,
    `--font-body:${b.fonts.body};`,
  ];
  return `:root{${lines.join('')}}`;
}
