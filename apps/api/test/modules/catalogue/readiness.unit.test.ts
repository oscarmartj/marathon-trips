import { describe, expect, it } from 'vitest';
import { evaluateReadiness, type ReadinessFacts } from '../../../src/modules/catalogue/readiness';
import { PackageOpenGates } from '../../../src/modules/catalogue/open-gates';

// Task 16.3: the readiness rule, as a pure function over what the package has. Each row: facts, gate failures, codes, steps.
const ready: ReadinessFacts = { saleStatus: 'draft', isDemo: false, editionClosed: false, hasDeposit: true, participationTypes: ['runner_with_entry', 'supporter'], entryCapacities: [10], roomCapacities: [5] };
const priceGate = { code: 'no_current_price_version', message: 'Publish a price version first' };

describe('evaluateReadiness', () => {
  it.each([
    ['everything set', {}, [], [], { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'todo' }],
    ['no deposit', { hasDeposit: false }, [], ['deposit_not_configured'], { deposit: 'todo' }],
    ['a closed edition, before anything else (task 21.4)', { editionClosed: true, saleStatus: 'open', hasDeposit: false }, [], ['edition_closed', 'deposit_not_configured'], { publish: 'todo', deposit: 'todo' }],
    ['demo first of all', { isDemo: true, hasDeposit: false }, [priceGate], ['demo_cannot_be_published', 'deposit_not_configured', 'no_current_price_version'], { publish: 'todo' }],
    ['price gate failures, in their order', {}, [priceGate, { code: 'price_terms_changed', message: 'x' }], ['no_current_price_version', 'price_terms_changed'], { prices: 'todo' }],
    ['nobody can book', { participationTypes: [] }, [], ['no_participation'], { details: 'todo', entries: 'not_needed' }],
    ['entries offered, none added', { entryCapacities: [] }, [], ['entries_missing'], { entries: 'todo' }],
    ['entries offered, every pool at 0', { entryCapacities: [0, 0] }, [], ['entry_stock_empty'], { entries: 'todo' }],
    ['one entry pool with capacity is enough', { entryCapacities: [0, 3] }, [], [], { entries: 'done' }],
    ['own entry only: entries not needed, even with none', { participationTypes: ['runner_own_entry'], entryCapacities: [] }, [], [], { entries: 'not_needed' }],
    ['no room', { roomCapacities: [] }, [], ['no_room'], { hotels: 'todo' }],
    ['every room pool at 0', { roomCapacities: [0] }, [], ['room_stock_empty'], { hotels: 'todo' }],
    ['one room pool with capacity is enough', { roomCapacities: [0, 1] }, [], [], { hotels: 'done' }],
    ['all at once: deposit, prices, then what 16.3 adds', { hasDeposit: false, participationTypes: [], roomCapacities: [] }, [priceGate], ['deposit_not_configured', 'no_current_price_version', 'no_participation', 'no_room'], { details: 'todo', hotels: 'todo', prices: 'todo', deposit: 'todo' }],
    ['open: publish done', { saleStatus: 'open' }, [], [], { publish: 'done' }],
    ['waitlist and sold out count as published', { saleStatus: 'sold_out' }, [], [], { publish: 'done' }],
    ['coming soon is not yet published', { saleStatus: 'coming_soon' }, [], [], { publish: 'todo' }],
  ] as const)('%s', (_name, over, gates, codes, steps) => {
    const r = evaluateReadiness({ ...ready, ...over } as ReadinessFacts, gates);
    expect(r.missing.map((m) => m.code)).toEqual(codes);
    expect(r.ready).toBe(codes.length === 0);
    expect(r.steps).toMatchObject(steps);
    for (const m of r.missing) expect(m.message).not.toBe('');
  });
});

describe('PackageOpenGates.allFailures', () => {
  it('keeps registration order and leaves firstFailure as it was', async () => {
    const gates = new PackageOpenGates();
    const calls: string[] = [];
    gates.register('b', async () => (calls.push('b'), { code: 'b_fails', message: 'b' }));
    gates.register('a', async () => (calls.push('a'), null));
    gates.register('c', async () => (calls.push('c'), { code: 'c_fails', message: 'c' }));
    const pkg = { id: 'p', editionId: 'e', currency: 'AUD' };
    expect((await gates.allFailures({} as never, pkg)).map((f) => f.code)).toEqual(['b_fails', 'c_fails']);
    expect(calls).toEqual(['b', 'a', 'c']);
    calls.length = 0;
    expect(await gates.firstFailure({} as never, pkg)).toEqual({ code: 'b_fails', message: 'b' });
    expect(calls).toEqual(['b']); // still stops at the first failure
  });
});
