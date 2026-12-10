// Task 17.1: self-hosted fonts (SIL Open Font License 1.1). The @fontsource packages ship the font files; Next.js copies them
// into the build and serves them from our own origin (/_next/static/media), so there is no request to an outside host and the
// Content-Security-Policy (`font-src 'self'`) is unchanged. Archivo Black is the headline face (Latin and Latin Extended: Spanish
// and customer names); Inter Variable is the text face, in the subsets a page actually uses (the browser fetches a file only for
// the characters on the page). The family names are the ones `brand.config.ts` lists first.
import '@fontsource/archivo-black/latin-400.css';
import '@fontsource/archivo-black/latin-ext-400.css';
import '@fontsource-variable/inter/wght.css';
