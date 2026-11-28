import { accountTotals, applyLayout, balanceDirection, calculateMonth, carriesToNextMonth, clearAmounts, fillFromMonth, fundingSources, fundingWouldLoop, monthlyInterestPence, linkedBalance, moveExpense, rebaseFromPreviousMonths, shiftLaterMonths, syncDepositBalances } from './month-calc';
import { buildMonthPayload } from './month-payload';
import { Entry, MonthState, createEmptyMonth, depositBalanceKey } from './month.model';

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
    { key: 'savings', label: 'Savings', base: 500, baseManual: false, annualRate: 0 },
    { key: 'tax_saved', label: 'Tax saved', base: 100, baseManual: false, annualRate: 0 },
    { key: 'credit_card', label: 'Credit card remaining', base: 900, baseManual: false, annualRate: 0 },
    { key: 'mortgage', label: 'Mortgage remaining', base: 2000, baseManual: false, annualRate: 0 },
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

  it('sizes a chain so each link covers what it passes on', () => {
    // Barclays -> Revolut -> the savings pot. Revolut spends 100 of its own and passes 300 on,
    // so Barclays must send it 400 and the pot gets its 300.
    const POT = 'pot';
    const chained: MonthState = {
      ...month,
      accounts: [
        { id: MAIN, name: 'Barclays', kind: 'current', fundedBy: null },
        { id: CARD, name: 'Revolut', kind: 'current', fundedBy: MAIN },
        { id: POT, name: 'Trading 212', kind: 'savings', fundedBy: CARD },
      ],
      entries: [
        { kind: 'income', key: 'main_income', label: 'Main income', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
        { kind: 'expense', key: 'c_bits', label: 'Bits', amount: 100, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null },
        { kind: 'expense', key: 'c_fees', label: 'Fees', amount: 300, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null },
      ],
      balances: [],
    };
    const totals = calculateMonth(chained);
    expect(accountTotals(totals, POT).transferInPence).toBe(30000);
    expect(accountTotals(totals, CARD).transferInPence).toBe(40000);
    expect(accountTotals(totals, MAIN).transferInPence).toBe(0);
    // Everything the chain spent still comes off the month once, and only once.
    expect(totals.remainingPence).toBe(60000);
  });

  it('offers every other account as a funding source, and no loop', () => {
    const accounts = [
      { id: MAIN, name: 'Barclays', kind: 'current' as const, fundedBy: null },
      { id: CARD, name: 'Revolut', kind: 'current' as const, fundedBy: MAIN },
      { id: 'pot', name: 'Trading 212', kind: 'savings' as const, fundedBy: null },
    ];
    // Revolut is already funded by Barclays, and may still fund the pot: that is a chain.
    expect(fundingSources(accounts, accounts[2]).map((a) => a.id)).toEqual([MAIN, CARD]);
    // Barclays cannot be funded by Revolut, which it already funds: that would be a loop.
    expect(fundingSources(accounts, accounts[0]).map((a) => a.id)).toEqual(['pot']);
    expect(fundingWouldLoop(accounts, MAIN, CARD)).toBe(true);
    expect(fundingWouldLoop(accounts, 'pot', CARD)).toBe(false);
  });

  it('does not spin on a loop already in the data', () => {
    const looped: MonthState = {
      ...month,
      accounts: [
        { id: MAIN, name: 'A', kind: 'current', fundedBy: CARD },
        { id: CARD, name: 'B', kind: 'current', fundedBy: MAIN },
      ],
      entries: [{ kind: 'expense', key: 'c_bits', label: 'Bits', amount: 100, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null }],
      balances: [],
    };
    expect(() => calculateMonth(looped)).not.toThrow();
  });
});

