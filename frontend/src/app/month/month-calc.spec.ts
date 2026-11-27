import { accountTotals, applyLayout, applyLayoutToLaterMonths, balanceDirection, calculateMonth, fillFromMonth, linkedBalance, shiftLaterMonths } from './month-calc';
import { buildMonthPayload } from './month-payload';
import { MonthState, createEmptyMonth } from './month.model';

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
    { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'groceries', label: 'Groceries', amount: 200, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'c_massage', label: 'Massage', amount: 50, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'savings', label: 'Savings', amount: 200, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'tax', label: 'Tax', amount: 80, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
    { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: 300, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
  ],
  balances: [
    { key: 'savings', label: 'Savings', base: 500, baseManual: false },
    { key: 'tax_saved', label: 'Tax saved', base: 100, baseManual: false },
    { key: 'credit_card', label: 'Credit card remaining', base: 900, baseManual: false },
    { key: 'mortgage', label: 'Mortgage remaining', base: 2000, baseManual: false },
  ],
};

describe('calculateMonth', () => {
  it('matches the backend totals', () => {
    const totals = calculateMonth(month);
    expect(totals.incomePence).toBe(300000);
    expect(totals.outgoingPence).toBe(183000);
    expect(totals.remainingPence).toBe(117000);
    expect(totals.balancesFinalPence).toEqual({ savings: 70000, tax_saved: 18000, credit_card: 60000, mortgage: 200000 });
    // Movements are signed: paying the card down is -30,000, and nothing touched the mortgage.
    expect(totals.balancesDeltaPence).toEqual({ savings: 20000, tax_saved: 8000, credit_card: -30000, mortgage: 0 });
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
    const custom: MonthState = { ...taxOnly, entries: [{ ...taxOnly.entries[0], key: 'c_abc123', isCustom: true, countsToward: null, countsTowardDirection: null }] };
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
      { kind: 'expense', key: 'c_card1', label: 'credit card', amount: payment, accountId: MAIN, isCustom: true, countsToward: 'credit_card', countsTowardDirection: null },
    ],
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base, baseManual: manual }],
  });

  it('a custom expense that counts toward the card reduces it', () => {
    const totals = calculateMonth(cardMonth(527, 202));
    expect(totals.balancesFinalPence['credit_card']).toBe(32500); // 527 - 202
    expect(totals.outgoingPence).toBe(20200); // still one ordinary expense, counted once
  });

  it('an income box can count toward a total, and a built-in key wins over a choice', () => {
    expect(linkedBalance({ kind: 'income', key: 'c_x', countsToward: 'savings', countsTowardDirection: null })).toBe('savings');
    expect(linkedBalance({ kind: 'expense', key: 'c_x', countsToward: null, countsTowardDirection: null })).toBeNull();
    expect(linkedBalance({ kind: 'expense', key: 'tax', countsToward: 'savings', countsTowardDirection: null })).toBe('tax_saved');
  });

  it('a total decides which way a line moves it, unless the line says so itself', () => {
    const line = (countsTowardDirection: 'add' | 'subtract' | null) => ({ kind: 'income' as const, key: 'c_x', countsToward: 'credit_card' as const, countsTowardDirection });
    expect(balanceDirection(line(null), 'credit_card')).toBe(-1); // a card is paid off
    expect(balanceDirection(line(null), 'savings')).toBe(1); //     savings grow
    expect(balanceDirection(line('add'), 'credit_card')).toBe(1);
    expect(balanceDirection(line('subtract'), 'savings')).toBe(-1);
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

describe('layout follows the user into every later month', () => {
  const SAVINGS = 'savings-account';
  /** November with the Savings and Credit card expenses moved off the main account. */
  const rearranged = (): MonthState => {
    const next = structuredClone(month);
    next.accounts.push({ id: SAVINGS, name: 'Savings', kind: 'savings', fundedBy: null });
    for (const e of next.entries) if (e.key === 'savings') e.accountId = SAVINGS;
    for (const e of next.entries) if (e.key === 'credit_card') e.accountId = CARD;
    return next;
  };

  it('moves a line to the same account in a later month, keeping that month\'s amount', () => {
    const december = structuredClone({ ...month, month: '2026-12' });
    december.entries.find((e) => e.key === 'savings')!.amount = 450;

    applyLayout(december, rearranged());

    const savings = december.entries.find((e) => e.key === 'savings')!;
    expect(savings.accountId).toBe(SAVINGS);
    expect(savings.amount).toBe(450); // December's own figure, not November's
    expect(december.entries.find((e) => e.key === 'credit_card')!.accountId).toBe(CARD);
    expect(december.accounts.map((a) => a.id)).toEqual([MAIN, CARD, SAVINGS]);
  });

  it('adds a line the later month never had, at zero, and drops one that is gone', () => {
    const source = structuredClone(month);
    source.entries = source.entries.filter((e) => e.key !== 'c_massage');
    source.entries.push({ kind: 'expense', key: 'c_dentist', label: 'Dentist', amount: 90, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null });

    const december = structuredClone({ ...month, month: '2026-12' });
    applyLayout(december, source);

    expect(december.entries.find((e) => e.key === 'c_massage')).toBeUndefined();
    expect(december.entries.find((e) => e.key === 'c_dentist')!.amount).toBe(0);
  });

  it('reaches every later month, not just the next one', () => {
    const december = structuredClone({ ...month, month: '2026-12' });
    const january = structuredClone({ ...month, month: '2027-01' });
    const february = structuredClone({ ...month, month: '2027-02' });

    applyLayoutToLaterMonths([february, december, january], rearranged()); // deliberately unordered

    for (const m of [december, january, february]) {
      expect(m.entries.find((e) => e.key === 'savings')!.accountId).toBe(SAVINGS);
      expect(m.accounts.some((a) => a.id === SAVINGS)).toBeTrue();
    }
  });

  it('dropping a line drops its amount, so the months after it start lower', () => {
    const source = structuredClone(month);
    source.entries = source.entries.filter((e) => e.key !== 'savings');

    // December pays 200 into savings and January starts from December's total.
    const december = structuredClone({ ...month, month: '2026-12' });
    const january = structuredClone({ ...month, month: '2027-01' });
    const januaryBase = january.balances.find((b) => b.key === 'savings')!.base;

    applyLayoutToLaterMonths([december, january], source);

    expect(december.entries.find((e) => e.key === 'savings')).toBeUndefined();
    expect(calculateMonth(december).balancesFinalPence['savings']).toBe(50000); // base only
    expect(january.balances.find((b) => b.key === 'savings')!.base).toBe(januaryBase - 200);
  });
});

describe('copy from previous month', () => {
  /** Last month, with a second income box and a custom expense the user added by hand. */
  const previous = (): MonthState => {
    const last = structuredClone({ ...month, month: '2026-10' });
    last.entries.push(
      { kind: 'income', key: 'c_freelance1', label: 'Freelance', amount: 640, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null },
      { kind: 'expense', key: 'c_dentist1', label: 'Dentist', amount: 90, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null },
    );
    return last;
  };

  /** This month as the app hands it over: the same lines, every expense at zero. */
  const emptied = (): MonthState => {
    const current = structuredClone(previous());
    current.month = '2026-11';
    for (const e of current.entries) if (e.kind === 'expense') e.amount = 0;
    return current;
  };

  it('copies the extra income boxes, not only the expenses', () => {
    const current = emptied();
    current.entries.find((e) => e.key === 'c_freelance1')!.amount = 0;

    fillFromMonth(current, previous());

    expect(current.entries.find((e) => e.key === 'c_freelance1')!.amount).toBe(640);
    expect(current.entries.find((e) => e.key === 'main_income')!.amount).toBe(3000);
    expect(current.entries.find((e) => e.key === 'rent')!.amount).toBe(1000);
    expect(current.entries.find((e) => e.key === 'c_dentist1')!.amount).toBe(90);
  });

  it('brings over a box this month does not have at all, with its label and account', () => {
    const current = emptied();
    current.entries = current.entries.filter((e) => !e.key.startsWith('c_'));

    fillFromMonth(current, previous());

    const freelance = current.entries.find((e) => e.key === 'c_freelance1')!;
    expect([freelance.kind, freelance.label, freelance.amount, freelance.isCustom]).toEqual(['income', 'Freelance', 640, true]);
    expect(current.entries.find((e) => e.key === 'c_dentist1')!.accountId).toBe(CARD);
  });

  it('adds an account last month used so a copied line has somewhere to sit', () => {
    const current = emptied();
    const last = previous();
    last.accounts.push({ id: 'savings-account', name: 'Savings', kind: 'savings', fundedBy: null });
    last.entries.find((e) => e.key === 'savings')!.accountId = 'savings-account';
    current.accounts = current.accounts.filter((a) => a.id !== 'savings-account');

    fillFromMonth(current, last);

    expect(current.accounts.some((a) => a.id === 'savings-account')).toBeTrue();
    expect(current.entries.find((e) => e.key === 'savings')!.accountId).toBe('savings-account');
  });

  it('keeps a line only this month has, and leaves the carried balances alone', () => {
    const current = emptied();
    current.entries.push({ kind: 'income', key: 'c_bonus1', label: 'Bonus', amount: 250, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null });
    current.balances = current.balances.map((b) => ({ ...b, base: 1234 }));

    fillFromMonth(current, previous());

    expect(current.entries.find((e) => e.key === 'c_bonus1')!.amount).toBe(250);
    expect(current.balances.map((b) => b.base)).toEqual([1234, 1234, 1234, 1234]);
  });
});

describe('income boxes that move a total', () => {
  const income = (key: string, amount: number, countsToward: 'credit_card' | 'savings' | null, countsTowardDirection: 'add' | 'subtract' | null) =>
    ({ kind: 'income' as const, key, label: key, amount, accountId: MAIN, isCustom: true, countsToward, countsTowardDirection });

  /** Only the card total, so the arithmetic is easy to read. Mirrors backend/tests/test_summary.py. */
  const withIncome = (...entries: ReturnType<typeof income>[]): MonthState => ({
    ...month,
    entries,
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base: 676, baseManual: false }],
  });

  it('takes a refund off the credit card, counted in and straight back out', () => {
    const totals = calculateMonth(withIncome(income('c_refunds', 195, 'credit_card', 'subtract')));
    expect(totals.balancesFinalPence['credit_card']).toBe(67600 - 19500);
    expect(totals.incomePence).toBe(19500);
    expect(totals.outgoingPence).toBe(19500);
    expect(totals.remainingPence).toBe(0);
  });

  it('leaves pocket money alone, where counting it once would spend it twice', () => {
    const plain = income('main_income', 3784, null, null);
    const earmarked = income('c_refunds', 195, 'credit_card', 'subtract');
    const withRent: MonthState = { ...withIncome(plain, earmarked) };
    withRent.entries = [...withRent.entries, { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null }];

    const totals = calculateMonth(withRent);
    expect(totals.incomePence).toBe(378400 + 19500);
    expect(totals.outgoingPence).toBe(100000 + 19500);
    expect(totals.remainingPence).toBe(278400); // the refund nets out

    // The account shows every pound that arrived, but cannot offer the refund up to move.
    const main = accountTotals(totals, MAIN);
    expect(main.incomePence).toBe(378400 + 19500);
    expect(main.outgoingPence).toBe(100000);
    expect(main.availablePence).toBe(278400);
  });

  it('does not inflate the top-up a funded account is sent', () => {
    // Revolut is funded by Barclays and pays 1,949 of its own expenses, while a 347 refund lands
    // in it earmarked for the card. Barclays must still send the full 1,949.
    const funded: MonthState = {
      ...month,
      accounts: [
        { id: MAIN, name: 'Barclays', kind: 'current', fundedBy: null },
        { id: CARD, name: 'Revolut', kind: 'current', fundedBy: MAIN },
      ],
      entries: [
        income('c_refunds', 347, 'credit_card', 'subtract'),
        { kind: 'expense', key: 'c_bits', label: 'Bits', amount: 1949, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null },
      ],
      balances: [{ key: 'credit_card', label: 'Credit card remaining', base: 676, baseManual: false }],
    };
    funded.entries[0] = { ...funded.entries[0], accountId: CARD };

    const revolut = accountTotals(calculateMonth(funded), CARD);
    expect(revolut.transferInPence).toBe(194900);
    expect(revolut.availablePence).toBe(0); // 34,700 in + 194,900 moved - 194,900 out - 34,700 spoken for
  });

  it('can add to the same total instead', () => {
    const totals = calculateMonth(withIncome(income('c_refunds', 195, 'credit_card', 'add')));
    expect(totals.balancesFinalPence['credit_card']).toBe(67600 + 19500);
  });

  it('falls back to the total\'s own direction when the box does not say', () => {
    expect(calculateMonth(withIncome(income('c_x', 195, 'credit_card', null))).balancesFinalPence['credit_card']).toBe(67600 - 19500);
  });

  it('leaves the totals alone when the box counts toward nothing', () => {
    expect(calculateMonth(withIncome(income('c_x', 195, null, null))).balancesFinalPence['credit_card']).toBe(67600);
  });

  it('adds up several boxes pointing at one total', () => {
    const totals = calculateMonth(
      withIncome(income('c_remaining', 150, 'credit_card', 'subtract'), income('c_refunds', 195, 'credit_card', 'subtract')),
    );
    expect(totals.balancesFinalPence['credit_card']).toBe(67600 - 15000 - 19500);
  });

  it('sends the direction to the server alongside the total', () => {
    const payload = buildMonthPayload(withIncome(income('c_refunds', 195, 'credit_card', 'subtract')));
    expect(payload.entries[0].meta).toEqual({ countsToward: 'credit_card', countsTowardDirection: 'subtract' });
  });
});

