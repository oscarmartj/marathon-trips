import { describe, expect, it } from 'vitest';
import { distanceWarningKey } from '@/lib/new-trip-panel';
import { distanceFields, distanceInitial, distanceProblem } from './distance-fields';
import type { Values } from './kit';

// Task 19.fix-10: the same steps as EntityForm.set, so the linked fields are tested without a browser. The browser flow is in e2e/catalogue-panel.spec.ts.
function change(values: Values, key: string, value: string): Values {
  const linked = distanceFields().find((f) => f.key === key)?.onChange;
  return { ...values, [key]: value, ...(linked ? linked(value, { ...values, [key]: value }) : {}) };
}

describe('the distance form of a race page follows the kind', () => {
  it.each([
    ['marathon', 'Marathon', '42195'],
    ['half', 'Half marathon', '21097'],
    ['ten_k', '10 km', '10000'],
    ['five_k', '5 km', '5000'],
    ['ultra', 'Ultra', ''],
    ['other', 'Other', ''],
  ])('picking %s gives the name %s and %s metres', (kind, name, metres) => {
    const v = change(distanceInitial(), 'kind', kind);
    expect(v.name).toBe(name);
    expect(v.distanceMetres).toBe(metres);
  });

  it('starts as a marathon', () => {
    expect(distanceInitial()).toMatchObject({ name: 'Marathon', kind: 'marathon', distanceMetres: '42195' });
  });

  it('keeps following the kind from one pick to the next', () => {
    let v = change(distanceInitial(), 'kind', 'half');
    v = change(v, 'kind', 'ten_k');
    expect(v).toMatchObject({ name: '10 km', distanceMetres: '10000' });
  });

  it('a name typed by hand stops the name following, and the length still follows', () => {
    let v = change(distanceInitial(), 'name', 'Gold Coast Half');
    v = change(v, 'kind', 'half');
    expect(v.name).toBe('Gold Coast Half');
    expect(v.distanceMetres).toBe('21097');
  });

  it('a length typed by hand stops the length following, and the name still follows', () => {
    let v = change(distanceInitial(), 'distanceMetres', '21000');
    v = change(v, 'kind', 'half');
    expect(v.distanceMetres).toBe('21000');
    expect(v.name).toBe('Half marathon');
  });

  it('a kind with no usual length leaves the length empty, not at 42195', () => {
    expect(change(distanceInitial(), 'kind', 'other').distanceMetres).toBe('');
  });
});

describe('what is missing before a distance is saved', () => {
  it('"Other" without a length is not saved', () => {
    expect(distanceProblem(change(distanceInitial(), 'kind', 'other'))).toMatch(/length in metres/i);
  });
  it('an empty name is not saved', () => {
    expect(distanceProblem({ ...distanceInitial(), name: '  ' })).toMatch(/name/i);
  });
  it.each(['0', '-5', '1.5', '1000001', 'abc'])('%s metres is not saved', (m) => {
    expect(distanceProblem({ ...distanceInitial(), distanceMetres: m })).not.toBeNull();
  });
  it('a usual distance is saved', () => {
    expect(distanceProblem(change(distanceInitial(), 'kind', 'half'))).toBeNull();
  });
});

describe('the warning for an unusual length', () => {
  it.each([
    ['half', '42195', 'half'],
    ['half', '21097', null],
    ['half', '21100', null],
    ['half', '20000', 'half'],
    ['marathon', '21097', 'marathon'],
    ['marathon', '42195', null],
    ['ten_k', '10000', null],
    ['ten_k', '12000', 'ten_k'],
    ['five_k', '5000', null],
    ['five_k', '10000', 'five_k'],
    ['other', '12345', null],
    ['ultra', '100000', null],
    ['half', '', null],
    ['half', 'abc', null],
  ])('a %s of %s metres: warning %s', (kind, metres, key) => {
    expect(distanceWarningKey(kind, metres)).toBe(key);
  });

  it('is drawn as a status line and does not block saving', () => {
    const half = change(distanceInitial(), 'kind', 'half');
    const v = { ...half, distanceMetres: '42195' };
    expect(distanceProblem(v)).toBeNull();
    const custom = distanceFields().find((f) => f.key === 'distanceWarning')!;
    const node = custom.render!({ id: 'distance-distanceWarning', values: v, update: () => {} }) as { props: { children: string; role: string } };
    expect(node.props.role).toBe('status');
    expect(node.props.children).toContain('A half marathon is usually about 21.1 km');
    expect(custom.render!({ id: 'x', values: change(distanceInitial(), 'kind', 'half'), update: () => {} })).toBeNull();
  });
});