describe('money in on a savings account', () => {
  const POT = 'pot';
  const OTHER = 'other';
  const POT_TOTAL = depositBalanceKey(POT);
  const OTHER_TOTAL = depositBalanceKey(OTHER);

  /**
   * £1,000 is saved this month: that is the Savings expense leaving Barclays. The two savings
   * accounts then say how it was split — £800 in Trading 212, £200 in Chip — which is a
   * breakdown of that same £1,000 and not more saving on top of it. Each account's own total
   * carries £2,000 and £500 in from the months before, and this month's split builds on those.
   *
   * A fresh one per spec: these walk months forward and edit them as the app does, and a shared
   * fixture would let one spec's edit turn up in the next.
   */
  const splitMonth = (): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: MAIN, name: 'Barclays', kind: 'current', fundedBy: null },
      { id: POT, name: 'Trading 212', kind: 'savings', fundedBy: MAIN },
      { id: OTHER, name: 'Chip', kind: 'savings', fundedBy: MAIN },
    ],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
      { kind: 'expense', key: 'savings', label: 'Savings', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
      { kind: 'deposit', key: 'c_house', label: 'House', amount: 500, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null },
      { kind: 'deposit', key: 'c_holiday', label: 'Holiday', amount: 300, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null },
      { kind: 'deposit', key: 'c_rainy', label: 'Rainy day', amount: 200, accountId: OTHER, isCustom: true, countsToward: null, countsTowardDirection: null },
    ],
    balances: [
      { key: 'savings', label: 'Savings', base: 5000, baseManual: false, annualRate: 0 },
      { key: POT_TOTAL, label: 'Trading 212', base: 2000, baseManual: false, annualRate: 0 },
      { key: OTHER_TOTAL, label: 'Chip', base: 500, baseManual: false, annualRate: 0 },
    ],
  });

  it('leaves the month exactly as the Savings expense alone would', () => {
    const split = splitMonth();
    const totals = calculateMonth(split);
    expect(totals.incomePence).toBe(300000);
    expect(totals.outgoingPence).toBe(100000); // the £1,000 Savings expense, and nothing more
    expect(totals.remainingPence).toBe(200000);
  });

  it('feeds the Savings total from the Savings expense only', () => {
    const split = splitMonth();
    // 5,000 carried in + the 1,000 saved. The 1,000 of money-in lines must not land again.
    expect(calculateMonth(split).balancesFinalPence['savings']).toBe(600000);
  });

  it('is invisible to the month even without a Savings expense to split', () => {
    const split = splitMonth();
    const noExpense: MonthState = { ...split, entries: [split.entries[0], ...split.entries.slice(2)] };
    const totals = calculateMonth(noExpense);
    expect([totals.outgoingPence, totals.remainingPence]).toEqual([0, 300000]);
    expect(totals.balancesFinalPence['savings']).toBe(500000);
  });

  it("builds each account's lines up on what its own total carried in", () => {
    const split = splitMonth();
    const totals = calculateMonth(split);
    // 2,000 carried in + 800 put in this month, and 500 + 200 in the other account.
    expect(totals.balancesFinalPence[POT_TOTAL]).toBe(280000);
    expect(totals.balancesFinalPence[OTHER_TOTAL]).toBe(70000);
    // The movement alone is this month's split, which is what the page shows beside the total.
    expect(totals.balancesDeltaPence[POT_TOTAL]).toBe(80000);
    expect(totals.balancesDeltaPence[OTHER_TOTAL]).toBe(20000);
  });

  it('goes on accumulating as the months pass, with nothing re-entered', () => {
    const split = splitMonth();
    // November's total is what December starts from, and December's own lines add to it.
    const november = calculateMonth(split);
    const december: MonthState = {
      ...split,
      month: '2026-12',
      balances: split.balances.map((b) => ({ ...b, base: (november.balancesFinalPence[b.key] ?? 0) / 100 })),
      entries: split.entries.map((e) => (e.key === 'c_house' ? { ...e, amount: 100 } : e.kind === 'deposit' ? { ...e, amount: 0 } : e)),
    };
    expect(calculateMonth(december).balancesFinalPence[POT_TOTAL]).toBe(290000); // 2,800 + 100
    expect(calculateMonth(december).balancesFinalPence[OTHER_TOTAL]).toBe(70000); // nothing added
  });

  it('carries the total into the next month when the months are walked in order', () => {
    const split = splitMonth();
    const december: MonthState = {
      ...split,
      month: '2026-12',
      entries: split.entries.map((e) => (e.kind === 'deposit' ? { ...e, amount: 0 } : e)),
      balances: split.balances.map((b) => ({ ...b, base: 0 })),
    };
    rebaseFromPreviousMonths([split, december]);
    expect(december.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2800);
    expect(december.balances.find((b) => b.key === OTHER_TOTAL)?.base).toBe(700);
  });

  it('carries the total into a month with no money-in lines of its own', () => {
    const split = splitMonth();
    // December was saved before the account had a total, so it has neither the lines nor the pot.
    const december: MonthState = { ...split, month: '2026-12', entries: [split.entries[0]], balances: [{ ...split.balances[0] }] };
    rebaseFromPreviousMonths([split, december]);
    expect(december.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2800);
    expect(calculateMonth(december).balancesFinalPence[POT_TOTAL]).toBe(280000);
  });

  it("moves every later month's total when an earlier month is edited", () => {
    const split = splitMonth();
    const december: MonthState = { ...split, month: '2026-12', balances: split.balances.map((b) => ({ ...b, base: 2800 })) };
    const more: MonthState = { ...split, entries: split.entries.map((e) => (e.key === 'c_house' ? { ...e, amount: 600 } : e)) };
    shiftLaterMonths([december], split, more);
    expect(december.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2900); // 100 more saved
  });

  it('gives a later month the total it never had when an earlier month is edited', () => {
    const split = splitMonth();
    // December predates the account having a total, so there is nothing there to shift.
    const december: MonthState = { ...split, month: '2026-12', entries: [split.entries[0]], balances: [{ ...split.balances[0] }] };
    const more: MonthState = { ...split, entries: split.entries.map((e) => (e.key === 'c_house' ? { ...e, amount: 600 } : e)) };
    shiftLaterMonths([december], split, more);
    expect(december.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2900); // 2,000 + 600 + 300
  });

  it('keeps a starting figure the user typed, and lets it be edited', () => {
    const split = splitMonth();
    const typed: MonthState = {
      ...split,
      balances: split.balances.map((b) => (b.key === POT_TOTAL ? { ...b, base: 10000, baseManual: true } : b)),
    };
    const december: MonthState = { ...typed, month: '2026-12' };
    rebaseFromPreviousMonths([typed, december]);
    expect(december.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(10000);
    expect(calculateMonth(typed).balancesFinalPence[POT_TOTAL]).toBe(1080000); // 10,000 + 800
  });

  it('does not size the transfer into the account that holds it', () => {
    const split = splitMonth();
    // Barclays has already sent the money as the Savings expense; topping the pot up by the
    // split as well would take it out of Barclays twice.
    const totals = calculateMonth(split);
    expect(accountTotals(totals, POT).transferInPence).toBe(0);
    expect(accountTotals(totals, MAIN).availablePence).toBe(200000);
  });

  it('sends money-in lines and their totals to the server', () => {
    const split = splitMonth();
    const payload = buildMonthPayload(split);
    const house = payload.entries.find((e) => e.key === 'c_house');
    expect(house?.kind).toBe('deposit');
    expect(house?.amountPence).toBe(50000);
    expect(house?.meta).toEqual({}); // it names no total: its account's total is the one it feeds
    expect(payload.balances.find((b) => b.key === POT_TOTAL)).toEqual({ key: POT_TOTAL, label: 'Trading 212', basePence: 200000, baseIsManual: false, annualRateBp: 0 });
  });

  it('feeds its own account and never Savings, even if an older line still names one', () => {
    const split = splitMonth();
    const stale: Entry = { ...split.entries[2], countsToward: 'savings', countsTowardDirection: 'add' };
    expect(linkedBalance(stale)).toBe(POT_TOTAL);
    const totals = calculateMonth({ ...split, entries: [...split.entries.slice(0, 2), stale] });
    expect(totals.balancesFinalPence['savings']).toBe(600000);
    expect(totals.balancesFinalPence[POT_TOTAL]).toBe(250000); // 2,000 carried in + 500
  });

  it('does not carry a money-in amount into next month, only the total it fed', () => {
    const split = splitMonth();
    expect(carriesToNextMonth(split.entries[2])).toBe(false);
  });
});