describe('the mortgage total', () => {
  const mortgageMonth = (payment: number): MonthState => ({
    ...month,
    entries: [{ kind: 'expense', key: 'c_mortgage', label: 'Mortgage', amount: payment, accountId: MAIN, isCustom: true, countsToward: 'mortgage', countsTowardDirection: null }],
    balances: [{ key: 'mortgage', label: 'Mortgage remaining', base: 250000, baseManual: false }],
  });

  it('is paid down by each mortgage expense, like the credit card', () => {
    const totals = calculateMonth(mortgageMonth(900));
    expect(totals.balancesDeltaPence['mortgage']).toBe(-90000);
    expect(totals.balancesFinalPence['mortgage']).toBe(25000000 - 90000);
    expect(totals.outgoingPence).toBe(90000); // still an ordinary expense, counted once
  });

  it('carries what is left into the months after it', () => {
    const november = mortgageMonth(900);
    const paidMore = mortgageMonth(1200); // 300 more off, so 300 less remaining
    const december = { ...mortgageMonth(0), month: '2026-12' };
    shiftLaterMonths([december], november, paidMore);
    expect(december.balances[0].base).toBe(250000 - 300);
  });

  it('a brand new month starts with the total in place', () => {
    expect(createEmptyMonth('2026-11').balances.map((b) => b.key)).toEqual(['savings', 'tax_saved', 'credit_card', 'mortgage']);
  });
});
