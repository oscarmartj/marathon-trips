import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CREATE_POOL } from './stock-pools';
import { resetValues } from './kit';
import { PoolForm, StockChoice, poolFields } from './pool-form';

// Task 16.2: the stock pieces of the panel. The whole flow (several pools in a row, delete, rooms with their own stock) runs in e2e/stock-pools.spec.ts.
const initial = { label: '', kind: 'entry', capacity: '', lowStockThreshold: '', confirmedBySupplier: false, confirmationNote: '' };

describe('resetValues (what the add form goes back to)', () => {
  it('clears everything except the kind that was chosen', () => {
    const typed = { ...initial, label: 'Rooms - Old Camp', kind: 'room', capacity: '12', confirmedBySupplier: true };
    expect(resetValues(initial, typed, ['kind'])).toEqual({ ...initial, kind: 'room' });
  });
  it('without keys it is the initial values, as before', () => {
    expect(resetValues(initial, { ...initial, kind: 'extra', label: 'x' })).toEqual(initial);
    expect(resetValues(initial, { ...initial, kind: 'extra' }, [])).toEqual(initial);
  });
  it('a key the form never had is not invented', () => {
    expect(resetValues({ a: '1' }, { a: '2' }, ['kind'])).toEqual({ a: '1' });
  });
  it('the kind is kept again and again', () => {
    let v = resetValues(initial, { ...initial, kind: 'extra' }, ['kind']);
    v = resetValues(initial, { ...v, label: 'Another' }, ['kind']);
    expect(v.kind).toBe('extra');
  });
});

describe('poolFields', () => {
  const keys = (mode: 'new' | 'editable' | 'locked') => poolFields(mode).map((f) => f.key);
  it.each([
    ['new', true],
    ['editable', true],
    ['locked', false],
  ] as const)('the kind choice in %s mode: %s', (mode, has) => {
    expect(keys(mode).includes('kind')).toBe(has);
  });
});

describe('PoolForm markup', () => {
  const html = (mode: 'new' | 'editable' | 'locked') => renderToStaticMarkup(<PoolForm id="p" initial={{ ...initial, kind: 'room' }} submit="Add stock pool" kindMode={mode} resetOnSuccess onSubmit={async () => ({ ok: true })} />);
  it('a new pool shows the kind with the chosen one selected', () => {
    const out = html('new');
    expect(out).toContain('<label for="p-kind">Kind</label>');
    expect(out).toMatch(/<option value="room" selected="">Rooms<\/option>/);
  });
  it('a locked pool has no kind control', () => {
    expect(html('locked')).not.toContain('p-kind');
  });
});

describe('StockChoice', () => {
  const pools = [{ id: 'r1', label: 'Rooms - Old Camp' }];
  const draw = (value: string, createLabel = 'Rooms - Hotel Fjord', capacity = '') =>
    renderToStaticMarkup(<StockChoice ctx={{ id: 'room-roomPoolId', values: { roomPoolId: value, newPoolCapacity: capacity }, update: () => undefined }} fieldKey="roomPoolId" label="Room stock" pools={pools} createLabel={createLabel} />);

  it('offers the hotel\'s pools and creating new stock named after the hotel', () => {
    const out = draw('r1');
    expect(out).toContain('Rooms - Old Camp');
    expect(out).toContain('Create new stock: Rooms - Hotel Fjord');
    expect(out).toContain(`value="${CREATE_POOL}"`);
  });
  it('asks for a capacity only while creating', () => {
    expect(draw('r1')).not.toContain('Capacity of the new stock');
    const out = draw(CREATE_POOL, 'Rooms - Hotel Fjord', '8');
    expect(out).toContain('Capacity of the new stock');
    expect(out).toMatch(/<input id="room-roomPoolId-capacity"[^>]*required=""[^>]*value="8"/);
  });
  it('"create" for a name that now has stock shows that stock, so a retry does not make a second one', () => {
    const out = draw(CREATE_POOL, 'Rooms – old camp');
    expect(out).toMatch(/<option value="r1" selected="">/);
    expect(out).not.toContain('Capacity of the new stock');
  });
});