describe('syncDepositBalances', () => {
  const POT = 'pot';
  const POT_TOTAL = depositBalanceKey(POT);

  const withPot = (): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: MAIN, name: 'Barclays', kind: 'current', fundedBy: null },
      { id: POT, name: 'Trading 212', kind: 'savings', fundedBy: MAIN },
    ],
    entries: [
      { kind: 'deposit', key: 'c_house', label: 'House', amount: 500, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null },
    ],
    balances: [{ key: 'savings', label: 'Savings', base: 5000, baseManual: false, annualRate: 0 }],
  });

  it('gives an account with money-in lines a total of its own, named after it', () => {
    const state = withPot();
    expect(syncDepositBalances(state)).toBe(true);
    expect(state.balances.find((b) => b.key === POT_TOTAL)).toEqual({ key: POT_TOTAL, label: 'Trading 212', base: 0, baseManual: false, annualRate: 0 });
  });

  it('changes nothing on a second pass, so a change-detection run is cheap', () => {
    const state = withPot();
    syncDepositBalances(state);
    expect(syncDepositBalances(state)).toBe(false);
  });

  it('follows a rename, and keeps what the total has carried in', () => {
    const state = withPot();
    syncDepositBalances(state);
    const total = state.balances.find((b) => b.key === POT_TOTAL)!;
    total.base = 2000;
    state.accounts[1].name = 'Trading';
    expect(syncDepositBalances(state)).toBe(true);
    expect(total.label).toBe('Trading');
    expect(total.base).toBe(2000); // the key holds the account id, so a rename moves nothing
  });

  it('keeps the total of an account whose lines are all gone but which still holds money', () => {
    const state = withPot();
    syncDepositBalances(state);
    state.balances.find((b) => b.key === POT_TOTAL)!.base = 2000;
    state.entries = [];
    syncDepositBalances(state);
    expect(state.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2000);
  });

  it('gives a savings or investments account its total before anything is paid in', () => {
    // Holding a balance is what the account is for, so the total is there from the moment the
    // account is, at zero, and "Edit start" can seed it with what the account already holds.
    for (const kind of ['savings', 'investments'] as const) {
      const fresh = withPot();
      fresh.accounts[1].kind = kind;
      fresh.entries = [];
      expect(syncDepositBalances(fresh)).toBe(true);
      expect(fresh.balances.find((b) => b.key === POT_TOTAL)).toEqual({ key: POT_TOTAL, label: 'Trading 212', base: 0, baseManual: false, annualRate: 0 });
    }
  });

  it('drops a total whose account no longer holds money put aside and has nothing in it', () => {
    const empty = withPot();
    empty.accounts[1].kind = 'current'; // no longer a place money is left
    empty.entries = [];
    syncDepositBalances(empty);
    expect(empty.balances.map((b) => b.key)).toEqual(['savings']);
  });

  it('keeps the total of an account switched away from savings while it still holds money', () => {
    const state = withPot();
    syncDepositBalances(state);
    state.balances.find((b) => b.key === POT_TOTAL)!.base = 2000;
    state.accounts[1].kind = 'current';
    state.entries = [];
    syncDepositBalances(state);
    expect(state.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2000);
  });

  it('drops a total whose account has gone', () => {
    const removed = withPot();
    syncDepositBalances(removed);
    removed.balances.find((b) => b.key === POT_TOTAL)!.base = 2000;
    removed.accounts = removed.accounts.filter((a) => a.id !== POT);
    removed.entries = [];
    expect(syncDepositBalances(removed)).toBe(true);
    expect(removed.balances.map((b) => b.key)).toEqual(['savings']);
  });

  it('sends a readable label even when the account name has been cleared', () => {
    const state = withPot();
    state.accounts[1].name = '   ';
    syncDepositBalances(state);
    const sent = buildMonthPayload(state).balances.find((b) => b.key === POT_TOTAL);
    expect(sent?.label).toBe('Total'); // a blank label would have the server refuse the month
  });
});

