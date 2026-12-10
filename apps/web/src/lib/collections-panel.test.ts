import { describe, expect, it } from 'vitest';
import { collectionBody, collectionProblem, collectionValues, idsWith, idsWithout, newCollectionValues, raceName } from './collections-panel';
import { catalogueError } from '@/components/admin/catalogue/kit';

// Task 17.3: the pure helpers of the "Collections" section, and the sentence for each new API code.
describe('collectionProblem', () => {
  it.each([
    ['a good form', { ...newCollectionValues, name: 'Most extreme' }, null],
    ['no name', { ...newCollectionValues, name: '  ' }, 'name'],
    ['order below 0', { ...newCollectionValues, name: 'A', displayOrder: '-1' }, 'order'],
    ['order above 999', { ...newCollectionValues, name: 'A', displayOrder: '1000' }, 'order'],
    ['order not a number', { ...newCollectionValues, name: 'A', displayOrder: 'two' }, 'order'],
    ['order 999', { ...newCollectionValues, name: 'A', displayOrder: '999' }, null],
  ])('%s', (_n, values, expected) => {
    expect(collectionProblem(values)).toBe(expected);
  });
});

describe('collectionBody', () => {
  it('builds the body, with the slug from the name when it is empty', () => {
    expect(collectionBody({ name: ' Big city classics ', slug: '', description: 'Six great cities.', displayOrder: '4', published: true })).toEqual({
      slug: 'big-city-classics', name: { 'en-AU': 'Big city classics' }, description: { 'en-AU': 'Six great cities.' }, displayOrder: 4, published: true,
    });
  });
  it('keeps other languages already saved, and sends an empty description as none', () => {
    const previous = { name: { 'en-AU': 'Old', 'es-ES': 'Antiguo' }, description: { 'en-AU': 'Old text', 'es-ES': 'Texto' } };
    const body = collectionBody({ name: 'New', slug: 'new', description: '', displayOrder: '0', published: false }, previous);
    expect(body.name).toEqual({ 'en-AU': 'New', 'es-ES': 'Antiguo' });
    expect(body.description).toEqual({ 'es-ES': 'Texto' });
  });
  it('round-trips a stored collection through the form', () => {
    const c = { name: { 'en-AU': 'A' }, slug: 'a', description: {}, displayOrder: 2, published: true };
    expect(collectionValues(c)).toEqual({ name: 'A', slug: 'a', description: '', displayOrder: '2', published: true });
  });
});

describe('race ids', () => {
  it('adds at the end once, and removes', () => {
    expect(idsWith(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(idsWith(['a', 'b'], 'a')).toEqual(['a', 'b']);
    expect(idsWithout(['a', 'b'], 'a')).toEqual(['b']);
    expect(raceName({ name: {}, slug: 'gold-coast' })).toBe('gold-coast');
  });
});

describe('error wording', () => {
  it.each(['collection_slug_taken', 'collection_claim_text', 'collection_race_not_found', 'collection_not_found'])('%s has its own sentence', (code) => {
    expect(catalogueError({ status: 409, body: { code } })).not.toBe(catalogueError({ status: 409, body: {} }));
  });
});
