import { accountTotals, calculateMonth } from './month-calc';
import { buildMonthPayload } from './month-payload';
import { MonthState } from './month.model';

// Same anonymised numbers as backend/tests/test_summary.py: keep both in step.
const MAIN = 'main';
const CARD = 'card';

const month: MonthState = {
  month: '2026-11',
  revision: 1,
  accounts: [
    { id: MAIN, name: 'Main account', kind: 'current', fundedBy: null },
    { id: CARD, name: 'Credit card', kind: 'credit_card', fundedBy: null },
  ],
  entries: [
    { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false },
    { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: false },
    { kind: 'expense', key: 'groceries', label: 'Groceries', amount: 200, accountId: MAIN, isCustom: false },
    { kind: 'expense', key: 'c_massage', label: 'Massage', amount: 50, accountId: CARD, isCustom: true },
    { kind: 'expense', key: 'savings', label: 'Savings', amount: 200, accountId: MAIN, isCustom: false },
    { kind: 'expense', key: 'tax', label: 'Tax', amount: 80, accountId: MAIN, isCustom: false },
    { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: 300, accountId: MAIN, isCustom: false },
  ],
  balances: [
    { key: 'savings', label: 'Savings', base: 500 },
    { key: 'tax_saved', label: 'Tax saved', base: 100 },
    { key: 'credit_card', label: 'Credit card remaining', base: 900 },
  ],
};

describe('calculateMonth', () => {
  it('matches the backend totals', () => {
    const totals = calculateMonth(month);
    expect(totals.incomePence).toBe(300000);
    expect(totals.outgoingPence).toBe(183000);
    expect(totals.remainingPence).toBe(117000);
    expect(totals.balancesFinalPence).toEqual({ savings: 70000, tax_saved: 18000, credit_card: 60000 });
  });

  it('splits money in and out per account', () => {
    const totals = calculateMonth(month);
    expect(accountTotals(totals, MAIN)).toEqual({
      incomePence: 300000,
      outgoingPence: 178000,
      transferInPence: 0,
      transferOutPence: 0,
      netPence: 122000,
    });
    expect(accountTotals(totals, CARD).outgoingPence).toBe(5000);
  });

  it('feeds Tax saved from the Tax expense, and not from a custom field called tax', () => {
    const taxOnly: MonthState = { ...month, entries: [{ ...month.entries[5], amount: 123.45 }], balances: [month.balances[1]] };
    expect(calculateMonth(taxOnly).balancesFinalPence['tax_saved']).toBe(10000 + 12345);
    const custom: MonthState = { ...taxOnly, entries: [{ ...taxOnly.entries[0], key: 'c_abc123', isCustom: true }] };
    expect(calculateMonth(custom).balancesFinalPence['tax_saved']).toBe(10000);
  });

  it('ignores blank and negative amounts', () => {
    const odd: MonthState = {
      ...month,
      entries: [
        { ...month.entries[0], amount: null as unknown as number },
        { ...month.entries[1], amount: -5 },
      ],
      balances: [],
    };
    const totals = calculateMonth(odd);
    expect(totals.incomePence).toBe(0);
    expect(totals.outgoingPence).toBe(0);
  });
});

describe('account funding', () => {
  const funded: MonthState = {
    ...month,
    accounts: [month.accounts[0], { ...month.accounts[1], fundedBy: MAIN }],
  };

  it('tops the funded account up by its own expenses and leaves month totals alone', () => {
    const totals = calculateMonth(funded);
    expect([totals.incomePence, totals.outgoingPence, totals.remainingPence]).toEqual([300000, 183000, 117000]);
    const card = accountTotals(totals, CARD);
    expect([card.outgoingPence, card.transferInPence, card.netPence]).toEqual([5000, 5000, 0]);
    expect(accountTotals(totals, MAIN).transferOutPence).toBe(5000);
  });

  it('makes the funding account net equal pocket money', () => {
    const totals = calculateMonth(funded);
    expect(accountTotals(totals, MAIN).netPence).toBe(totals.remainingPence);
  });

  it('sends the funding link in the payload', () => {
    expect(buildMonthPayload(funded).accounts[1].fundedByAccountId).toBe(MAIN);
  });
});

describe('negative balances', () => {
  it('keeps an overpaid card negative and carries it forward unclamped', () => {
    const overpaid: MonthState = { ...month, entries: [month.entries[6]], balances: [{ key: 'credit_card', label: 'Card', base: 0 }] };
    expect(calculateMonth(overpaid).balancesFinalPence['credit_card']).toBe(-30000);
    expect(buildMonthPayload({ ...overpaid, balances: [{ ...overpaid.balances[0], base: -300 }] }).balances[0].basePence).toBe(-30000);
  });
});

describe('buildMonthPayload', () => {
  it('sends pence and custom flags, and never a user id', () => {
    const payload = buildMonthPayload(month);
    expect(payload.month).toBe('2026-11-01');
    expect(payload.entries.find((e) => e.key === 'c_massage')).toEqual(
      jasmine.objectContaining({ amountPence: 5000, isCustom: true, accountId: CARD }),
    );
    expect(JSON.stringify(payload)).not.toContain('userId');
    expect(payload.clientTotals.remainingPence).toBe(117000);
  });
});