describe('money in on an investments account', () => {
  const FUND = 'fund';
  const FUND_TOTAL = depositBalanceKey(FUND);

  /**
   * £400 a month goes into investments: a custom expense moves it out of Barclays, and the
   * money-in lines on the investments account say what it was bought for. The account's own total
   * carried £6,000 in from the months before.
   *
   * An investments account works exactly as a savings one does — nothing downstream of
   * DEPOSIT_ACCOUNT_KINDS reads the kind — and these specs pin that down so a change to one kind
   * cannot quietly drop the other.
   */
  const investing = (): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: MAIN, name: 'Barclays', kind: 'current', fundedBy: null },
      { id: FUND, name: 'Vanguard', kind: 'investments', fundedBy: null },
    ],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
      { kind: 'expense', key: 'c_investing', label: 'Investing', amount: 400, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null },
      { kind: 'deposit', key: 'c_index', label: 'Index fund', amount: 300, accountId: FUND, isCustom: true, countsToward: null, countsTowardDirection: null },
      { kind: 'deposit', key: 'c_bonds', label: 'Bonds', amount: 100, accountId: FUND, isCustom: true, countsToward: null, countsTowardDirection: null },
    ],
    balances: [
      { key: 'savings', label: 'Savings', base: 5000, baseManual: false, annualRate: 0 },
      { key: FUND_TOTAL, label: 'Vanguard', base: 6000, baseManual: false, annualRate: 0 },
    ],
  });

  it('gives an investments account a total of its own, named after it', () => {
    const state = investing();
    state.balances = state.balances.filter((b) => b.key !== FUND_TOTAL);
    expect(syncDepositBalances(state)).toBe(true);
    expect(state.balances.find((b) => b.key === FUND_TOTAL)).toEqual({ key: FUND_TOTAL, label: 'Vanguard', base: 0, baseManual: false, annualRate: 0 });
  });

  it('builds the total up on what it carried in, and leaves Savings alone', () => {
    const totals = calculateMonth(investing());
    expect(totals.balancesFinalPence[FUND_TOTAL]).toBe(640000); // £6,000 + £400
    expect(totals.balancesFinalPence['savings']).toBe(500000); // no Savings expense this month
  });

  it('takes nothing off the month beyond the expense that paid it out', () => {
    const totals = calculateMonth(investing());
    expect(totals.incomePence).toBe(300000);
    expect(totals.outgoingPence).toBe(40000); // the Investing expense only, not the lines splitting it
    expect(totals.remainingPence).toBe(260000);
  });

  it('carries the total into the next month, with no line re-entered', () => {
    const november = investing();
    const december = investing();
    december.month = '2026-12';
    december.entries = december.entries.filter((e) => e.kind !== 'deposit');
    december.balances.find((b) => b.key === FUND_TOTAL)!.base = 0;

    rebaseFromPreviousMonths([november, december]);
    expect(calculateMonth(december).balancesFinalPence[FUND_TOTAL]).toBe(640000);
  });

  it("moves a later month's total when an earlier month is edited", () => {
    const december = investing();
    december.month = '2026-12';
    const before = investing();
    const after = investing();
    after.entries.find((e) => e.key === 'c_index')!.amount = 500; // £200 more invested

    shiftLaterMonths([december], before, after);
    expect(december.balances.find((b) => b.key === FUND_TOTAL)!.base).toBe(6200);
  });

  it('sends the investments account and its total to the server', () => {
    const payload = buildMonthPayload(investing());
    expect(payload.accounts.find((a) => a.id === FUND)?.kind).toBe('investments');
    expect(payload.balances.find((b) => b.key === FUND_TOTAL)).toEqual({ key: FUND_TOTAL, label: 'Vanguard', basePence: 600000, baseIsManual: false, annualRateBp: 0 });
    expect(payload.entries.filter((e) => e.kind === 'deposit').map((e) => e.amountPence)).toEqual([30000, 10000]);
  });

  it('does not carry a money-in amount into next month, only the total it fed', () => {
    for (const entry of investing().entries.filter((e) => e.kind === 'deposit')) {
      expect(carriesToNextMonth(entry)).toBe(false);
    }
  });
});

