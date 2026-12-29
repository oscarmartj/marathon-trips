import { describe, expect, it } from 'vitest';
import { customerAmendmentPreviewSchema, staffAmendmentPreviewSchema } from '@mt/shared';
import { amendmentErrorKey, customerBody, formFrom, isCustomerBody, isStaffBody, staffBody } from './amendments';
import type { ConfigurationView } from './amendments';
import { t } from './i18n';
import { changeFormProps } from './account-changes';

const D = '0192f000-0000-7000-8000-00000000000d';
const R = '0192f000-0000-7000-8000-00000000000a';
const Q = '0192f000-0000-7000-8000-00000000000b';
const X = '0192f000-0000-7000-8000-00000000000c';
const conf: ConfigurationView = {
  rooms: [{ roomOptionId: R, occupancy: 2, travellers: [{ slot: 1, participationType: 'runner_with_entry', raceDistanceId: D }, { slot: 3, participationType: 'supporter', raceDistanceId: null }] }],
  extraNightsBefore: 0, extraNightsAfter: 1, extras: [{ extraId: X, travellerSlots: [3], quantity: 1 }],
};
const MONEY = /minor|amount|total|price|deposit|balance/i;
const keysOf = (v: unknown): string[] => (v && typeof v === 'object' ? Object.entries(v as object).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);

describe('change request bodies (task 6.3)', () => {
  it('request_body_has_no_money_keys: the staff and customer bodies carry choices only', () => {
    const form = formFrom(conf, 2, new Set([X]));
    const body = staffBody(form);
    expect(keysOf(body).filter((k) => MONEY.test(k))).toEqual([]);
    const c = customerBody({ version: 2, extraNightsBefore: 1, extraNightsAfter: 0, perPerson: { [X]: [3, 1] }, perBooking: {} });
    expect(keysOf(c).filter((k) => MONEY.test(k))).toEqual([]);
    expect(c.extras).toEqual([{ extraId: X, travellerSlots: [1, 3] }]);
  });

  it('staff bodies keep places by number and give per-person extras the positions of the new rooms', () => {
    const form = formFrom(conf, 2, new Set([X]));
    expect(staffBody(form)).toEqual({
      expectedSnapshotVersion: 2, rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 1 }, { keepSlot: 3 }] }], extraNightsBefore: 0, extraNightsAfter: 1,
      extras: [{ extraId: X, travellerSlots: [2] }], reasonCode: 'customer_request',
    });
    // Place 1 is replaced by a supporter and moved to a new quad with a new runner first: positions follow the new order.
    form.rooms[0]!.travellers[0] = { kind: 'new', participationType: 'supporter', raceDistanceId: D, replacesSlot: 1 };
    form.rooms.unshift({ roomOptionId: Q, travellers: [{ kind: 'new', participationType: 'runner_with_entry', raceDistanceId: D, replacesSlot: null }] });
    const b = staffBody(form);
    expect(b.rooms[1]!.travellers[0]).toEqual({ participationType: 'supporter', replacesSlot: 1 });
    expect(b.rooms[0]!.travellers[0]).toEqual({ participationType: 'runner_with_entry', raceDistanceId: D });
    expect(b.extras).toEqual([{ extraId: X, travellerSlots: [3] }]);
  });

  it('every error code has a message and unknown ones read as generic', () => {
    for (const c of ['amendment_price_basis_drifted', 'amendment_needs_staff', 'inventory_unavailable', 'terms_not_accepted', 'nonsense', undefined]) expect(t(amendmentErrorKey(c))).toMatch(/\w/);
    expect(t(amendmentErrorKey('edition_closed'))).toMatch(/race is closed/);
    expect(amendmentErrorKey('nonsense')).toBe('amendments.errors.generic');
  });

  it('the change page offers optional extras only, with the booking place numbers', () => {
    const props = changeFormProps(
      { booking: { reference: 'MT-4YRAQQ', status: 'confirmed', departureDate: '2027-06-18', returnDate: '2027-06-22', currency: 'AUD', totalMinor: '1', depositMinor: '1', currentSnapshotVersion: 2, package: { name: {}, editionYear: 2027, race: { name: {} } }, price: { configuration: conf } }, plan: {} as never, payments: [], documents: [] },
      { maxExtraNightsBefore: 2, maxExtraNightsAfter: 2, extras: [{ id: X, kind: 'excursion', name: { 'en-AU': 'City tour' }, description: {}, pricingUnit: 'per_person', availableTo: 'all', mandatory: false, maxPerBooking: null, availability: 'available' as never }] },
    )!;
    expect(props.places).toEqual([{ slot: 1 }, { slot: 3 }]);
    expect(props.current.perPerson).toEqual({ [X]: [3] });
    expect(props.nights).toEqual({ before: 0, after: 1, maxBefore: 2, maxAfter: 2 });
  });
});

