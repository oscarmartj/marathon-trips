// Task 19.4 (plan docs/plans/19.4.md, A1): how the panel sees the business's saved bank details after saving. Pure.
import { describe, expect, it } from 'vitest';
import { maskPayee, payeeProblems } from '../../../src/modules/payments/adapters/manual/instructions';

describe('maskPayee', () => {
  it.each([
    ['email', 'payments@example.test', 'p•••@example.test'],
    ['email', 'a@example.com', 'a•••@example.com'],
    ['phone', '+61400000123', '•••••••••123'],
    ['abn', '51824753556', '••••••••556'],
    ['org_id', 'TABISO01', '•••••O01'],
    ['org_id', 'AB12', '••••'],
    ['org_id', 'ABCDE', '•••••'],
  ] as const)('a %s PayID %s is shown as %s', (type, value, shown) => {
    expect(maskPayee({ payeeName: 'Tabiso Run Test', payId: { type, value }, bank: null }).payId).toEqual({ type, value: shown });
  });

  it.each([
    ['000000', '12345678', '•••-000', '•••••678'],
    ['062-001', '1234', '•••-001', '••••'],
    ['123456', '123456789', '•••-456', '••••••789'],
  ])('BSB %s and account %s are shown as %s and %s', (bsb, accountNumber, b, a) => {
    expect(maskPayee({ payeeName: null, payId: null, bank: { bsb, accountNumber } }).bank).toEqual({ bsb: b, accountNumber: a });
  });

  it('keeps the holder name and empty details as they are', () => {
    expect(maskPayee({ payeeName: 'Tabiso Run Test', payId: null, bank: null })).toEqual({ payeeName: 'Tabiso Run Test', payId: null, bank: null });
  });

  it('a masked value sent back never passes the format checks, so it cannot be saved by mistake', () => {
    const masked = maskPayee({ payeeName: 'Tabiso Run Test', payId: { type: 'email', value: 'payments@example.test' }, bank: { bsb: '000000', accountNumber: '12345678' } });
    expect(payeeProblems({ ...masked, bank: null })).toEqual(['payid_invalid']);
    expect(payeeProblems({ ...masked, payId: null })).toEqual(['bsb_invalid', 'account_number_invalid']);
    for (const type of ['phone', 'abn', 'org_id'] as const) {
      const m = maskPayee({ payeeName: 'x', payId: { type, value: type === 'phone' ? '+61400000123' : type === 'abn' ? '51824753556' : 'TABISO01' }, bank: null });
      expect(payeeProblems(m)).toEqual(['payid_invalid']);
    }
  });
});