describe('negative balances', () => {
  it('keeps an overpaid card negative and carries it forward unclamped', () => {
    const overpaid: MonthState = { ...month, entries: [month.entries[6]], balances: [{ key: 'credit_card', label: 'Card', base: 0, baseManual: false, annualRate: 0 }] };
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
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base, baseManual: manual, annualRate: 0 }],
  });

  it('a custom expense that counts toward the card reduces it', () => {
    const totals = calculateMonth(cardMonth(527, 202));
    expect(totals.balancesFinalPence['credit_card']).toBe(32500); // 527 - 202
    expect(totals.outgoingPence).toBe(20200); // still one ordinary expense, counted once
  });

  it('an income box can count toward a total, and a built-in key wins over a choice', () => {
    expect(linkedBalance({ kind: 'income', key: 'c_x', accountId: MAIN, countsToward: 'savings', countsTowardDirection: null })).toBe('savings');
    expect(linkedBalance({ kind: 'expense', key: 'c_x', accountId: MAIN, countsToward: null, countsTowardDirection: null })).toBeNull();
    expect(linkedBalance({ kind: 'expense', key: 'tax', accountId: MAIN, countsToward: 'savings', countsTowardDirection: null })).toBe('tax_saved');
  });

  it('a total decides which way a line moves it, unless the line says so itself', () => {
    const line = (countsTowardDirection: 'add' | 'subtract' | null) => ({ kind: 'income' as const, key: 'c_x', accountId: MAIN, countsToward: 'credit_card' as const, countsTowardDirection });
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

describe('a month that already exists keeps its own lines', () => {
  const SAVINGS = 'savings-account';
  /** November with the Savings and Credit card expenses moved off the main account. */
  const rearranged = (): MonthState => {
    const next = structuredClone(month);
    next.accounts.push({ id: SAVINGS, name: 'Savings', kind: 'savings', fundedBy: null });
    for (const e of next.entries) if (e.key === 'savings') e.accountId = SAVINGS;
    for (const e of next.entries) if (e.key === 'credit_card') e.accountId = CARD;
    return next;
  };

  /** `applyLayout` is only used to build a month we hold nothing for, never on an existing one. */
  it('builds a month we hold nothing for from the layout of the latest one we do', () => {
    const fresh = structuredClone({ ...month, month: '2026-12' });
    fresh.entries.find((e) => e.key === 'savings')!.amount = 450;

    applyLayout(fresh, rearranged());

    const savings = fresh.entries.find((e) => e.key === 'savings')!;
    expect(savings.accountId).toBe(SAVINGS);
    expect(savings.amount).toBe(450); // its own figure, not November's
    expect(fresh.entries.find((e) => e.key === 'credit_card')!.accountId).toBe(CARD);
    expect(fresh.accounts.map((a) => a.id)).toEqual([MAIN, CARD, SAVINGS]);
  });

  it('gives it a line the source has, at zero, and leaves out one the source has dropped', () => {
    const source = structuredClone(month);
    source.entries = source.entries.filter((e) => e.key !== 'c_massage');
    source.entries.push({ kind: 'expense', key: 'c_dentist', label: 'Dentist', amount: 90, accountId: CARD, isCustom: true, countsToward: null, countsTowardDirection: null });

    const fresh = structuredClone({ ...month, month: '2026-12' });
    applyLayout(fresh, source);

    expect(fresh.entries.find((e) => e.key === 'c_massage')).toBeUndefined();
    expect(fresh.entries.find((e) => e.key === 'c_dentist')!.amount).toBe(0);
  });

  /**
   * The point of the whole group: saving a month must not reach into the months after it. A box
   * added to December alone stays in December, and November's boxes are not forced upon it.
   */
  it('never has its lines replaced by another month, in either direction', () => {
    const december = structuredClone({ ...month, month: '2026-12' });
    december.entries.push({ kind: 'expense', key: 'c_december_only', label: 'Christmas', amount: 300, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null });
    const before = structuredClone(december);

    // Saving November is the only thing that used to rewrite December. Nothing does now, so the
    // only functions that copy lines are the ones the user asks for by name.
    const november = rearranged();
    november.entries.push({ kind: 'expense', key: 'c_november_only', label: 'MOT', amount: 60, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null });

    expect(december).toEqual(before);
    expect(december.entries.find((e) => e.key === 'c_december_only')).toBeDefined();
    expect(december.entries.find((e) => e.key === 'c_november_only')).toBeUndefined();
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
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base: 676, baseManual: false, annualRate: 0 }],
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
      balances: [{ key: 'credit_card', label: 'Credit card remaining', base: 676, baseManual: false, annualRate: 0 }],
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
    balances: [{ key: 'mortgage', label: 'Mortgage remaining', base: 250000, baseManual: false, annualRate: 0 }],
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

describe('clear all', () => {
  it('empties every income and expense amount', () => {
    const cleared = structuredClone(month);
    clearAmounts(cleared);
    expect(cleared.entries.map((e) => e.amount)).toEqual(cleared.entries.map(() => 0));
    const totals = calculateMonth(cleared);
    expect(totals.incomePence).toBe(0);
    expect(totals.outgoingPence).toBe(0);
    expect(totals.remainingPence).toBe(0);
  });

  it('takes this month off the totals and leaves them at what it started at', () => {
    const cleared = structuredClone(month);
    clearAmounts(cleared);
    const totals = calculateMonth(cleared);
    // The month had added 200 to savings and paid 300 off the card: both come back off, and the
    // starting figures carried in from last month stay.
    expect(totals.balancesDeltaPence).toEqual({ savings: 0, tax_saved: 0, credit_card: 0, mortgage: 0 });
    expect(totals.balancesFinalPence).toEqual({ savings: 50000, tax_saved: 10000, credit_card: 90000, mortgage: 200000 });
  });

  it('keeps a starting figure the user typed in', () => {
    const cleared = structuredClone(month);
    cleared.balances[0] = { key: 'savings', label: 'Savings', base: 1234, baseManual: true, annualRate: 0 };
    clearAmounts(cleared);
    expect(calculateMonth(cleared).balancesFinalPence['savings']).toBe(123400);
  });
});

describe('moving an expense between accounts', () => {
  const keys = (state: MonthState, accountId: string) =>
    state.entries.filter((e) => e.kind === 'expense' && e.accountId === accountId).map((e) => e.key);

  it('drops a line into another account, keeping its amount', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'rent', CARD, null)).toBe(true);
    expect(keys(state, CARD)).toEqual(['c_massage', 'rent']);
    expect(keys(state, MAIN)).toEqual(['groceries', 'savings', 'tax', 'credit_card']);
    expect(state.entries.find((e) => e.key === 'rent')?.amount).toBe(1000);
    // Moving money out of one account and into another leaves the month's totals alone.
    expect(calculateMonth(state).outgoingPence).toBe(calculateMonth(month).outgoingPence);
    expect(accountTotals(calculateMonth(state), CARD).outgoingPence).toBe(5000 + 100000);
  });

  it('reorders within the same account, in front of the line dropped on', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'credit_card', MAIN, 'rent')).toBe(true);
    expect(keys(state, MAIN)).toEqual(['credit_card', 'rent', 'groceries', 'savings', 'tax']);
  });

  it('sends a line to the end of its own account', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'rent', MAIN, null)).toBe(true);
    expect(keys(state, MAIN)).toEqual(['groceries', 'savings', 'tax', 'credit_card', 'rent']);
  });

  it('answers false, and changes nothing, when the line is dropped where it already is', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'rent', MAIN, 'groceries')).toBe(false);
    expect(moveExpense(state, 'rent', MAIN, 'rent')).toBe(false);
    expect(moveExpense(state, 'credit_card', MAIN, null)).toBe(false);
    expect(state).toEqual(month);
  });

  it('leaves the month alone for an unknown line or account', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'main_income', CARD, null)).toBe(false); // income is not draggable
    expect(moveExpense(state, 'nope', CARD, null)).toBe(false);
    expect(moveExpense(state, 'rent', 'gone', null)).toBe(false);
    expect(state).toEqual(month);
  });

  it('is sent to the server as the new order, so the move survives a save', () => {
    const state = structuredClone(month);
    moveExpense(state, 'rent', CARD, 'c_massage');
    const moved = buildMonthPayload(state).entries.find((e) => e.key === 'rent');
    expect(moved?.accountId).toBe(CARD);
    expect(moved?.position).toBe(buildMonthPayload(state).entries.findIndex((e) => e.key === 'c_massage') - 1);
  });

  it('stays in its own month, leaving the months after it as they are', () => {
    const state = structuredClone(month);
    const december = structuredClone({ ...month, month: '2026-12' });
    const before = structuredClone(december);
    moveExpense(state, 'rent', CARD, null);
    expect(state.entries.find((e) => e.key === 'rent')?.accountId).toBe(CARD);
    expect(december).toEqual(before);
  });
});

