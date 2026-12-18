import { describe, expect, it } from 'vitest';
import { CREATE_POOL, defaultPoolChoice, entryPoolLabel, findPool, lockReason, poolsErrorKey, referenceCount, roomPoolLabel, type PoolUsageView } from './stock-pools';

const pools = [
  { id: 'r1', kind: 'room', label: 'Rooms - Hotel Arctic' },
  { id: 'r2', kind: 'room', label: 'Rooms – Old Camp' },
  { id: 'e1', kind: 'entry', label: 'Marathon entries' },
  { id: 'x1', kind: 'extra', label: 'Rooms - Old Camp' },
];

describe('labels', () => {
  it('names the stock the way the panel offers to create it', () => {
    expect(roomPoolLabel('Old Camp')).toBe('Rooms - Old Camp');
    expect(entryPoolLabel('Marathon')).toBe('Marathon entries');
  });
});

describe('findPool and defaultPoolChoice', () => {
  it.each([
    ['the hotel\'s own pool', 'room', 'Rooms - Hotel Arctic', 'r1'],
    ['case does not matter', 'room', 'rooms - hotel arctic', 'r1'],
    ['an en dash in the pool name still matches', 'room', 'Rooms - Old Camp', 'r2'],
    ['extra spaces do not matter', 'room', '  Rooms  -  Old Camp ', 'r2'],
    ['the distance\'s entries', 'entry', 'Marathon entries', 'e1'],
    ['the right kind only', 'extra', 'Rooms - Old Camp', 'x1'],
  ])('%s', (_n, kind, label, id) => {
    expect(findPool(pools, kind, label)?.id).toBe(id);
    expect(defaultPoolChoice(pools, kind, label)).toBe(id);
  });

  it.each([
    ['no pool for that hotel: create, never the first room pool', 'room', 'Rooms - Hotel Fjord'],
    ['a pool of another kind does not count', 'entry', 'Rooms - Old Camp'],
    ['a half marathon has no entries yet', 'entry', 'Half Marathon entries'],
  ])('%s', (_n, kind, label) => {
    expect(findPool(pools, kind, label)).toBeUndefined();
    expect(defaultPoolChoice(pools, kind, label)).toBe(CREATE_POOL);
  });

  it('no pools loaded yet, or none at all, offers to create', () => {
    expect(defaultPoolChoice(null, 'room', 'Rooms - A')).toBe(CREATE_POOL);
    expect(defaultPoolChoice([], 'entry', 'Marathon entries')).toBe(CREATE_POOL);
  });

  it('the create marker is not a possible id', () => {
    expect(pools.some((p) => p.id === CREATE_POOL)).toBe(false);
  });
});

describe('lockReason', () => {
  const usage = (over: Partial<PoolUsageView> = {}): PoolUsageView => ({ references: {}, heldOrReleased: 0, movements: 0, canDelete: true, canChangeKind: true, ...over });
  it.each([
    ['unused', usage(), 'delete', null],
    ['unused, kind', usage(), 'kind', null],
    ['referenced by a room', usage({ references: { roomOptions: 1 }, canDelete: false, canChangeKind: false }), 'delete', 'in_use'],
    ['referenced by an entry option, kind', usage({ references: { entryOptions: 2 }, canDelete: false, canChangeKind: false }), 'kind', 'in_use'],
    ['capacity changed only: kind ok', usage({ movements: 1, canDelete: false }), 'kind', null],
    ['capacity changed only: delete not', usage({ movements: 1, canDelete: false }), 'delete', 'movements'],
    ['released places: neither', usage({ heldOrReleased: 2, movements: 2, canDelete: false, canChangeKind: false }), 'kind', 'movements'],
  ] as const)('%s', (_n, u, action, expected) => {
    expect(lockReason(u, action)).toBe(expected);
  });
  it('an unknown usage (older API) locks nothing in the panel; the API still decides', () => {
    expect(lockReason(undefined, 'delete')).toBeNull();
  });
  it('counts references', () => {
    expect(referenceCount(usage({ references: { roomOptions: 2, extras: 1 } }))).toBe(3);
  });
});

describe('poolsErrorKey', () => {
  it('says the list may be out of date when an earlier list is still in use, and could not be read when there is none', () => {
    expect(poolsErrorKey(false, null)).toBeNull();
    expect(poolsErrorKey(true, null)).toBeNull();
    expect(poolsErrorKey(false, 'Offline')).toBe('admin.catalogue.packages.editor.stockUnavailable');
    expect(poolsErrorKey(true, 'Offline')).toBe('admin.catalogue.packages.editor.stockStale');
  });
});
