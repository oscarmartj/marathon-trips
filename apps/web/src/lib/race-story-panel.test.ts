import { describe, expect, it } from 'vitest';
import { blankDay, blankFact, blankListRow, itineraryBody, itineraryDraftOf, itineraryProblem, moveRow, storyBody, storyDraftOf, storyProblem } from './race-story-panel';

// Task 17.2: the pure helpers of the race story and itinerary forms.
const en = (s: string) => ({ 'en-AU': s });

describe('storyDraftOf and storyBody', () => {
  const stored = {
    accent: 'sky',
    challengeFacts: [{ value: { 'en-AU': '42.2 km', 'es-ES': '42,2 km' }, label: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' } }],
    knowBeforeYouGo: [{ 'en-AU': 'Bring spikes.', 'es-ES': 'Trae clavos.' }],
  };

  it('round-trips and keeps the other languages when the English text changes', () => {
    const draft = storyDraftOf(stored);
    expect(draft.accent).toBe('sky');
    draft.facts[0]!.value = '  42.195 km ';
    draft.know[0]!.text = 'Bring your spikes.';
    expect(storyBody(draft, 7)).toEqual({
      version: 7, accent: 'sky',
      challengeFacts: [{ value: { 'en-AU': '42.195 km', 'es-ES': '42,2 km' }, label: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' } }],
      knowBeforeYouGo: [{ 'en-AU': 'Bring your spikes.', 'es-ES': 'Trae clavos.' }],
    });
  });

  it('a race with no story gives an empty draft and a body that clears nothing it does not have', () => {
    const draft = storyDraftOf({});
    expect(draft).toEqual({ accent: '', facts: [], know: [] });
    expect(storyBody(draft, 0)).toEqual({ version: 0, accent: null, challengeFacts: [], knowBeforeYouGo: [] });
    expect(storyDraftOf({ accent: null, challengeFacts: null, knowBeforeYouGo: null })).toEqual(draft);
  });

  it('leaves out rows the person did not fill in', () => {
    const draft = storyDraftOf({});
    draft.facts.push(blankFact());
    draft.know.push(blankListRow(), { text: 'Real point', source: {} });
    expect(storyBody(draft, 1)).toMatchObject({ challengeFacts: [], knowBeforeYouGo: [en('Real point')] });
  });

  it.each([
    ['a value without a label', (d: ReturnType<typeof storyDraftOf>) => d.facts.push({ ...blankFact(), value: '5 days' }), 'factIncomplete'],
    ['a label without a value', (d: ReturnType<typeof storyDraftOf>) => d.facts.push({ ...blankFact(), label: 'Days' }), 'factIncomplete'],
    ['five filled facts', (d: ReturnType<typeof storyDraftOf>) => { for (let i = 0; i < 5; i++) d.facts.push({ ...blankFact(), value: `${i}`, label: 'x' }); }, 'tooManyFacts'],
    ['thirteen filled points', (d: ReturnType<typeof storyDraftOf>) => { for (let i = 0; i < 13; i++) d.know.push({ text: `${i}`, source: {} }); }, 'tooManyItems'],
    ['a good draft', (d: ReturnType<typeof storyDraftOf>) => d.facts.push({ ...blankFact(), value: '5', label: 'Days' }), ''],
  ])('storyProblem: %s', (_n, change, expected) => {
    const draft = storyDraftOf({});
    change(draft);
    expect(storyProblem(draft)).toBe(expected);
  });
});

describe('itinerary draft and body', () => {
  it('detects the mode, round-trips dates and keeps other languages', () => {
    const draft = itineraryDraftOf([{ date: '2027-10-30', dayNumber: null, title: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' }, text: {}, raceDay: true }]);
    expect(draft.mode).toBe('dates');
    draft.days[0]!.text = 'Start at nine.';
    expect(itineraryBody(draft, 3)).toEqual({
      version: 3,
      days: [{ dayNumber: null, date: '2027-10-30', title: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' }, text: en('Start at nine.'), raceDay: true }],
    });
  });

  it('uses day numbers when no stored day has a date, and an empty itinerary starts in dates mode', () => {
    const d = itineraryDraftOf([{ dayNumber: 2, date: null, title: en('Two'), text: en('x'), raceDay: false }]);
    expect(d).toMatchObject({ mode: 'numbers', days: [{ when: '2' }] });
    expect(itineraryBody(d, 0).days).toEqual([{ dayNumber: 2, date: null, title: en('Two'), text: en('x'), raceDay: false }]);
    expect(itineraryDraftOf([]).mode).toBe('dates');
    expect(itineraryDraftOf(null)).toEqual({ mode: 'dates', days: [] });
  });

  it('an emptied text drops the English text but keeps another language', () => {
    const d = itineraryDraftOf([{ date: '2027-10-30', title: en('Run'), text: { 'en-AU': 'Old', 'es-ES': 'Viejo' } }]);
    d.days[0]!.text = '';
    expect((itineraryBody(d, 0).days as Array<{ text: unknown }>)[0]!.text).toEqual({ 'es-ES': 'Viejo' });
  });

  const row = (when: string, title = 'Day') => ({ ...blankDay(), when, title });
  it.each([
    ['a title is missing', { mode: 'dates' as const, days: [row('2027-10-30', ' ')] }, 'dayTitleMissing'],
    ['a date is missing', { mode: 'dates' as const, days: [row('')] }, 'dayDateMissing'],
    ['a number is missing', { mode: 'numbers' as const, days: [row('')] }, 'dayNumberMissing'],
    ['a number is 0', { mode: 'numbers' as const, days: [row('0')] }, 'dayNumberMissing'],
    ['a date repeats', { mode: 'dates' as const, days: [row('2027-10-30'), row('2027-10-30')] }, 'dayRepeated'],
    ['a number repeats', { mode: 'numbers' as const, days: [row('1'), row('1')] }, 'dayRepeated'],
    ['22 days', { mode: 'numbers' as const, days: Array.from({ length: 22 }, (_, i) => row(String(i + 1))) }, 'tooManyDays'],
    ['21 days', { mode: 'numbers' as const, days: Array.from({ length: 21 }, (_, i) => row(String(i + 1))) }, ''],
    ['no days', { mode: 'dates' as const, days: [] }, ''],
  ])('itineraryProblem: %s', (_n, draft, expected) => {
    expect(itineraryProblem(draft)).toBe(expected);
  });
});

describe('moveRow', () => {
  it('moves one step and stops at the ends', () => {
    expect(moveRow(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveRow(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveRow(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveRow(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveRow(['a'], 5, 1)).toEqual(['a']);
  });
});