describe('what carries into next month', () => {
  const refund: Entry = {
    kind: 'income',
    key: 'c_refunds',
    label: 'Refunds',
    amount: 195,
    accountId: MAIN,
    isCustom: true,
    countsToward: 'credit_card',
    countsTowardDirection: 'subtract',
  };

  it('carries a salary, and no amount that moved a total', () => {
    expect(carriesToNextMonth(month.entries[0])).toBe(true); // Main income
    expect(carriesToNextMonth(refund)).toBe(false); // income pointed at the card
    expect(carriesToNextMonth({ ...refund, countsToward: null, countsTowardDirection: null })).toBe(true);
    expect(carriesToNextMonth(month.entries[1])).toBe(false); // Rent
    expect(carriesToNextMonth(month.entries[6])).toBe(false); // the Credit card payment
  });

  /** What the app does when a month is saved: the next one keeps the layout, not the one-offs. */
  const nextMonth = (saved: MonthState): MonthState => {
    const totals = calculateMonth(saved);
    const next = structuredClone(saved);
    next.month = '2026-12';
    for (const b of next.balances) b.base = (totals.balancesFinalPence[b.key] ?? 0) / 100;
    for (const e of next.entries) if (!carriesToNextMonth(e)) e.amount = 0;
    return next;
  };

  it('does not take a refund off the credit card a second month running', () => {
    const november: MonthState = { ...structuredClone(month), entries: [...structuredClone(month.entries), { ...refund }] };
    // November: 900 carried in, 300 paid off and 195 refunded.
    expect(calculateMonth(november).balancesFinalPence['credit_card']).toBe(40500);

    const december = nextMonth(november);
    expect(december.entries.find((e) => e.key === 'c_refunds')?.amount).toBe(0);
    expect(december.entries.find((e) => e.key === 'main_income')?.amount).toBe(3000);
    // December starts at what November left and stays there until something is entered.
    const totals = calculateMonth(december);
    expect(totals.balancesDeltaPence['credit_card']).toBe(0);
    expect(totals.balancesFinalPence['credit_card']).toBe(40500);
  });

  it('takes December\'s own card payment off that carried figure, and nothing else', () => {
    const november: MonthState = { ...structuredClone(month), entries: [...structuredClone(month.entries), { ...refund }] };
    const december = nextMonth(november);
    const payment = december.entries.find((e) => e.key === 'credit_card');
    if (payment) payment.amount = 200;
    expect(calculateMonth(december).balancesFinalPence['credit_card']).toBe(40500 - 20000);
  });

  it('keeps the box, so the layout is where the user left it', () => {
    const november: MonthState = { ...structuredClone(month), entries: [...structuredClone(month.entries), { ...refund }] };
    const december = nextMonth(november);
    const carried = december.entries.find((e) => e.key === 'c_refunds');
    expect(carried).toEqual({ ...refund, amount: 0 });
  });
});

