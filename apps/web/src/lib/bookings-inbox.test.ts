import { describe, expect, it } from 'vitest';
import { inboxParams } from './bookings-inbox';

// Task 19.2: a booking reference typed while the "Requested" tab was open was "not found".
describe('inboxParams', () => {
  it('a tab alone filters by its status', () => {
    expect(inboxParams({ status: 'requested', q: '' }).get('status')).toBe('requested');
  });
  it('a typed search drops the tab status and searches every status', () => {
    const p = inboxParams({ status: 'requested', q: 'TR-2027-0042' });
    expect(p.get('q')).toBe('TR-2027-0042');
    expect(p.has('status')).toBe(false);
  });
  it('one typed character is not a search yet: the tab still applies', () => {
    const p = inboxParams({ status: 'confirmed', q: 'a' });
    expect(p.get('status')).toBe('confirmed');
    expect(p.has('q')).toBe(false);
  });
  it('the All tab and paging keep working', () => {
    const p = inboxParams({ status: '', q: '', cursor: 'abc' });
    expect(p.has('status')).toBe(false);
    expect(p.get('cursor')).toBe('abc');
    expect(p.get('limit')).toBe('25');
  });
});
