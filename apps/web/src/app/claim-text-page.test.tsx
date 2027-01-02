import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RacePage from './[locale]/races/[slug]/page';
import { detail, packageDetail, SLUG, stubCatalogue } from '@/test/catalogue-fixtures';

// Task 22.5: the API leaves out every text and badge a race is not flagged for. The page adds no claim of its own.
afterEach(() => vi.unstubAllGlobals());

const CLAIM_WORDS = /official|accredit|guarant/i;
const render = async (claims: string[], guaranteedEntry: boolean) => {
  const race = detail({ claims });
  race.editions[0]!.packages[0] = { ...race.editions[0]!.packages[0]!, name: { 'en-AU': 'Travel package' }, guaranteedEntry };
  stubCatalogue({ race, pkg: packageDetail({ guaranteedEntry }) });
  // What a visitor can read: the markup without its tags, so that attribute and class names do not count.
  return renderToStaticMarkup(await RacePage({ params: Promise.resolve({ slug: SLUG }) })).replace(/<[^>]*>/g, ' ');
};

describe('claims on the race page', () => {
  it('says nothing the API did not flag', async () => {
    const page = await render([], false);
    expect(page).toContain('Travel package');
    expect(page).not.toMatch(CLAIM_WORDS);
  });

  it('shows each claim once the API flags it', async () => {
    const page = await render(['official_partner', 'accredited_agent'], true);
    for (const badge of ['Official partner', 'Accredited agent', 'Guaranteed entry']) expect(page).toContain(badge);
  });
});
