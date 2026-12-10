import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { brand, RACE_ACCENTS } from '@mt/shared';
import { catalogueError } from './kit';
import { ItineraryPreview, FactsPreview, KnowPreview } from './story-preview';
import { RaceStorySection } from './race-story-section';
import { EditionItinerarySection } from './edition-itinerary-section';
import { blankDay, blankFact } from '@/lib/race-story-panel';

// Task 17.2: the markup of the race story and itinerary sections. Saving, the refusals and axe run in e2e/race-story.spec.ts.
const race = { version: 4, accent: 'amber', challengeFacts: [{ value: { 'en-AU': '42.2 km' }, label: { 'en-AU': 'Marathon, Saturday' } }], knowBeforeYouGo: [{ 'en-AU': 'Spikes are not included.' }] };

describe('RaceStorySection', () => {
  const html = renderToStaticMarkup(<RaceStorySection raceId="r1" race={race} onSaved={() => undefined} />);
  it('has a heading, a labelled radio per accent plus "none", and the saved one is checked', () => {
    expect(html).toContain('id="race-story-title"');
    expect(html).toContain('Accent colour');
    expect(html.match(/name="story-accent"/g)).toHaveLength(RACE_ACCENTS.length + 1);
    for (const a of RACE_ACCENTS) expect(html).toContain(a.name);
    expect(html).toMatch(/value="amber"[^>]*checked|checked=""[^>]*value="amber"/);
  });
  it('labels every field and shows the saved text in the previews', () => {
    expect(html).toContain('for="story-fact-value-0"');
    expect(html).toContain('for="story-fact-label-0"');
    expect(html).toContain('for="story-know-0"');
    expect(html).toContain('value="42.2 km"');
    expect(html).toContain('data-testid="facts-preview"');
    expect(html).toContain(`color:${RACE_ACCENTS.find((a) => a.key === 'amber')!.hex}`);
    expect(html).toContain('data-testid="know-preview"');
  });
  it('an empty race has the add buttons enabled and nothing to preview', () => {
    const empty = renderToStaticMarkup(<RaceStorySection raceId="r1" race={{ version: 0 }} onSaved={() => undefined} />);
    expect(empty).toContain('Add a figure');
    expect(empty).toContain('Add a point');
    expect(empty).not.toContain('disabled=""><');
    expect(empty).toContain('Nothing to show yet.');
  });
  it('the add buttons are disabled at the limits', () => {
    const full = renderToStaticMarkup(<RaceStorySection raceId="r1" race={{ version: 1, challengeFacts: Array.from({ length: 4 }, () => ({ value: { 'en-AU': 'a' }, label: { 'en-AU': 'b' } })), knowBeforeYouGo: Array.from({ length: 12 }, () => ({ 'en-AU': 'x' })) }} onSaved={() => undefined} />);
    expect(full).toMatch(/<button[^>]*disabled=""[^>]*>Add a figure/);
    expect(full).toMatch(/<button[^>]*disabled=""[^>]*>Add a point/);
  });
});

describe('EditionItinerarySection', () => {
  const stored = [
    { date: '2027-10-30', dayNumber: null, title: { 'en-AU': 'Marathon' }, text: { 'en-AU': 'Start at nine.' }, raceDay: true },
    { date: '2027-10-29', dayNumber: null, title: { 'en-AU': 'Walk the ice' }, text: {}, raceDay: false },
  ];
  const html = renderToStaticMarkup(<EditionItinerarySection editionId="e1" itinerary={stored} version={2} accent="coral" onSaved={() => undefined} />);
  it('has a heading, the day mode and a fieldset per day with labelled controls', () => {
    expect(html).toContain('id="edition-itinerary-title"');
    expect(html).toContain('for="itinerary-mode"');
    expect(html).toContain('<legend>Day 1</legend>');
    expect(html).toContain('for="itinerary-when-1"');
    expect(html).toContain('for="itinerary-race-0"');
    expect(html).toContain('type="date"');
  });
  it('previews the days in date order and marks the race day', () => {
    const order = [...html.matchAll(/<h4[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1]);
    expect(order).toEqual(['Walk the ice', 'Marathon']);
    expect(html).toContain('data-race-day="true"');
  });
});

describe('previews', () => {
  it('the facts preview uses the accent colour, or the brand accent when there is none, on the night colour', () => {
    const f = { ...blankFact(), value: '5', label: 'Days' };
    expect(renderToStaticMarkup(<FactsPreview accent="sky" facts={[f]} />)).toContain('color:#7fd6ff');
    expect(renderToStaticMarkup(<FactsPreview accent="" facts={[f]} />)).toContain(`color:${brand.colours.accent}`);
    expect(renderToStaticMarkup(<FactsPreview accent="" facts={[f]} />)).toContain(`background:${brand.colours.night}`);
    expect(renderToStaticMarkup(<FactsPreview accent="" facts={[blankFact()]} />)).toContain('Nothing to show yet.');
  });
  it('the list preview skips empty points, and the itinerary preview sorts day numbers numerically', () => {
    expect(renderToStaticMarkup(<KnowPreview items={[{ text: ' ', source: {} }, { text: 'Real', source: {} }]} />)).toContain('<li>Real</li>');
    const rows = [{ ...blankDay(), when: '10', title: 'Ten' }, { ...blankDay(), when: '2', title: 'Two' }];
    const html = renderToStaticMarkup(<ItineraryPreview mode="numbers" days={rows} accent="" />);
    expect([...html.matchAll(/<h4[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1])).toEqual(['Two', 'Ten']);
    expect(html).toContain('Day 2');
  });
});

describe('error wording', () => {
  it.each(['story_claim_text', 'itinerary_mixed_days', 'itinerary_duplicate_day', 'version_conflict'])('%s has its own sentence', (code) => {
    const text = catalogueError({ status: 422, body: { code } });
    expect(text).not.toBe('');
    expect(text).not.toBe(catalogueError({ status: 422, body: {} }));
  });
});