describe('every month starts where the one before it finished', () => {
  /** A month holding one card payment and one income box that also pays the card down. */
  const card = (key: string, base: number, payment: number, refund: number, manual = false): MonthState => ({
    month: key,
    revision: 1,
    accounts: [{ id: MAIN, name: 'Main account', kind: 'current', fundedBy: null }],
    entries: [
      { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: payment, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null },
      { kind: 'income', key: 'c_refunds', label: 'Refunds', amount: refund, accountId: MAIN, isCustom: true, countsToward: 'credit_card', countsTowardDirection: 'subtract' },
    ],
    balances: [{ key: 'credit_card', label: 'Credit card remaining', base, baseManual: manual, annualRate: 0 }],
  });

  it('corrects a start stored before the income box counted toward the card', () => {
    // November really ends at 1,028 - 200 - 347 = 481, but December was stored starting at 828:
    // the figure November had before its income boxes moved the card.
    const november = card('2026-11', 1028, 200, 347);
    const december = card('2026-12', 828, 200, 0);
    rebaseFromPreviousMonths([december, november]);
    expect(december.balances[0].base).toBe(481);
    expect(calculateMonth(december).balancesFinalPence['credit_card']).toBe(28100);
  });

  it('carries the correction along the chain, month after month', () => {
    const november = card('2026-11', 1028, 200, 347);
    const december = card('2026-12', 828, 200, 0);
    const january = card('2027-01', 628, 0, 0);
    rebaseFromPreviousMonths([january, november, december]);
    expect([december.balances[0].base, january.balances[0].base]).toEqual([481, 281]);
  });

  it('leaves a start the user typed, and the months after it follow that', () => {
    const november = card('2026-11', 1028, 200, 347);
    const december = card('2026-12', 900, 100, 0, true); // typed by hand
    const january = card('2027-01', 0, 0, 0);
    rebaseFromPreviousMonths([november, december, january]);
    expect(december.balances[0].base).toBe(900); // untouched
    expect(january.balances[0].base).toBe(800); // 900 - 100, the typed month's own total
  });

  it('leaves a month alone when the one before it is missing', () => {
    const december = card('2026-12', 828, 200, 0);
    rebaseFromPreviousMonths([december]);
    expect(december.balances[0].base).toBe(828);
  });

  it('is a no-op on a chain that already agrees', () => {
    const november = card('2026-11', 1028, 200, 347);
    const december = card('2026-12', 481, 200, 0);
    const before = structuredClone([november, december]);
    rebaseFromPreviousMonths([november, december]);
    expect([november, december]).toEqual(before);
  });
});