describe('the hand-written checks agree with the shared schemas (11.4)', () => {
  const U = X;
  const kept = { keepSlot: 1 };
  const added = { participationType: 'runner_with_entry', raceDistanceId: D, replacesSlot: 2 };
  const staff = (over: Record<string, unknown> = {}) => ({ expectedSnapshotVersion: 2, rooms: [{ roomOptionId: R, travellers: [kept, added] }], extraNightsBefore: 0, extraNightsAfter: 1, extras: [{ extraId: U, travellerSlots: [1, 2] }, { extraId: U, quantity: 3 }], reasonCode: 'customer_request', ...over });
  const customer = (over: Record<string, unknown> = {}) => ({ expectedSnapshotVersion: 2, extraNightsBefore: 0, extraNightsAfter: 1, extras: [{ extraId: U, travellerSlots: [1, 3] }, { extraId: U, quantity: 3 }], ...over });
  const rooms = (n: number) => Array.from({ length: n }, () => ({ roomOptionId: R, travellers: [kept] }));
  const extras = (n: number) => Array.from({ length: n }, () => ({ extraId: U, quantity: 1 }));
  const slots = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  const staffCases: Array<[string, unknown]> = [
    ['valid', staff()], ['valid, no extras', staff({ extras: [] })], ['valid, supporter without distance', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'supporter' }] }] })],
    ['not an object', null], ['an array', []], ['a string', 'x'], ['empty', {}],
    ['unknown key', staff({ totalMinor: '100' })], ['an amount key', staff({ priceMinor: 5 })], ['undefined unknown key', staff({ other: undefined })],
    ['version 0', staff({ expectedSnapshotVersion: 0 })], ['version 1000', staff({ expectedSnapshotVersion: 1000 })], ['version 1001', staff({ expectedSnapshotVersion: 1001 })], ['version 1.5', staff({ expectedSnapshotVersion: 1.5 })], ['version text', staff({ expectedSnapshotVersion: '2' })], ['version NaN', staff({ expectedSnapshotVersion: Number.NaN })],
    ['nights -1', staff({ extraNightsBefore: -1 })], ['nights 30', staff({ extraNightsAfter: 30 })], ['nights 31', staff({ extraNightsAfter: 31 })], ['nights 0.5', staff({ extraNightsBefore: 0.5 })],
    ['reason unknown', staff({ reasonCode: 'nope' })], ['reason missing', staff({ reasonCode: undefined })], ['every reason', staff({ reasonCode: 'supplier_change' })],
    ['no rooms', staff({ rooms: [] })], ['20 rooms', staff({ rooms: rooms(20) })], ['21 rooms', staff({ rooms: rooms(21) })], ['rooms not a list', staff({ rooms: {} })],
    ['room without travellers', staff({ rooms: [{ roomOptionId: R, travellers: [] }] })], ['5 travellers', staff({ rooms: [{ roomOptionId: R, travellers: [kept, kept, kept, kept, kept] }] })], ['4 travellers', staff({ rooms: [{ roomOptionId: R, travellers: [kept, kept, kept, kept] }] })],
    ['room id not a uuid', staff({ rooms: [{ roomOptionId: 'abc', travellers: [kept] }] })], ['room extra key', staff({ rooms: [{ roomOptionId: R, travellers: [kept], note: 'x' }] })],
    ['keepSlot 0', staff({ rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 0 }] }] })], ['keepSlot 80', staff({ rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 80 }] }] })], ['keepSlot 81', staff({ rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 81 }] }] })],
    ['kept and new keys together', staff({ rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 1, participationType: 'supporter' }] }] })], ['empty traveller', staff({ rooms: [{ roomOptionId: R, travellers: [{}] }] })],
    ['kept with an extra key', staff({ rooms: [{ roomOptionId: R, travellers: [{ keepSlot: 1, name: 'x' }] }] })],
    ['participation unknown', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'pacer' }] }] })], ['distance not a uuid', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'runner_with_entry', raceDistanceId: 'x' }] }] })],
    ['distance undefined', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'supporter', raceDistanceId: undefined }] }] })], ['replacesSlot 0', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'supporter', replacesSlot: 0 }] }] })], ['replacesSlot 81', staff({ rooms: [{ roomOptionId: R, travellers: [{ participationType: 'supporter', replacesSlot: 81 }] }] })],
    ['50 extras', staff({ extras: extras(50) })], ['51 extras', staff({ extras: extras(51) })], ['extra id not a uuid', staff({ extras: [{ extraId: '1', quantity: 1 }] })], ['extra key', staff({ extras: [{ extraId: U, quantity: 1, price: 1 }] })],
    ['quantity 0', staff({ extras: [{ extraId: U, quantity: 0 }] })], ['quantity 100', staff({ extras: [{ extraId: U, quantity: 100 }] })], ['quantity 101', staff({ extras: [{ extraId: U, quantity: 101 }] })],
    ['slots 80', staff({ extras: [{ extraId: U, travellerSlots: slots(80) }] })], ['slots 81 entries', staff({ extras: [{ extraId: U, travellerSlots: slots(81) }] })], ['slot 0', staff({ extras: [{ extraId: U, travellerSlots: [0] }] })], ['slot 81', staff({ extras: [{ extraId: U, travellerSlots: [81] }] })], ['slots empty', staff({ extras: [{ extraId: U, travellerSlots: [] }] })], ['slots not a list', staff({ extras: [{ extraId: U, travellerSlots: 1 }] })],
    ['uuid all zeros', staff({ rooms: [{ roomOptionId: '00000000-0000-0000-0000-000000000000', travellers: [kept] }] })], ['uuid wrong variant', staff({ rooms: [{ roomOptionId: '0192f000-0000-7000-c000-00000000000a', travellers: [kept] }] })], ['uuid upper case', staff({ rooms: [{ roomOptionId: R.toUpperCase(), travellers: [kept] }] })], ['uuid with space', staff({ rooms: [{ roomOptionId: ` ${R}`, travellers: [kept] }] })],
  ];
  it.each(staffCases)('staff body: %s', (_label, body) => {
    expect(isStaffBody(body)).toBe(staffAmendmentPreviewSchema.safeParse(body).success);
  });

  const customerCases: Array<[string, unknown]> = [
    ['valid', customer()], ['valid, no extras', customer({ extras: [] })], ['not an object', 5], ['null', null], ['an array', []], ['empty', {}],
    ['unknown key', customer({ previewDigest: 'x' })], ['an amount key', customer({ totalMinor: '1' })], ['a staff key', customer({ reasonCode: 'other' })], ['rooms key', customer({ rooms: [] })],
    ['version 0', customer({ expectedSnapshotVersion: 0 })], ['version 1000', customer({ expectedSnapshotVersion: 1000 })], ['version 1001', customer({ expectedSnapshotVersion: 1001 })],
    ['nights 30', customer({ extraNightsBefore: 30 })], ['nights 31', customer({ extraNightsAfter: 31 })], ['nights -1', customer({ extraNightsAfter: -1 })], ['nights text', customer({ extraNightsAfter: '1' })],
    ['50 extras', customer({ extras: extras(50) })], ['51 extras', customer({ extras: extras(51) })], ['extras missing', customer({ extras: undefined })],
    ['quantity 0', customer({ extras: [{ extraId: U, quantity: 0 }] })], ['quantity 100', customer({ extras: [{ extraId: U, quantity: 100 }] })], ['quantity 101', customer({ extras: [{ extraId: U, quantity: 101 }] })],
    ['slots 80 entries', customer({ extras: [{ extraId: U, travellerSlots: slots(80) }] })], ['slots 81 entries', customer({ extras: [{ extraId: U, travellerSlots: slots(81) }] })], ['slot 80', customer({ extras: [{ extraId: U, travellerSlots: [80] }] })], ['slot 81', customer({ extras: [{ extraId: U, travellerSlots: [81] }] })], ['slot 0', customer({ extras: [{ extraId: U, travellerSlots: [0] }] })],
    ['extra id not a uuid', customer({ extras: [{ extraId: 'x', quantity: 1 }] })], ['extra key', customer({ extras: [{ extraId: U, quantity: 1, priceMinor: 1 }] })], ['extra undefined slots', customer({ extras: [{ extraId: U, travellerSlots: undefined, quantity: 1 }] })],
  ];
  it.each(customerCases)('customer body: %s', (_label, body) => {
    expect(isCustomerBody(body)).toBe(customerAmendmentPreviewSchema.safeParse(body).success);
  });

  it('the bodies the page builds pass the shared schemas, and bodies with no place at all are refused by both', () => {
    const form = formFrom(conf, 2, new Set([X]));
    expect(staffAmendmentPreviewSchema.safeParse(staffBody(form)).success).toBe(true);
    const c = customerBody({ version: 2, extraNightsBefore: 1, extraNightsAfter: 0, perPerson: { [X]: [3, 1] }, perBooking: { [X]: 2 } });
    expect(customerAmendmentPreviewSchema.safeParse(c).success).toBe(true);
    form.rooms = [{ roomOptionId: R, travellers: [] }];
    expect(() => staffBody(form)).toThrow();
    expect(staffAmendmentPreviewSchema.safeParse({ ...staff(), rooms: [] }).success).toBe(false);
    expect(() => customerBody({ version: 0, extraNightsBefore: 0, extraNightsAfter: 0, perPerson: {}, perBooking: {} })).toThrow();
  });
});
