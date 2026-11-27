import { accountTotals, calculateMonth, linkedBalance, shiftLaterMonths } from './month-calc';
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
    { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null },
    { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null },
    { kind: 'expense', key: 'groceries', label: 'Groceries', amount: 200, accountId: MAIN, isCustom: false, countsToward: null },
    { kind: 'expense', key: 'c_massage', label: 'Massage', amount: 50, accountId: CARD, isCustom: true, countsToward: null },
    { kind: 'expense', key: 'savings', label: 'Savings', amount: 200, accountId: MAIN, isCustom: false, countsToward: null },
    { kind: 'expense', key: 'tax', label: 'Tax', amount: 80, accountId: MAIN, isCustom: false, countsToward: null },
    { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: 300, accountId: MAIN, isCustom: false, countsToward: null },
  ],
  balances: [
    { key: 'savings', label: 'Savings', base: 500, baseManual: false },
    { key: 'tax_saved', label: 'Tax saved', base: 100, baseManual: false },
    { key: 'credit_card', label: 'Credit card remaining', base: 900, baseManual: false },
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
      availablePence: 122000,
    });
    expect(accountTotals(totals, CARD).outgoingPence).toBe(5000);
  });

  it('feeds Tax saved from the Tax expense, and not from a custom field called tax', () => {
    const taxOnly: MonthState = { ...month, entries: [{ ...month.entries[5], amount: 123.45 }], balances: [month.balances[1]] };
    expect(calculateMonth(taxOnly).balancesFinalPence['tax_saved']).toBe(10000 + 12345);
    const custom: MonthState = { ...taxOnly, entries: [{ ...taxOnly.entries[0], key: 'c_abc123', isCustom: true, countsToward: null }] };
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
    expect([card.outgoingPence, card.transferInPence, card.availablePence]).toEqual([5000, 5000, 0]);
  });

  it('leaves the funding account with exactly the pocket money once the transfer is made', () => {
    const totals = calculateMonth(funded);
    const leftAfterTransfer = accountTotals(totals, MAIN).availablePence - accountTotals(totals, CARD).transferInPence;
    expect(leftAfterTransfer).toBe(totals.remainingPence);
  });

  it('shows what is left to move: income minus the account\'s own expenses', () => {
    const totals = calculateMonth(funded);
    expect(accountTotals(totals, MAIN).availablePence).toBe(122000);
    expect(accountTotals(totals, CARD).availablePence).toBe(0);
  });

  it('sends the funding link in the payload', () => {
    expect(buildMonthPayload(funded).accounts[1].fundedByAccountId).toBe(MAIN);
  });
});

describe('negative balances', () => {
  it('keeps an overpaid card negative and carries it forward unclamped', () => {
    const overpaid: MonthState = { ...month, entries: [month.entries[6]], balances: [{ key: 'credit_card', label: 'Card', base: 0, baseManual: false }] };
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

describe('shiftLaterMonths', () => {
  const withSavings = (monthKey: string, base: number, savings: number): MonthState => ({
    ...month,
    month: monthKey,
    entries: month.entries.map((e) => (e.key === 'savings' ? { ...e, amount: savings } : e)),
    balances: month.balances.map((b) => (b.key === 'savings' ? { ...b, base } : { ...b })),
  });

  it('moves later starting balances by the change in the edited month\'s total', () => {
    const before = withSavings('2026-12', 700, 170); // total 870
    const after = withSavings('2026-12', 700, 200); //  total 900  (+30)
    const jan = withSavings('2027-01', 870, 100);
    const feb = withSavings('2027-02', 970, 0);
    shiftLaterMonths([jan, feb], before, after);
    expect(jan.balances[0].base).toBe(900);
    expect(feb.balances[0].base).toBe(1000);
  });

  it('keeps a hand-set starting balance and does nothing when the total did not change', () => {
    const handSet = withSavings('2027-01', 1234.56, 0);
    shiftLaterMonths([handSet], withSavings('2026-12', 700, 170), withSavings('2026-12', 700, 200));
    expect(handSet.balances[0].base).toBe(1264.56);

    const same = withSavings('2027-01', 870, 0);
    shiftLaterMonths([same], withSavings('2026-12', 700, 170), withSavings('2026-12', 700, 170));
    expect(same.balances[0].base).toBe(870);
  });

  it('shifts a reducing balance (credit card) the opposite way to the payment', () => {
    const before = { ...month, month: '2026-12' };
    const after: MonthState = {
      ...before,
      entries: before.entries.map((e) => (e.key === 'credit_card' ? { ...e, amount: 400 } : e)),
    }; // payment +100, so the card total is 100 lower
    const jan = { ...month, month: '2027-01', balances: month.balances.map((b) => ({ ...b })) };
    const cardBase = jan.balances.find((b) => b.key === 'credit_card')!.base;
    shiftLaterMonths([jan], before, after);
    expect(jan.balances.find((b) => b.key === 'credit_card')!.base).toBe(cardBase - 100);
  });
});

describe('counts toward and typed starting balances', () => {
  const cardMonth = (base: number, payment: number, manual = false): MonthState => ({
    ...month,
    entries: [
      { kind: 'expense', key: 'c_card1', label: 'credit card', amount: payment, accountId: MAIN, isCustom: true, countsToward: 'credit_card' },
    ],
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base, baseManual: manual }],
  });

  it('a custom expense that counts toward the card reduces it', () => {
    const totals = calculateMonth(cardMonth(527, 202));
    expect(totals.balancesFinalPence['credit_card']).toBe(32500); // 527 - 202
    expect(totals.outgoingPence).toBe(20200); // still one ordinary expense, counted once
  });

  it('only expenses can count toward a total, and a built-in key wins over a choice', () => {
    expect(linkedBalance({ kind: 'income', key: 'c_x', countsToward: 'savings' })).toBeNull();
    expect(linkedBalance({ kind: 'expense', key: 'c_x', countsToward: null })).toBeNull();
    expect(linkedBalance({ kind: 'expense', key: 'tax', countsToward: 'savings' })).toBe('tax_saved');
  });

  it('a customised payload carries the link and the typed-start flag', () => {
    const payload = buildMonthPayload(cardMonth(527, 202, true));
    expect(payload.entries[0].meta).toEqual({ countsToward: 'credit_card' });
    expect(payload.balances[0]).toEqual(jasmine.objectContaining({ basePence: 52700, baseIsManual: true }));
  });

  it('a shift stops at a month whose start was typed', () => {
    const before = cardMonth(500, 100); // final 400
    const after = cardMonth(500, 300); //  final 200  (-200)
    const dec = { ...cardMonth(400, 0), month: '2026-12' }; //      follows Nov
    const jan = { ...cardMonth(700, 0, true), month: '2027-01' }; // typed
    const feb = { ...cardMonth(700, 0), month: '2027-02' }; //      follows Jan
    shiftLaterMonths([feb, jan, dec], before, after); // deliberately unordered
    expect(dec.balances[0].base).toBe(200);
    expect(jan.balances[0].base).toBe(700);
    expect(feb.balances[0].base).toBe(700);
  });
});