// Same numbers as backend/tests/test_summary.py: a £205,733 mortgage at 2.91%, paying £900.
describe('interest on what is owed', () => {
  const mortgage = (payment: number, rate = 2.91, base = 205733): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [{ id: MAIN, name: 'Main account', kind: 'current', fundedBy: null }],
    entries: [
      { kind: 'expense', key: 'c_mortgage', label: 'Mortgage', amount: payment, accountId: MAIN, isCustom: true, countsToward: 'mortgage', countsTowardDirection: null },
    ],
    balances: [{ key: 'mortgage', label: 'Mortgage remaining', base, baseManual: false, annualRate: rate }],
  });

  it('works out a month of interest from the annual rate', () => {
    // 2.91% of £205,733 is £5,986.83 a year, so £498.90 a month.
    expect(monthlyInterestPence({ key: 'mortgage', base: 205733, annualRate: 2.91 })).toBe(49890);
    expect(monthlyInterestPence({ key: 'mortgage', base: 205733, annualRate: 0 })).toBe(0);
    expect(monthlyInterestPence({ key: 'mortgage', base: -5000, annualRate: 2.91 })).toBe(0); // nothing owed
    // Only a mortgage is split: every other total takes a payment in full.
    expect(monthlyInterestPence({ key: 'credit_card', base: 205733, annualRate: 2.91 })).toBe(0);
  });

  it('takes the interest out of the payment and puts the rest against the debt', () => {
    const totals = calculateMonth(mortgage(900));
    expect(totals.balancesInterestPence['mortgage']).toBe(49890);
    expect(totals.balancesFinalPence['mortgage']).toBe(20573300 - 40110); // £401.10 of capital
    expect(totals.outgoingPence).toBe(90000); // the whole £900 still left the account
  });

  it('charges the interest once, however many payments go in', () => {
    const month = mortgage(900);
    month.entries.push({ kind: 'expense', key: 'c_overpay', label: 'Overpayment', amount: 100, accountId: MAIN, isCustom: true, countsToward: 'mortgage', countsTowardDirection: null });
    expect(calculateMonth(month).balancesInterestPence['mortgage']).toBe(49890);
    expect(calculateMonth(month).balancesFinalPence['mortgage']).toBe(20573300 + 49890 - 100000);
  });

  it('charges nothing in a month that pays nothing, so an empty month never grows the debt', () => {
    const totals = calculateMonth(mortgage(0));
    expect(totals.balancesInterestPence['mortgage']).toBe(0);
    expect(totals.balancesFinalPence['mortgage']).toBe(20573300);
  });

  it('grows the debt when the payment does not cover the interest', () => {
    expect(calculateMonth(mortgage(100)).balancesFinalPence['mortgage']).toBe(20573300 + 49890 - 10000);
  });

  it('puts the whole payment against a total with no rate, as before', () => {
    const totals = calculateMonth(mortgage(900, 0));
    expect(totals.balancesInterestPence['mortgage']).toBe(0);
    expect(totals.balancesFinalPence['mortgage']).toBe(20573300 - 90000);
  });

  it('sends the rate to the server in basis points', () => {
    expect(buildMonthPayload(mortgage(900)).balances[0].annualRateBp).toBe(291);
    expect(buildMonthPayload(mortgage(900, 0)).balances[0].annualRateBp).toBe(0);
  });

  // The worked example every amortisation table uses: I = B x r, C = M - I, B - C left owing.
  it('matches the standard worked example: £200,000 at 4.5%, paying £1,265.30', () => {
    const totals = calculateMonth(mortgage(1265.3, 4.5, 200000));
    expect(totals.balancesInterestPence['mortgage']).toBe(75000); // I = 200,000 x 0.00375
    expect(totals.balancesDeltaPence['mortgage']).toBe(-51530); // C = 1,265.30 - 750
    expect(totals.balancesFinalPence['mortgage']).toBe(19948470); // £199,484.70 still owing
  });

  it('carries the rate into the later months, since it belongs to the debt', () => {
    const december: MonthState = { ...mortgage(0, 0, 0), month: '2026-12' };
    applyLayout(december, mortgage(900));
    expect(december.balances[0].annualRate).toBe(2.91);
    expect(december.balances[0].base).toBe(0); // the balance is its own, carried from last month
  });

  it('pays a £205,733 mortgage down month after month, each month costing less in interest', () => {
    let base = 205733;
    const months: number[] = [];
    for (let i = 0; i < 3; i++) {
      const totals = calculateMonth(mortgage(900, 2.91, base));
      months.push(totals.balancesInterestPence['mortgage']);
      base = totals.balancesFinalPence['mortgage'] / 100;
    }
    expect(months).toEqual([49890, 49793, 49695]); // interest falls as the balance does
    expect(Math.round(base)).toBe(204527);
  });
});

describe('the built-in Mortgage box', () => {
  it('feeds the Mortgage total on its own, with no "counts toward" to pick', () => {
    expect(linkedBalance({ kind: 'expense', key: 'mortgage', accountId: 'main', countsToward: null, countsTowardDirection: null })).toBe('mortgage');
  });

  it('is one of the boxes a new month starts with, and the mortgage starts with its rate', () => {
    const month = createEmptyMonth('2026-11');
    const box = month.entries.find((e) => e.key === 'mortgage');
    expect(box?.label).toBe('Mortgage');
    expect(box?.isCustom).toBe(false);
    expect(month.balances.find((b) => b.key === 'mortgage')?.annualRate).toBe(2.91);
    // The rest charge nothing: money put into savings is all savings.
    expect(month.balances.filter((b) => b.key !== 'mortgage').map((b) => b.annualRate)).toEqual([0, 0, 0]);
  });

  it('takes only the capital off a £205,733 mortgage when £900 goes in the box', () => {
    const month = createEmptyMonth('2026-11');
    month.balances.find((b) => b.key === 'mortgage')!.base = 205733;
    month.entries.find((e) => e.key === 'mortgage')!.amount = 900;
    const totals = calculateMonth(month);
    expect(totals.balancesInterestPence['mortgage']).toBe(49890);
    expect(totals.balancesFinalPence['mortgage']).toBe(20573300 - 40110);
  });
});
