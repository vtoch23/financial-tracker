import {
  accountTotals,
  applyFxEdit,
  applyLayout,
  balanceDirection,
  calculateMonth,
  calculateMonthByCurrency,
  carriesToNextMonth,
  clearAmounts,
  defaultExpenseLink,
  ensureAccountPot,
  fillFromMonth,
  formatMoney,
  fundingSources,
  fundingWouldLoop,
  isInterestBearing,
  isReducingBalance,
  linkedBalance,
  monthlyInterestPence,
  moveAccount,
  moveDeposit,
  moveExpense,
  rebaseFromPreviousMonths,
  shiftLaterMonths,
  syncCustomPotBalances,
  syncDepositBalances,
  syncExpensePotLinks,
  type MonthTotals,
} from './month-calc';
import { buildMonthPayload } from './month-payload';
import { Account, Entry, MonthState, SPENDING_POT_KINDS, createEmptyMonth, customPotKey, depositBalanceKey, transferEntryKey } from './month.model';

// Same anonymised numbers as backend/tests/test_summary.py: keep both in step.
const MAIN = 'main';
const CREDIT = 'card';

// There are no fixed built-in pots any more: "savings" and "tax" are plain custom expenses that
// each made a pot of their own with "Create a pot", and "credit_card" points at CREDIT's own pot
// (CREDIT is a credit-kind account, so its pot pays down, same as a real card).
const SAVINGS_POT = customPotKey('savings');
const TAX_POT = customPotKey('tax');
const CREDIT_POT = depositBalanceKey(CREDIT);

/** A "Deposit" line: a transfer-kind entry naming which account its money comes from. */
const transfer = (
  accountId: string,
  pounds: number,
  sourceAccountId: string | null = null,
  countsToward: Entry['countsToward'] = null,
  destAmount: string | null = null,
  fxRateMicros: number | null = null,
): Entry => ({
  kind: 'transfer',
  key: transferEntryKey(accountId),
  label: 'Deposit',
  amount: pounds,
  accountId,
  isCustom: false,
  countsToward,
  countsTowardDirection: null,
  sourceAccountId,
  destAmount,
  fxRateMicros,
});

const month: MonthState = {
  month: '2026-11',
  revision: 1,
  accounts: [
    { id: MAIN, name: 'Main account', kind: 'current', currency: 'GBP' },
    { id: CREDIT, name: 'Credit card', kind: 'credit', currency: 'GBP' },
  ],
  entries: [
    { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'groceries', label: 'Groceries', amount: 200, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'c_massage', label: 'Massage', amount: 50, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'savings', label: 'Savings', amount: 200, accountId: MAIN, isCustom: true, countsToward: SAVINGS_POT, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'tax', label: 'Tax', amount: 80, accountId: MAIN, isCustom: true, countsToward: TAX_POT, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: 300, accountId: MAIN, isCustom: true, countsToward: CREDIT_POT, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
  ],
  balances: [
    { key: SAVINGS_POT, label: 'Savings', base: 500, baseManual: false, annualRate: 0 },
    { key: TAX_POT, label: 'Tax saved', base: 100, baseManual: false, annualRate: 0 },
    { key: CREDIT_POT, label: 'Credit card remaining', base: 900, baseManual: false, annualRate: 0 },
  ],
};

describe('calculateMonth', () => {
  it('matches the backend totals', () => {
    const totals = calculateMonth(month);
    expect(totals.incomePence).toBe(300000);
    // CREDIT's own massage (50) does not leave pocket money by itself: CREDIT is not a spending
    // account and nothing funds it here, so counting it would have nowhere a matching Deposit
    // could later also count it — see "account funding" below for what happens once something does.
    expect(totals.outgoingPence).toBe(178000);
    expect(totals.remainingPence).toBe(122000);
    expect(totals.balancesFinalPence).toEqual({ [SAVINGS_POT]: 70000, [TAX_POT]: 18000, [CREDIT_POT]: 60000 });
    // Movements are signed: paying the card down is -30,000.
    expect(totals.balancesDeltaPence).toEqual({ [SAVINGS_POT]: 20000, [TAX_POT]: 8000, [CREDIT_POT]: -30000 });
  });

  it('splits money in and out per account', () => {
    const totals = calculateMonth(month);
    expect(accountTotals(totals, MAIN)).toEqual({
      incomePence: 300000,
      outgoingPence: 178000,
      transferInPence: 0,
      availablePence: 122000,
    });
    expect(accountTotals(totals, CREDIT).outgoingPence).toBe(5000);
  });

  it('only feeds a pot an entry explicitly points at, never one merely sharing its key or label', () => {
    const custom: MonthState = {
      ...month,
      entries: [{ ...month.entries[5], key: 'c_abc123', countsToward: null, countsTowardDirection: null }],
      balances: [month.balances[1]],
    };
    expect(calculateMonth(custom).balancesFinalPence[TAX_POT]).toBe(10000);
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

describe('formatMoney', () => {
  it('defaults to GBP, whole pounds with no decimals', () => {
    expect(formatMoney(90000)).toBe('£900');
  });

  it('shows pence when the amount is not a whole pound', () => {
    expect(formatMoney(49890)).toBe('£498.90');
  });

  it('formats a non-GBP currency with its own symbol, same en-GB grouping', () => {
    expect(formatMoney(123456, 'EUR')).toBe('€1,234.56');
    // en-GB disambiguates the dollar sign from other dollar currencies as "US$", not a bare "$".
    expect(formatMoney(90000, 'USD')).toBe('US$900');
  });
});

describe('calculateMonthByCurrency', () => {
  it('comes back with exactly one entry, matching calculateMonth itself, when every account is GBP', () => {
    const groups = calculateMonthByCurrency(month);
    const totals = calculateMonth(month);
    expect(groups).toEqual([
      { currency: 'GBP', incomePence: totals.incomePence, outgoingPence: totals.outgoingPence, remainingPence: totals.remainingPence },
    ]);
  });

  it('splits by currency once more than one is genuinely in use, each scoped to its own accounts', () => {
    const EUR_ACCOUNT = 'eur-account';
    const mixed: MonthState = {
      ...month,
      accounts: [...month.accounts, { id: EUR_ACCOUNT, name: 'Deutsche Bank', kind: 'current', currency: 'EUR' }],
      entries: [
        ...month.entries,
        { kind: 'income', key: 'eur_income', label: 'EUR income', amount: 500, accountId: EUR_ACCOUNT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        { kind: 'expense', key: 'c_eur_rent', label: 'EUR rent', amount: 200, accountId: EUR_ACCOUNT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
    };
    const groups = calculateMonthByCurrency(mixed);
    expect(groups.length).toBe(2);
    const gbp = groups.find((g) => g.currency === 'GBP')!;
    const eur = groups.find((g) => g.currency === 'EUR')!;
    // The GBP group is exactly what calculateMonth already said before the EUR account existed —
    // nothing about it changes just because another currency's account joined the month.
    const gbpOnly = calculateMonth(month);
    expect(gbp.incomePence).toBe(gbpOnly.incomePence);
    expect(gbp.outgoingPence).toBe(gbpOnly.outgoingPence);
    expect(gbp.remainingPence).toBe(gbpOnly.remainingPence);
    expect(eur).toEqual({ currency: 'EUR', incomePence: 50000, outgoingPence: 20000, remainingPence: 30000 });
  });

  it('leaves out a currency with an account but no activity this month', () => {
    const EUR_ACCOUNT = 'eur-account';
    const idle: MonthState = {
      ...month,
      accounts: [...month.accounts, { id: EUR_ACCOUNT, name: 'Deutsche Bank', kind: 'savings', currency: 'EUR' }],
    };
    expect(calculateMonthByCurrency(idle).map((g) => g.currency)).toEqual(['GBP']);
  });

  it("attributes a cross-currency transfer's outgoing to its source currency, never its destination, which would double-count it", () => {
    const EUR_ACCOUNT = 'eur-account'; // a plain EUR account with activity of its own, unrelated to the transfer
    const EUR_POT = 'eur-pot'; // the transfer's destination: a savings account, so it is this month's spending
    const mixed: MonthState = {
      ...month,
      accounts: [
        ...month.accounts,
        { id: EUR_ACCOUNT, name: 'Deutsche Bank', kind: 'current', currency: 'EUR' },
        { id: EUR_POT, name: 'Trading EUR', kind: 'savings', currency: 'EUR' },
      ],
      entries: [
        ...month.entries,
        { kind: 'income', key: 'eur_income', label: 'EUR income', amount: 500, accountId: EUR_ACCOUNT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        // 100 GBP funds the EUR_POT Deposit, landing as 120 EUR — the only link between the two currencies.
        transfer(EUR_POT, 100, MAIN, depositBalanceKey(EUR_POT), '120', 1200000),
      ],
      balances: [...month.balances, { key: depositBalanceKey(EUR_POT), label: 'Trading EUR', base: 0, baseManual: false, annualRate: 0 }],
    };
    const groups = calculateMonthByCurrency(mixed);
    const gbp = groups.find((g) => g.currency === 'GBP')!;
    const eur = groups.find((g) => g.currency === 'EUR')!;
    const gbpOnly = calculateMonth(month);
    // GBP's outgoing grows by the transfer's source amount, £100 — the same way funding any other
    // GBP pot-holding account would, regardless of what currency ends up receiving it.
    expect(gbp.outgoingPence).toBe(gbpOnly.outgoingPence + 10000);
    expect(gbp.incomePence).toBe(gbpOnly.incomePence);
    // EUR's own income/outgoing come only from its own plain income line — the transfer landing in
    // EUR_POT never also lands here, which would double-count the same money in both currencies.
    expect(eur.incomePence).toBe(50000);
    expect(eur.outgoingPence).toBe(0);
    // EUR_POT's own pot still builds from the destination amount, €120 — entirely outside this
    // blended figure, exactly as a same-currency Deposit's pot already does.
    expect(calculateMonth(mixed).balancesFinalPence[depositBalanceKey(EUR_POT)]).toBe(12000);
  });
});

describe('account funding', () => {
  // CREDIT's own "Deposit" figure is typed, not derived; it happens to match CREDIT's own
  // expense (c_massage, 50) so that account nets to nothing, same as the old auto-sized example.
  const funded: MonthState = {
    ...month,
    entries: [...month.entries, transfer(CREDIT, 50, MAIN)],
  };

  it('shows the typed figure as In on the funded account, and the Deposit itself is what leaves pocket money since CREDIT is credit-kind', () => {
    const totals = calculateMonth(funded);
    // CREDIT's own massage (50) still does not leave pocket money on its own — the Deposit that
    // now funds it is the one thing that does, so this month's spending grows by the Deposit's
    // 50 (not both): 178,000 (nothing from CREDIT's massage) + the 50 Deposit.
    expect([totals.incomePence, totals.outgoingPence, totals.remainingPence]).toEqual([300000, 178000 + 5000, 122000 - 5000]);
    const card = accountTotals(totals, CREDIT);
    expect([card.outgoingPence, card.transferInPence, card.availablePence]).toEqual([5000, 5000, 0]);
  });

  it("adds the same figure to the funding account's Out, so its Remaining agrees with pocket money", () => {
    const totals = calculateMonth(funded);
    const main = accountTotals(totals, MAIN);
    // Barclays' own expenses (1780) plus the 50 it sends Revolut, taken off its own income (3000).
    expect(main.outgoingPence).toBe(178000 + 5000);
    // The Deposit leaves Barclays and leaves pocket money by the same 50 — CREDIT's massage,
    // already paid for by that Deposit, does not also take a second 50 off the household's total.
    expect(main.availablePence).toBe(totals.remainingPence);
  });

  it('sends the funding link in the payload', () => {
    const entry = buildMonthPayload(funded).entries.find((e) => e.kind === 'transfer');
    expect(entry?.sourceAccountId).toBe(MAIN);
  });

  it("adds each link of a chain to its own funder's Out, independently of the others", () => {
    // Barclays -> Revolut -> the savings pot, each with its own typed "Deposit" figure:
    // 40 into Revolut, 30 on into the pot. Neither is derived from the other. A Deposit always
    // counts as a real expense of whoever funds it now, whatever kind the funded account is.
    const POT = 'pot';
    const POT_TOTAL = depositBalanceKey(POT);
    const chained: MonthState = {
      ...month,
      accounts: [
        { id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP' },
        { id: CREDIT, name: 'Revolut', kind: 'current', currency: 'GBP' },
        { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP' },
      ],
      entries: [
        { kind: 'income', key: 'main_income', label: 'Main income', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        { kind: 'expense', key: 'c_bits', label: 'Bits', amount: 100, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        { kind: 'expense', key: 'c_fees', label: 'Fees', amount: 300, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        transfer(CREDIT, 400, MAIN),
        transfer(POT, 300, CREDIT, POT_TOTAL),
      ],
      balances: [{ key: POT_TOTAL, label: 'Trading 212', base: 0, baseManual: false, annualRate: 0 }],
    };
    const totals = calculateMonth(chained);
    expect(accountTotals(totals, POT).transferInPence).toBe(30000);
    expect(accountTotals(totals, CREDIT).transferInPence).toBe(40000);
    expect(accountTotals(totals, MAIN).transferInPence).toBe(0);
    // Out picks up everything each account moves on, whatever it funds: Barclays' Out is the 400
    // it sends Revolut; Revolut's is its own 100 plus the 300 it passes on to the pot.
    expect(accountTotals(totals, CREDIT).outgoingPence).toBe(10000 + 30000);
    expect(accountTotals(totals, MAIN).outgoingPence).toBe(40000);
    // Revolut is current-kind, so passing money on to it is never spending at the whole-month
    // level. The pot's own Fees (300) is not counted again either — it is savings-kind, so the
    // Deposit reaching it is the one thing that already leaves pocket money; only Revolut's real
    // expense (100) and that Deposit (300) do.
    expect(totals.outgoingPence).toBe(10000 + 30000);
    expect(totals.remainingPence).toBe(60000);
  });

  it('offers every other account as a funding source, and no loop', () => {
    const accounts = [
      { id: MAIN, name: 'Barclays', kind: 'current' as const, currency: 'GBP' as const },
      { id: CREDIT, name: 'Revolut', kind: 'current' as const, currency: 'GBP' as const },
      { id: 'pot', name: 'Trading 212', kind: 'savings' as const, currency: 'GBP' as const },
    ];
    // Revolut is already funded by Barclays, and may still fund the pot: that is a chain.
    const entries = [transfer(CREDIT, 0, MAIN)];
    expect(fundingSources(accounts, entries, 'pot').map((a) => a.id)).toEqual([MAIN, CREDIT]);
    // Barclays cannot be funded by Revolut, which it already funds: that would be a loop.
    expect(fundingSources(accounts, entries, MAIN).map((a) => a.id)).toEqual(['pot']);
    expect(fundingWouldLoop(entries, MAIN, CREDIT)).toBe(true);
    expect(fundingWouldLoop(entries, 'pot', CREDIT)).toBe(false);
  });

  it('does not spin on a loop already in the data', () => {
    const entries = [transfer(MAIN, 0, CREDIT), transfer(CREDIT, 0, MAIN)];
    expect(() => fundingWouldLoop(entries, 'pot', MAIN)).not.toThrow();
    expect(fundingWouldLoop(entries, 'pot', MAIN)).toBe(false);
  });
});

describe('a cross-currency Deposit types both amounts directly', () => {
  // MAIN (GBP) funds POT (EUR) with 100 of its own currency; POT receives 120 of its own currency
  // instead — typed independently, not derived from the 100 by the 1,200,000-micros rate alongside it.
  const POT = 'pot';
  const POT_TOTAL = depositBalanceKey(POT);
  const crossCurrency: MonthState = {
    ...month,
    accounts: [...month.accounts, { id: POT, name: 'Trading EUR', kind: 'savings', currency: 'EUR' }],
    entries: [...month.entries, transfer(POT, 100, MAIN, POT_TOTAL, '120', 1200000)],
    balances: [...month.balances, { key: POT_TOTAL, label: 'Trading EUR', base: 0, baseManual: false, annualRate: 0 }],
  };

  it("uses destAmount for the destination account's own In and pot, not the typed amount", () => {
    const totals = calculateMonth(crossCurrency);
    expect(accountTotals(totals, POT).transferInPence).toBe(12000); // €120, not £100
    expect(totals.balancesFinalPence[POT_TOTAL]).toBe(12000);
    expect(totals.balancesDeltaPence[POT_TOTAL]).toBe(12000);
  });

  it("uses amount, never destAmount, for the funding account's own Out and the blended outgoing", () => {
    const totals = calculateMonth(crossCurrency);
    const withoutTransfer = calculateMonth(month);
    expect(accountTotals(totals, MAIN).outgoingPence).toBe(accountTotals(withoutTransfer, MAIN).outgoingPence + 10000);
    expect(totals.outgoingPence).toBe(withoutTransfer.outgoingPence + 10000); // £100, not €120
  });

  it('leaves a same-currency transfer (no destAmount set) completely unchanged — same figures "account funding" above already expects', () => {
    const sameCurrency: MonthState = {
      ...month,
      entries: [...month.entries, transfer(CREDIT, 50, MAIN)], // destAmount/fxRateMicros both null
    };
    const totals = calculateMonth(sameCurrency);
    const card = accountTotals(totals, CREDIT);
    expect([card.outgoingPence, card.transferInPence, card.availablePence]).toEqual([5000, 5000, 0]);
    expect(totals.outgoingPence).toBe(calculateMonth(month).outgoingPence + 5000);
  });
});

describe('applyFxEdit', () => {
  it('recomputes destAmount from the amount just typed, once a rate is set', () => {
    expect(applyFxEdit({ amount: 100, destAmount: null, fxRateMicros: 1200000 }, 'amount')).toEqual({
      amount: 100,
      destAmount: '120',
    });
  });

  it('recomputes amount from the destination amount just typed, using the current rate', () => {
    expect(applyFxEdit({ amount: 100, destAmount: '150', fxRateMicros: 1500000 }, 'destAmount')).toEqual({
      amount: 100,
      destAmount: '150',
    });
  });

  it('recomputes destAmount from the current amount when the rate itself is what changed', () => {
    const result = applyFxEdit({ amount: 50, destAmount: '1000', fxRateMicros: 1166700 }, 'fxRateMicros');
    expect(result.amount).toBe(50); // amount is always the anchor when the rate changes
    expect(result.destAmount).toBe('58.34'); // 50 * 1.1667, rounded to the nearest penny
  });

  it('leaves destAmount untouched when amount is edited with no rate set yet, so it stays free to type by hand', () => {
    expect(applyFxEdit({ amount: 100, destAmount: null, fxRateMicros: null }, 'amount')).toEqual({
      amount: 100,
      destAmount: null,
    });
  });

  it('leaves amount untouched when destAmount is edited with no rate set yet', () => {
    expect(applyFxEdit({ amount: 100, destAmount: '75', fxRateMicros: null }, 'destAmount')).toEqual({
      amount: 100,
      destAmount: '75',
    });
  });
});

describe('ensureAccountPot', () => {
  const account = () => ({ id: CREDIT, name: 'Trading 212', kind: 'savings' as const, currency: 'GBP' as const });

  it('creates the pot and links the transfer entry, as a one-shot default', () => {
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [month.accounts[0], account()],
      entries: [...structuredClone(month.entries), transfer(CREDIT, 0, MAIN)], // its Deposit line, as the UI would add
      balances: [],
    };

    ensureAccountPot(state, account());
    const pot = depositBalanceKey(CREDIT);
    expect(state.balances.find((b) => b.key === pot)?.base).toBe(0);
    expect(state.entries.find((e) => e.kind === 'transfer')?.countsToward).toBe(pot);
  });

  it('links every Deposit line already on the account, not only the first', () => {
    const other = 'other';
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [month.accounts[0], account(), { id: other, name: 'Revolut', kind: 'current', currency: 'GBP' }],
      entries: [
        ...structuredClone(month.entries),
        { ...transfer(CREDIT, 352, MAIN), key: 'deposit_a' }, // one Deposit line from Barclays...
        { ...transfer(CREDIT, 195, other), key: 'deposit_b' }, // ...and a second, from Revolut
      ],
      balances: [],
    };

    ensureAccountPot(state, account());
    const pot = depositBalanceKey(CREDIT);
    const transfers = state.entries.filter((e) => e.kind === 'transfer');
    expect(transfers.every((e) => e.countsToward === pot)).toBe(true);
  });

  it('does nothing once the pot already exists — it is a default, not a standing rule', () => {
    const pot = depositBalanceKey(CREDIT);
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [month.accounts[0], account()],
      entries: [...structuredClone(month.entries), transfer(CREDIT, 0, MAIN)],
      balances: [{ key: pot, label: 'Trading 212', base: 5000, baseManual: true, annualRate: 0 }],
    };
    state.entries.find((e) => e.kind === 'transfer')!.countsToward = null; // the user deleted it via ×

    ensureAccountPot(state, account());
    // Calling it again does not resurrect the link the user removed, nor reset the figure.
    expect(state.entries.find((e) => e.kind === 'transfer')?.countsToward).toBeNull();
    expect(state.balances.find((b) => b.key === pot)?.base).toBe(5000);
  });

  it('waits for the account to be funded before giving a money-holding kind a pot', () => {
    const state: MonthState = { ...structuredClone(month), accounts: [month.accounts[0], { ...account(), kind: 'savings' }], balances: [] };
    ensureAccountPot(state, { ...account(), kind: 'savings' });
    expect(state.balances.some((b) => b.key === depositBalanceKey(CREDIT))).toBe(false);
  });

  it('forced, creates the pot even with no Deposit line to wait for — "Create a pot" and typing a starting balance must always succeed', () => {
    const state: MonthState = { ...structuredClone(month), accounts: [month.accounts[0], account()], balances: [] };
    ensureAccountPot(state, account(), true);
    const pot = depositBalanceKey(CREDIT);
    expect(state.balances.find((b) => b.key === pot)).toEqual({ key: pot, label: 'Trading 212', base: 0, baseManual: true, annualRate: 0 });
  });

  it('forced, still links every Deposit line already on the account, same as the unforced path', () => {
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [month.accounts[0], account()],
      entries: [...structuredClone(month.entries), transfer(CREDIT, 0, MAIN)],
      balances: [],
    };
    ensureAccountPot(state, account(), true);
    const pot = depositBalanceKey(CREDIT);
    expect(state.entries.find((e) => e.kind === 'transfer')?.countsToward).toBe(pot);
  });

  it('gives a spending account its pot straight away, with no funder to wait for', () => {
    const state: MonthState = { ...structuredClone(month), accounts: [month.accounts[0], { ...account(), kind: 'current' }], balances: [] };
    ensureAccountPot(state, { ...account(), kind: 'current' });
    const pot = depositBalanceKey(CREDIT);
    expect(state.balances.find((b) => b.key === pot)).toEqual({ key: pot, label: 'Trading 212', base: 0, baseManual: true, annualRate: 0 });
  });

  it('seeds a mortgage-kind account at the default rate', () => {
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [month.accounts[0], { ...account(), kind: 'mortgage' }],
      entries: [...structuredClone(month.entries), transfer(CREDIT, 0, MAIN)],
      balances: [],
    };
    ensureAccountPot(state, { ...account(), kind: 'mortgage' });
    expect(state.balances.find((b) => b.key === depositBalanceKey(CREDIT))?.annualRate).toBe(2.91);
  });
});

describe("an account's Deposit feeds its own pot, and counts as its funder's Out", () => {
  const POT = 'pot';
  const POT_TOTAL = depositBalanceKey(POT);

  const funded = (kind: 'savings' | 'investments' | 'credit' | 'mortgage'): MonthState => ({
    ...structuredClone(month),
    accounts: [...month.accounts, { id: POT, name: 'Trading 212', kind, currency: 'GBP' }],
    balances: [...month.balances, { key: POT_TOTAL, label: 'Trading 212', base: 5000, baseManual: false, annualRate: 0 }],
    entries: [...month.entries, transfer(POT, 300, MAIN, POT_TOTAL)],
  });

  it('adds the typed Deposit figure to the total, for every money-holding kind', () => {
    for (const kind of ['savings', 'investments'] as const) {
      const totals = calculateMonth(funded(kind));
      expect(totals.balancesFinalPence[POT_TOTAL]).toBe(500000 + 30000); // carried 5,000 + 300 deposited
    }
    // A credit or mortgage kind pays the pot down instead of growing it.
    for (const kind of ['credit', 'mortgage'] as const) {
      const totals = calculateMonth(funded(kind));
      expect(totals.balancesFinalPence[POT_TOTAL]).toBe(500000 - 30000);
    }
  });

  it("leaves pocket money like any other spending, since savings is a money-holding kind", () => {
    const base = calculateMonth(month);
    const totals = calculateMonth(funded('savings'));
    expect(totals.outgoingPence).toBe(base.outgoingPence + 30000);
    expect(totals.incomePence).toBe(base.incomePence);
  });

  it("counts as a real expense of the account funding it, whatever kind it funds", () => {
    // A Deposit is now always a real expense of its funder — the double-counting this once
    // guarded against went away with the built-in Savings expense it was protecting.
    const base = calculateMonth(month);
    const totals = calculateMonth(funded('savings'));
    expect(accountTotals(totals, MAIN).outgoingPence).toBe(accountTotals(base, MAIN).outgoingPence + 30000);
    expect(accountTotals(totals, POT).transferInPence).toBe(30000);
  });

  it('leaves an older money-in line alone regardless of the account it sits on', () => {
    // A money-in ("deposit") line is frozen: it always feeds the account it was paid into, and
    // never touches Out, whatever that account's current kind is.
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [...month.accounts, { id: POT, name: 'Trading 212', kind: 'current', currency: 'GBP' }],
      balances: [...month.balances, { key: POT_TOTAL, label: 'Trading 212', base: 5000, baseManual: false, annualRate: 0 }],
      entries: [...month.entries, { kind: 'deposit', key: 'c_old', label: 'Old split', amount: 200, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null }],
    };
    expect(calculateMonth(state).balancesFinalPence[POT_TOTAL]).toBe(500000 + 20000);
  });

  it('feeds whatever pot a transfer names, regardless of the account kind, and nothing without one', () => {
    // A current or cash account is excluded here — its own Deposit always moves its own pot,
    // linked or not, since the pot is the account's own running balance (see the dedicated
    // describe block below); this is about a money-holding kind with no funder waiting for one.
    const funded: MonthState = {
      ...structuredClone(month),
      accounts: [...month.accounts, { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP' }],
      balances: [...month.balances, { key: POT_TOTAL, label: 'Trading 212', base: 5000, baseManual: false, annualRate: 0 }],
      entries: [...month.entries, transfer(POT, 300, MAIN, POT_TOTAL)],
    };
    const totals = calculateMonth(funded);
    expect(totals.balancesFinalPence[POT_TOTAL]).toBe(500000 + 30000); // fed, because countsToward names it
    expect(accountTotals(totals, POT).transferInPence).toBe(30000);

    const unlinked: MonthState = { ...funded, entries: funded.entries.map((e) => (e.kind === 'transfer' ? { ...e, countsToward: null } : e)) };
    expect(calculateMonth(unlinked).balancesFinalPence[POT_TOTAL]).toBe(500000); // untouched: nothing names it
  });

  it('adds up every Deposit line into the account, even when each names a different source', () => {
    // Regression for a bug where only the first Deposit line into an already-pot'd account ever
    // counted toward that pot's running total — e.g. a credit card topped up separately from two
    // different accounts, where only the first top-up reached the sidebar's "Monthly total pots"
    // figure and next month's starting balance, even though the card's own In/Out card was right.
    const barclays = 'barclays';
    const revolut = 'revolut';
    const state: MonthState = {
      ...structuredClone(month),
      accounts: [...month.accounts, { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP' }, { id: barclays, name: 'Barclays', kind: 'current', currency: 'GBP' }, { id: revolut, name: 'Revolut', kind: 'current', currency: 'GBP' }],
      balances: [...month.balances, { key: POT_TOTAL, label: 'Trading 212', base: 0, baseManual: false, annualRate: 0 }],
      entries: [
        ...month.entries,
        { ...transfer(POT, 352, barclays, POT_TOTAL), key: 'deposit_barclays' },
        { ...transfer(POT, 195, revolut, POT_TOTAL), key: 'deposit_revolut' },
      ],
    };
    const totals = calculateMonth(state);
    expect(totals.balancesDeltaPence[POT_TOTAL]).toBe(35200 + 19500);
    expect(totals.balancesFinalPence[POT_TOTAL]).toBe(35200 + 19500);
    expect(accountTotals(totals, POT).transferInPence).toBe(35200 + 19500);
  });

  describe('a current or cash account self-funds its own pot', () => {
    const SPENDING_POT = depositBalanceKey(POT);

    it("counts every one of its own lines toward its own pot, linked or not, starting balance included", () => {
      const state: MonthState = {
        ...structuredClone(month),
        accounts: [...month.accounts, { id: POT, name: 'Revolut', kind: 'cash', currency: 'GBP' }],
        balances: [...month.balances, { key: SPENDING_POT, label: 'Revolut', base: 195, baseManual: true, annualRate: 0 }],
        entries: [
          ...month.entries,
          transfer(POT, 2011.91, MAIN, null), // no "Create a pot" click needed any more
          { kind: 'expense', key: 'c_rent', label: 'Rent', amount: 820, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
        ],
      };
      const totals = calculateMonth(state);
      // 195 starting + 2,011.91 moved in - 820 spent, none of it needing a link.
      expect(totals.balancesFinalPence[SPENDING_POT]).toBe(19500 + 201191 - 82000);
      // Remaining on the card agrees with the pot: both are the account's one running balance.
      expect(accountTotals(totals, POT).availablePence).toBe(totals.balancesFinalPence[SPENDING_POT]);
    });

    it('carries its balance into the next month, the same as a savings account pot', () => {
      const SAVINGS = 'savings-account';
      const SAVINGS_TOTAL = depositBalanceKey(SAVINGS);
      const november: MonthState = {
        month: '2026-11',
        revision: 1,
        accounts: [{ id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP' }, { id: POT, name: 'Revolut', kind: 'cash', currency: 'GBP' }, { id: SAVINGS, name: 'Trading 212', kind: 'savings', currency: 'GBP' }],
        entries: [],
        balances: [
          { key: SPENDING_POT, label: 'Revolut', base: 500, baseManual: false, annualRate: 0 },
          { key: SAVINGS_TOTAL, label: 'Trading 212', base: 500, baseManual: false, annualRate: 0 },
        ],
      };
      // December predates the chain's pots entirely — nothing saved for either account there yet.
      const december: MonthState = { ...november, month: '2026-12', balances: [] };
      rebaseFromPreviousMonths([november, december]);
      // A spending/cash account's own pot carries forward exactly like any other pot — there is no
      // special-cased zeroing for it (matching the backend, which treats every pot the same way).
      expect(december.balances.find((b) => b.key === SPENDING_POT)?.base).toBe(500);
      expect(december.balances.find((b) => b.key === SAVINGS_TOTAL)?.base).toBe(500);
    });

    it('overwrites a non-manual starting balance with what the account actually finished the month before at, same as any other pot', () => {
      const november: MonthState = {
        month: '2026-11',
        revision: 1,
        accounts: [{ id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP' }, { id: POT, name: 'Revolut', kind: 'cash', currency: 'GBP' }],
        entries: [],
        balances: [{ key: SPENDING_POT, label: 'Revolut', base: 500, baseManual: false, annualRate: 0 }],
      };
      // December already has a stale figure stored against the pot — e.g. a carry-forward that
      // predates an edit to November which has not been re-synced since.
      const december: MonthState = {
        ...structuredClone(november),
        month: '2026-12',
        balances: [{ key: SPENDING_POT, label: 'Revolut', base: 983.55, baseManual: false, annualRate: 0 }],
      };
      rebaseFromPreviousMonths([november, december]);
      const pot = december.balances.find((b) => b.key === SPENDING_POT);
      expect(pot?.base).toBe(500);
      expect(pot?.baseManual).toBe(false);
    });

    it('leaves a manually-typed starting balance on a spending account untouched across a reload — regression for it being wiped to 0', () => {
      const november: MonthState = {
        month: '2026-11',
        revision: 1,
        accounts: [{ id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP' }, { id: POT, name: 'Revolut', kind: 'cash', currency: 'GBP' }],
        entries: [],
        balances: [{ key: SPENDING_POT, label: 'Revolut', base: 500, baseManual: true, annualRate: 0 }],
      };
      // December's starting balance was typed by hand on the account card's "Starting balance"
      // field — exactly what `potStartOf`/`setPotStart` write into `balance.base`/`baseManual`.
      const december: MonthState = {
        ...structuredClone(november),
        month: '2026-12',
        balances: [{ key: SPENDING_POT, label: 'Revolut', base: 1250.75, baseManual: true, annualRate: 0 }],
      };
      // Running this on every app load must not wipe what the user typed in.
      rebaseFromPreviousMonths([november, december]);
      const pot = december.balances.find((b) => b.key === SPENDING_POT);
      expect(pot?.base).toBe(1250.75);
      expect(pot?.baseManual).toBe(true);
    });
  });
});

describe('money in on a savings account', () => {
  const POT = 'pot';
  const OTHER = 'other';
  const POT_TOTAL = depositBalanceKey(POT);
  const OTHER_TOTAL = depositBalanceKey(OTHER);

  /**
   * £1,000 is saved this month: that is the Savings expense leaving Barclays, pointed at its own
   * pot. The two savings accounts then say how it was split — £800 in Trading 212, £200 in Chip —
   * which is a breakdown of that same £1,000 and not more saving on top of it. Each account's own
   * total carries £2,000 and £500 in from the months before, and this month's split builds on
   * those.
   *
   * A fresh one per spec: these walk months forward and edit them as the app does, and a shared
   * fixture would let one spec's edit turn up in the next.
   */
  const splitMonth = (): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP'},
      { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP'},
      { id: OTHER, name: 'Chip', kind: 'savings', currency: 'GBP'},
    ],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'savings', label: 'Savings', amount: 1000, accountId: MAIN, isCustom: true, countsToward: SAVINGS_POT, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'deposit', key: 'c_house', label: 'House', amount: 500, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'deposit', key: 'c_holiday', label: 'Holiday', amount: 300, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'deposit', key: 'c_rainy', label: 'Rainy day', amount: 200, accountId: OTHER, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [
      { key: SAVINGS_POT, label: 'Savings', base: 5000, baseManual: false, annualRate: 0 },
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

  it("feeds the Savings expense's own pot only", () => {
    const split = splitMonth();
    // 5,000 carried in + the 1,000 saved. The 1,000 of money-in lines must not land again.
    expect(calculateMonth(split).balancesFinalPence[SAVINGS_POT]).toBe(600000);
  });

  it('is invisible to the month even without a Savings expense to split', () => {
    const split = splitMonth();
    const noExpense: MonthState = { ...split, entries: [split.entries[0], ...split.entries.slice(2)] };
    const totals = calculateMonth(noExpense);
    expect([totals.outgoingPence, totals.remainingPence]).toEqual([0, 300000]);
    expect(totals.balancesFinalPence[SAVINGS_POT]).toBe(500000);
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

  it('feeds its own account and never anywhere else, even if an older line still names a pot', () => {
    const split = splitMonth();
    const stale: Entry = { ...split.entries[2], countsToward: SAVINGS_POT, countsTowardDirection: 'add' };
    expect(linkedBalance(stale)).toBe(POT_TOTAL);
    const totals = calculateMonth({ ...split, entries: [...split.entries.slice(0, 2), stale] });
    expect(totals.balancesFinalPence[SAVINGS_POT]).toBe(600000);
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
      { id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP'},
      { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP'},
    ],
    entries: [
      { kind: 'deposit', key: 'c_house', label: 'House', amount: 500, accountId: POT, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [{ key: POT_TOTAL, label: 'Trading 212', base: 2000, baseManual: false, annualRate: 0 }],
  });

  it('never creates a pot on its own — only relabelling or dropping is its job', () => {
    // Unlike the old behaviour, a savings/investments account with no pot yet stays that way:
    // only ensureAccountPot (a one-shot default) creates one.
    const state = withPot();
    state.balances = [];
    expect(syncDepositBalances(state)).toBe(false);
    expect(state.balances).toEqual([]);
  });

  it('changes nothing on a second pass, so a change-detection run is cheap', () => {
    const state = withPot();
    expect(syncDepositBalances(state)).toBe(false);
  });

  it('follows a rename, and keeps what the total has carried in', () => {
    const state = withPot();
    const total = state.balances.find((b) => b.key === POT_TOTAL)!;
    state.accounts[1].name = 'Trading';
    expect(syncDepositBalances(state)).toBe(true);
    expect(total.label).toBe('Trading');
    expect(total.base).toBe(2000); // the key holds the account id, so a rename moves nothing
  });

  it('drops a total whose account has gone', () => {
    const removed = withPot();
    removed.accounts = removed.accounts.filter((a) => a.id !== POT);
    removed.entries = [];
    expect(syncDepositBalances(removed)).toBe(true);
    expect(removed.balances.map((b) => b.key)).toEqual([]);
  });

  it('keeps the total of an account switched away from a money-holding kind', () => {
    // A pot never vanishes just because a kind changed under it — only × removes one.
    const state = withPot();
    state.accounts[1].kind = 'current';
    state.entries = [];
    expect(syncDepositBalances(state)).toBe(false);
    expect(state.balances.find((b) => b.key === POT_TOTAL)?.base).toBe(2000);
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
   * An investments account works exactly as a savings one does — nothing downstream reads the
   * kind beyond deciding direction/interest — and these specs pin that down so a change to one
   * kind cannot quietly drop the other.
   */
  const investing = (): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP'},
      { id: FUND, name: 'Vanguard', kind: 'investments', currency: 'GBP'},
    ],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'c_investing', label: 'Investing', amount: 400, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'deposit', key: 'c_index', label: 'Index fund', amount: 300, accountId: FUND, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'deposit', key: 'c_bonds', label: 'Bonds', amount: 100, accountId: FUND, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [{ key: FUND_TOTAL, label: 'Vanguard', base: 6000, baseManual: false, annualRate: 0 }],
  });

  it('builds the total up on what it carried in', () => {
    const totals = calculateMonth(investing());
    expect(totals.balancesFinalPence[FUND_TOTAL]).toBe(640000); // £6,000 + £400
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
    const overpaid: MonthState = { ...month, entries: [month.entries[6]], balances: [{ key: CREDIT_POT, label: 'Card', base: 0, baseManual: false, annualRate: 0 }] };
    expect(calculateMonth(overpaid).balancesFinalPence[CREDIT_POT]).toBe(-30000);
    expect(buildMonthPayload({ ...overpaid, balances: [{ ...overpaid.balances[0], base: -300 }] }).balances[0].basePence).toBe(-30000);
  });
});

describe('buildMonthPayload', () => {
  it('sends pence and custom flags, and never a user id', () => {
    const payload = buildMonthPayload(month);
    expect(payload.month).toBe('2026-11-01');
    expect(payload.entries.find((e) => e.key === 'c_massage')).toEqual(
      jasmine.objectContaining({ amountPence: 5000, isCustom: true, accountId: CREDIT }),
    );
    expect(JSON.stringify(payload)).not.toContain('userId');
    expect(payload.clientTotals.remainingPence).toBe(122000);
  });
});

describe('shiftLaterMonths', () => {
  const withSavings = (monthKey: string, base: number, savings: number): MonthState => ({
    ...month,
    month: monthKey,
    entries: month.entries.map((e) => (e.key === 'savings' ? { ...e, amount: savings } : e)),
    balances: month.balances.map((b) => (b.key === SAVINGS_POT ? { ...b, base } : { ...b })),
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

  it('reaches an already-saved later month with a brand new custom pot, keeping that month\'s own amount', () => {
    const potKey = customPotKey('c_massage');
    const before = { ...month, month: '2026-11' }; // c_massage (50) not linked to anything yet
    const after: MonthState = {
      ...before,
      entries: before.entries.map((e) => (e.key === 'c_massage' ? { ...e, countsToward: potKey } : e)),
      balances: [...before.balances, { key: potKey, label: 'Massage', base: 0, baseManual: false, annualRate: 0 }],
    };
    // December already exists, with its own (as yet unlinked) 50 Massage line.
    const december = { ...structuredClone(month), month: '2026-12' };
    shiftLaterMonths([december], before, after);

    const decPot = december.balances.find((b) => b.key === potKey);
    expect(decPot).toBeDefined();
    expect(decPot!.base).toBe(50); // what November finished the pot at
    const decEntry = december.entries.find((e) => e.key === 'c_massage');
    expect(decEntry!.countsToward).toBe(potKey); // now linked, its own amount untouched
    expect(decEntry!.amount).toBe(50);
    expect(calculateMonth(december).balancesFinalPence[potKey]).toBe(10000); // 50 carried + its own 50, in pence
  });

  it("reaches an already-saved later month with a brand new account's own pot, bringing the account along so it actually shows", () => {
    const NEW_ACCOUNT = 'nest';
    const NEW_POT = depositBalanceKey(NEW_ACCOUNT);
    const before = { ...month, month: '2026-11' }; // `nest` does not exist yet
    const after: MonthState = {
      ...before,
      accounts: [...before.accounts, { id: NEW_ACCOUNT, name: 'Nest egg', kind: 'savings', currency: 'GBP' }],
      entries: [...before.entries, transfer(NEW_ACCOUNT, 0, MAIN, NEW_POT)],
      balances: [...before.balances, { key: NEW_POT, label: 'Nest egg', base: 250, baseManual: true, annualRate: 0 }],
    };
    // December already exists (already saved) and has no idea this account exists yet.
    const december = { ...structuredClone(month), month: '2026-12' };
    expect(december.accounts.some((a) => a.id === NEW_ACCOUNT)).toBe(false);

    shiftLaterMonths([december], before, after);

    // The account itself has to travel with its pot: `accounts` is what the account cards render
    // from, so a pot with no account behind it in this month's own state is invisible on screen,
    // even though its entry and balance are right there underneath.
    expect(december.accounts.some((a) => a.id === NEW_ACCOUNT)).toBe(true);
    const decPot = december.balances.find((b) => b.key === NEW_POT);
    expect(decPot).toBeDefined();
    expect(decPot!.base).toBe(250); // what November finished the pot at
    const decEntry = december.entries.find((e) => e.key === transferEntryKey(NEW_ACCOUNT));
    expect(decEntry).toBeDefined();
    expect(decEntry!.amount).toBe(0);
  });

  it("does not duplicate an account the later month already has under a different id but the same name", () => {
    const NEW_ACCOUNT = 'nest';
    const NEW_POT = depositBalanceKey(NEW_ACCOUNT);
    const before = { ...month, month: '2026-11' }; // `nest` does not exist yet
    const after: MonthState = {
      ...before,
      accounts: [...before.accounts, { id: NEW_ACCOUNT, name: 'Nest egg', kind: 'savings', currency: 'GBP' }],
      entries: [...before.entries, transfer(NEW_ACCOUNT, 0, MAIN, NEW_POT)],
      balances: [...before.balances, { key: NEW_POT, label: 'Nest egg', base: 250, baseManual: true, annualRate: 0 }],
    };
    // December was already saved with the same account under its own, older id — a historical
    // case-variant duplicate like "Barclays Savings" vs "Barclays savings" is how this really
    // happens, matched here by name (trimmed, case-insensitive) rather than exact id.
    const OLD_ACCOUNT = 'nest-old';
    const december = {
      ...structuredClone(month),
      month: '2026-12',
      accounts: [...structuredClone(month).accounts, { id: OLD_ACCOUNT, name: 'nest egg', kind: 'savings' as const, currency: 'GBP' as const }],
    };

    shiftLaterMonths([december], before, after);

    // December's own account row stays exactly as it was: no second copy of the same account
    // appears just because it arrived in `after` under a new id.
    expect(december.accounts.filter((a) => a.name.trim().toLowerCase() === 'nest egg').length).toBe(1);
    expect(december.accounts.some((a) => a.id === NEW_ACCOUNT)).toBe(false);
    expect(december.accounts.find((a) => a.id === OLD_ACCOUNT)).toEqual({ id: OLD_ACCOUNT, name: 'nest egg', kind: 'savings', currency: 'GBP' });
  });

  it("shifts a reducing pot (a credit-kind account) the opposite way to the payment", () => {
    const before = { ...month, month: '2026-12' };
    const after: MonthState = {
      ...before,
      entries: before.entries.map((e) => (e.key === 'credit_card' ? { ...e, amount: 400 } : e)),
    }; // payment +100, so the card total is 100 lower
    const jan = { ...month, month: '2027-01', balances: month.balances.map((b) => ({ ...b })) };
    const cardBase = jan.balances.find((b) => b.key === CREDIT_POT)!.base;
    shiftLaterMonths([jan], before, after);
    expect(jan.balances.find((b) => b.key === CREDIT_POT)!.base).toBe(cardBase - 100);
  });

  it("shifts a spending account's own pot by the change in its total, just like any other account's pot", () => {
    const ACCOUNT = 'pocket';
    const POT_KEY = depositBalanceKey(ACCOUNT);
    const before: MonthState = {
      month: '2026-12',
      revision: 1,
      accounts: [{ id: ACCOUNT, name: 'Revolut', kind: 'cash', currency: 'GBP' }],
      entries: [{ kind: 'income', key: 'topup', label: 'Top-up', amount: 100, accountId: ACCOUNT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null }],
      balances: [{ key: POT_KEY, label: 'Revolut', base: 200, baseManual: false, annualRate: 0 }],
    };
    const after: MonthState = { ...before, entries: before.entries.map((e) => ({ ...e, amount: 150 })) }; // 50 more saved
    const jan = structuredClone(before);
    jan.month = '2027-01';
    shiftLaterMonths([jan], before, after);
    expect(jan.balances.find((b) => b.key === POT_KEY)!.base).toBe(250); // 200 carried + the 50 shift
  });

  it("reaches an already-saved later month with a brand new spending account's own pot, carrying forward what it finished at rather than starting it at zero", () => {
    const NEW_ACCOUNT = 'pocket';
    const NEW_POT = depositBalanceKey(NEW_ACCOUNT);
    const before = { ...month, month: '2026-11' }; // `pocket` does not exist yet
    const after: MonthState = {
      ...before,
      accounts: [...before.accounts, { id: NEW_ACCOUNT, name: 'Pocket money', kind: 'cash', currency: 'GBP' }],
      entries: [...before.entries, transfer(NEW_ACCOUNT, 300, MAIN, NEW_POT)],
      balances: [...before.balances, { key: NEW_POT, label: 'Pocket money', base: 50, baseManual: true, annualRate: 0 }],
    };
    // December already exists (already saved) and has no idea this account exists yet.
    const december = { ...structuredClone(month), month: '2026-12' };

    shiftLaterMonths([december], before, after);

    const decPot = december.balances.find((b) => b.key === NEW_POT);
    expect(decPot).toBeDefined();
    expect(decPot!.base).toBe(350); // what November finished the pot at (50 start + 300 moved in), not zero
    expect(decPot!.baseManual).toBe(false);
  });
});

describe('counts toward and typed starting balances', () => {
  const cardMonth = (base: number, payment: number, manual = false, annualRate = 0): MonthState => ({
    ...month,
    entries: [
      { kind: 'expense', key: 'c_card1', label: 'credit card', amount: payment, accountId: MAIN, isCustom: true, countsToward: CREDIT_POT, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base, baseManual: manual, annualRate }],
  });

  it('a custom expense that counts toward the card reduces it', () => {
    const totals = calculateMonth(cardMonth(527, 202));
    expect(totals.balancesFinalPence[CREDIT_POT]).toBe(32500); // 527 - 202
    expect(totals.outgoingPence).toBe(20200); // still one ordinary expense, counted once
  });

  it('an income box can count toward a pot, naming it directly', () => {
    expect(linkedBalance({ kind: 'income', key: 'c_x', accountId: MAIN, countsToward: SAVINGS_POT, countsTowardDirection: null })).toBe(SAVINGS_POT);
    expect(linkedBalance({ kind: 'expense', key: 'c_x', accountId: MAIN, countsToward: null, countsTowardDirection: null })).toBeNull();
  });

  it('account kind decides which way a line moves a pot, unless the line says so itself', () => {
    const line = (countsTowardDirection: 'add' | 'subtract' | null) => ({ kind: 'income' as const, key: 'c_x', accountId: MAIN, countsToward: CREDIT_POT, countsTowardDirection });
    expect(balanceDirection(line(null), CREDIT_POT, month.accounts)).toBe(-1); // a credit-kind pot is paid off
    expect(balanceDirection(line(null), SAVINGS_POT, month.accounts)).toBe(1); // a custom pot grows
    expect(balanceDirection(line('add'), CREDIT_POT, month.accounts)).toBe(1);
    expect(balanceDirection(line('subtract'), SAVINGS_POT, month.accounts)).toBe(-1);
  });

  it('a customised payload carries the link and the typed-start flag', () => {
    const payload = buildMonthPayload(cardMonth(527, 202, true));
    expect(payload.entries[0].meta).toEqual({ countsToward: CREDIT_POT });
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

  it('reaches every already-saved later month with a changed rate, even one whose base was typed', () => {
    const before = cardMonth(500, 0, false, 2.91);
    const after = cardMonth(500, 0, false, 4.5); // the rate alone changes, the base does not
    const dec = { ...cardMonth(500, 0, false, 2.91), month: '2026-12' };
    const jan = { ...cardMonth(700, 0, true, 2.91), month: '2027-01' }; // typed base
    shiftLaterMonths([jan, dec], before, after);
    expect(dec.balances[0].annualRate).toBe(4.5);
    expect(jan.balances[0].annualRate).toBe(4.5); // the rate moves even where the base did not
    expect(jan.balances[0].base).toBe(700); // the typed base itself is untouched
  });
});

describe("an expense on an account's own pot moves it the opposite way from a Deposit", () => {
  const SAVINGS_ACCOUNT = 'nest';
  const SAVINGS_TOTAL = depositBalanceKey(SAVINGS_ACCOUNT);

  it('spending on a credit card grows what it owes — the opposite of a Deposit, which pays it down', () => {
    const state: MonthState = {
      ...month,
      entries: [
        { kind: 'expense', key: 'c_boots', label: 'Boots', amount: 132, accountId: CREDIT, isCustom: true, countsToward: CREDIT_POT, countsTowardDirection: 'add', sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
      balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base: 481, baseManual: false, annualRate: 0 }],
    };
    expect(calculateMonth(state).balancesFinalPence[CREDIT_POT]).toBe(61300); // 481 + 132
  });

  it('a Deposit into the same credit account still pays it down — no regression', () => {
    const state: MonthState = {
      ...month,
      entries: [transfer(CREDIT, 132, MAIN, CREDIT_POT)],
      balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base: 481, baseManual: false, annualRate: 0 }],
    };
    expect(calculateMonth(state).balancesFinalPence[CREDIT_POT]).toBe(34900); // 481 - 132
  });

  it('spending straight out of a savings account shrinks it — the opposite of a Deposit, which builds it up', () => {
    const state: MonthState = {
      ...month,
      accounts: [...month.accounts, { id: SAVINGS_ACCOUNT, name: 'Nest egg', kind: 'savings', currency: 'GBP' }],
      entries: [
        { kind: 'expense', key: 'c_withdrawal', label: 'Withdrawal', amount: 50, accountId: SAVINGS_ACCOUNT, isCustom: true, countsToward: SAVINGS_TOTAL, countsTowardDirection: 'subtract', sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
      balances: [{ key: SAVINGS_TOTAL, label: 'Nest egg', base: 500, baseManual: false, annualRate: 0 }],
    };
    expect(calculateMonth(state).balancesFinalPence[SAVINGS_TOTAL]).toBe(45000); // 500 - 50
  });
});

describe('defaultExpenseLink', () => {
  it("links a credit or mortgage account's expense to its own pot, to add rather than pay down", () => {
    expect(defaultExpenseLink({ id: CREDIT, kind: 'credit' })).toEqual({ countsToward: CREDIT_POT, countsTowardDirection: 'add' });
    expect(defaultExpenseLink({ id: 'home', kind: 'mortgage' })).toEqual({ countsToward: depositBalanceKey('home'), countsTowardDirection: 'add' });
  });

  it("links a savings or investments account's expense to its own pot, to subtract rather than build up", () => {
    expect(defaultExpenseLink({ id: 'nest', kind: 'savings' })).toEqual({ countsToward: depositBalanceKey('nest'), countsTowardDirection: 'subtract' });
    expect(defaultExpenseLink({ id: 'fund', kind: 'investments' })).toEqual({ countsToward: depositBalanceKey('fund'), countsTowardDirection: 'subtract' });
  });

  it('leaves a spending account alone — its expenses are real spending, not a pot movement', () => {
    expect(defaultExpenseLink({ id: MAIN, kind: 'current' })).toEqual({ countsToward: null, countsTowardDirection: null });
    expect(defaultExpenseLink({ id: 'wallet', kind: 'cash' })).toEqual({ countsToward: null, countsTowardDirection: null });
  });
});

describe('syncExpensePotLinks', () => {
  it('retroactively links an existing expense that predates this rule, on a credit account', () => {
    const state: MonthState = {
      ...month,
      entries: [
        { kind: 'expense', key: 'c_boots', label: 'Boots', amount: 132, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
    };
    syncExpensePotLinks(state);
    expect(state.entries[0].countsToward).toBe(CREDIT_POT);
    expect(state.entries[0].countsTowardDirection).toBe('add');
  });

  it('does not overwrite an expense already linked elsewhere, e.g. a custom pot made with "Create a pot"', () => {
    const customPot = customPotKey('c_boots');
    const state: MonthState = {
      ...month,
      entries: [
        { kind: 'expense', key: 'c_boots', label: 'Boots', amount: 132, accountId: CREDIT, isCustom: true, countsToward: customPot, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
    };
    syncExpensePotLinks(state);
    expect(state.entries[0].countsToward).toBe(customPot);
    expect(state.entries[0].countsTowardDirection).toBeNull();
  });

  it('leaves a spending account expense untouched', () => {
    const state: MonthState = {
      ...month,
      entries: [
        { kind: 'expense', key: 'c_lunch', label: 'Lunch', amount: 10, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
    };
    syncExpensePotLinks(state);
    expect(state.entries[0].countsToward).toBeNull();
  });
});

describe('a month that already exists keeps its own lines', () => {
  const SAVINGS = 'savings-account';
  /** November with the Savings and Credit card expenses moved off the main account. */
  const rearranged = (): MonthState => {
    const next = structuredClone(month);
    next.accounts.push({ id: SAVINGS, name: 'Savings', kind: 'savings', currency: 'GBP'});
    for (const e of next.entries) if (e.key === 'savings') e.accountId = SAVINGS;
    for (const e of next.entries) if (e.key === 'credit_card') e.accountId = CREDIT;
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
    expect(fresh.entries.find((e) => e.key === 'credit_card')!.accountId).toBe(CREDIT);
    expect(fresh.accounts.map((a) => a.id)).toEqual([MAIN, CREDIT, SAVINGS]);
  });

  it('gives it a line the source has, at zero, and leaves out one the source has dropped', () => {
    const source = structuredClone(month);
    source.entries = source.entries.filter((e) => e.key !== 'c_massage');
    source.entries.push({ kind: 'expense', key: 'c_dentist', label: 'Dentist', amount: 90, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null });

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
    december.entries.push({ kind: 'expense', key: 'c_december_only', label: 'Christmas', amount: 300, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null });
    const before = structuredClone(december);

    // Saving November is the only thing that used to rewrite December. Nothing does now, so the
    // only functions that copy lines are the ones the user asks for by name.
    const november = rearranged();
    november.entries.push({ kind: 'expense', key: 'c_november_only', label: 'MOT', amount: 60, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null });

    expect(december).toEqual(before);
    expect(december.entries.find((e) => e.key === 'c_december_only')).toBeDefined();
    expect(december.entries.find((e) => e.key === 'c_november_only')).toBeUndefined();
  });
});

describe('copy previous month', () => {
  /** Last month, with a second income box and a custom expense the user added by hand. */
  const previous = (): MonthState => {
    const last = structuredClone({ ...month, month: '2026-10' });
    last.entries.push(
      { kind: 'income', key: 'c_freelance1', label: 'Freelance', amount: 640, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'c_dentist1', label: 'Dentist', amount: 90, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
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
    expect(current.entries.find((e) => e.key === 'c_dentist1')!.accountId).toBe(CREDIT);
  });

  it('adds an account last month used so a copied line has somewhere to sit', () => {
    const current = emptied();
    const last = previous();
    last.accounts.push({ id: 'savings-account', name: 'Savings', kind: 'savings', currency: 'GBP'});
    last.entries.find((e) => e.key === 'savings')!.accountId = 'savings-account';
    current.accounts = current.accounts.filter((a) => a.id !== 'savings-account');

    fillFromMonth(current, last);

    expect(current.accounts.some((a) => a.id === 'savings-account')).toBeTrue();
    expect(current.entries.find((e) => e.key === 'savings')!.accountId).toBe('savings-account');
  });

  it('does not end up with a duplicate "Main account" when this month only had one under a freshly-minted id', () => {
    // A brand new month skeleton mints its own id for its default account (createEmptyMonth);
    // the full resync below replaces accounts and entries outright with "last"'s, so the
    // freshly-minted id and its account do not stick around alongside the real one.
    const current = emptied();
    current.accounts = [{ id: 'fresh-main-id', name: 'Main account', kind: 'current', currency: 'GBP' }, ...current.accounts.filter((a) => a.id !== MAIN)];
    for (const e of current.entries) if (e.accountId === MAIN) e.accountId = 'fresh-main-id';

    fillFromMonth(current, previous());

    expect(current.accounts.filter((a) => a.name === 'Main account').length).toBe(1);
    expect(current.accounts.some((a) => a.id === 'fresh-main-id')).toBeFalse();
    expect(current.entries.find((e) => e.key === 'main_income')!.accountId).toBe(MAIN);
  });

  it("drops a target account the source doesn't have, ending up with exactly source's accounts and not a merged superset", () => {
    const current = emptied();
    // A stray account left over on this month — e.g. the bare default account "Reset month"
    // plants — that last month's save no longer uses at all.
    current.accounts.push({ id: 'stray-account', name: 'Leftover default', kind: 'current', currency: 'GBP' });

    const last = previous();
    fillFromMonth(current, last);

    expect(current.accounts.map((a) => a.id)).toEqual(last.accounts.map((a) => a.id));
    expect(current.accounts.some((a) => a.id === 'stray-account')).toBeFalse();
  });

  it('is a full resync, not a merge: drops a line only this month has, and reseeds the carried balances from what the previous month finishes at', () => {
    const current = emptied();
    current.entries.push({ kind: 'income', key: 'c_bonus1', label: 'Bonus', amount: 250, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null });
    current.balances = current.balances.map((b) => ({ ...b, base: 1234, baseManual: true }));

    const last = previous();
    const finals = calculateMonth(last).balancesFinalPence;
    fillFromMonth(current, last);

    expect(current.entries.find((e) => e.key === 'c_bonus1')).toBeUndefined();
    expect(current.balances.map((b) => b.base)).toEqual(last.balances.map((b) => (finals[b.key] ?? 0) / 100));
    expect(current.balances.every((b) => !b.baseManual)).toBeTrue();
  });

  it("seeds a reset month's empty balances from what the previous month finishes at, instead of leaving every pot at zero", () => {
    // What "Reset month" leaves behind (createEmptyMonth's balances: []) — this is the one path
    // where fillFromMonth is the only thing that ever puts a real starting balance back.
    const current = emptied();
    current.balances = [];

    const last = previous();
    const finals = calculateMonth(last).balancesFinalPence;
    fillFromMonth(current, last);

    expect(current.balances.map((b) => b.key)).toEqual(last.balances.map((b) => b.key));
    expect(current.balances.map((b) => b.base)).toEqual(last.balances.map((b) => (finals[b.key] ?? 0) / 100));
  });

  it('drops a box that this month only has because an earlier carry-forward planted it, once the previous month deletes and saves without it — the reported bug', () => {
    // This month already carries a stale "Netflix" box from before it was ever removed upstream.
    const current = emptied();
    current.entries.push({ kind: 'expense', key: 'c_netflix1', label: 'Netflix', amount: 0, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null });
    // The previous month no longer has it: the user deleted it there and saved.
    const last = previous();

    fillFromMonth(current, last);

    expect(current.entries.find((e) => e.key === 'c_netflix1')).toBeUndefined();
  });
});

describe('income boxes that move a total', () => {
  const income = (key: string, amount: number, countsToward: Entry['countsToward'], countsTowardDirection: 'add' | 'subtract' | null) =>
    ({ kind: 'income' as const, key, label: key, amount, accountId: MAIN, isCustom: true, countsToward, countsTowardDirection, sourceAccountId: null, destAmount: null, fxRateMicros: null });

  /** Only the card pot, so the arithmetic is easy to read. Mirrors backend/tests/test_summary.py. */
  const withIncome = (...entries: ReturnType<typeof income>[]): MonthState => ({
    ...month,
    entries,
    balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base: 676, baseManual: false, annualRate: 0 }],
  });

  it('takes a refund off the credit card, counted in and straight back out', () => {
    const totals = calculateMonth(withIncome(income('c_refunds', 195, CREDIT_POT, 'subtract')));
    expect(totals.balancesFinalPence[CREDIT_POT]).toBe(67600 - 19500);
    expect(totals.incomePence).toBe(19500);
    expect(totals.outgoingPence).toBe(19500);
    expect(totals.remainingPence).toBe(0);
  });

  it('leaves pocket money alone, where counting it once would spend it twice', () => {
    const plain = income('main_income', 3784, null, null);
    const earmarked = income('c_refunds', 195, CREDIT_POT, 'subtract');
    const withRent: MonthState = { ...withIncome(plain, earmarked) };
    withRent.entries = [...withRent.entries, { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: MAIN, isCustom: false, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null }];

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

  it('keeps a typed transfer separate from earmarked income on the same account', () => {
    // Revolut is funded by Barclays, which types in 1,949 to cover Revolut's own expenses, while
    // a 347 refund lands in Revolut earmarked for the card. The earmarked refund neither inflates
    // nor deflates the typed figure.
    const funded: MonthState = {
      ...month,
      accounts: [
        { id: MAIN, name: 'Barclays', kind: 'current', currency: 'GBP'},
        { id: CREDIT, name: 'Revolut', kind: 'current', currency: 'GBP'},
      ],
      entries: [
        income('c_refunds', 347, CREDIT_POT, 'subtract'),
        { kind: 'expense', key: 'c_bits', label: 'Bits', amount: 1949, accountId: CREDIT, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
        { kind: 'transfer', key: transferEntryKey(CREDIT), label: 'Deposit', amount: 1949, accountId: CREDIT, isCustom: false, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      ],
      balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base: 676, baseManual: false, annualRate: 0 }],
    };
    funded.entries[0] = { ...funded.entries[0], accountId: CREDIT };

    const revolut = accountTotals(calculateMonth(funded), CREDIT);
    expect(revolut.transferInPence).toBe(194900);
    // 676 starting + 34,700 in + 194,900 moved - 194,900 out - 34,700 spoken for: a current or cash
    // account's own starting balance joins Remaining, same as it joins its own pot.
    expect(revolut.availablePence).toBe(67600);
  });

  it('can add to the same total instead', () => {
    const totals = calculateMonth(withIncome(income('c_refunds', 195, CREDIT_POT, 'add')));
    expect(totals.balancesFinalPence[CREDIT_POT]).toBe(67600 + 19500);
  });

  it('falls back to the pot\'s own direction when the box does not say', () => {
    expect(calculateMonth(withIncome(income('c_x', 195, CREDIT_POT, null))).balancesFinalPence[CREDIT_POT]).toBe(67600 - 19500);
  });

  it('leaves the totals alone when the box counts toward nothing', () => {
    expect(calculateMonth(withIncome(income('c_x', 195, null, null))).balancesFinalPence[CREDIT_POT]).toBe(67600);
  });

  it('adds up several boxes pointing at one total', () => {
    const totals = calculateMonth(
      withIncome(income('c_remaining', 150, CREDIT_POT, 'subtract'), income('c_refunds', 195, CREDIT_POT, 'subtract')),
    );
    expect(totals.balancesFinalPence[CREDIT_POT]).toBe(67600 - 15000 - 19500);
  });

  it('sends the direction to the server alongside the total', () => {
    const payload = buildMonthPayload(withIncome(income('c_refunds', 195, CREDIT_POT, 'subtract')));
    expect(payload.entries[0].meta).toEqual({ countsToward: CREDIT_POT, countsTowardDirection: 'subtract' });
  });
});

describe('a custom pot made with "Create a pot"', () => {
  const potKey = customPotKey('c_holiday_fund');

  it('grows exactly like any other pot once an expense counts toward it', () => {
    const withPot: MonthState = {
      ...month,
      entries: [{ kind: 'expense', key: 'c_holiday_fund', label: 'Holiday fund', amount: 150, accountId: MAIN, isCustom: true, countsToward: potKey, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null }],
      balances: [{ key: potKey, label: 'Holiday fund', base: 1000, baseManual: false, annualRate: 0 }],
    };
    const totals = calculateMonth(withPot);
    expect(totals.balancesDeltaPence[potKey]).toBe(15000);
    expect(totals.balancesFinalPence[potKey]).toBe(100000 + 15000);
    expect(totals.outgoingPence).toBe(15000); // an ordinary expense, counted once
  });

  it('is not fed by an expense merely named or keyed the same — only its own countsToward does that', () => {
    const notLinked: MonthState = {
      ...month,
      entries: [{ kind: 'expense', key: 'c_holiday_fund', label: 'Holidays', amount: 150, accountId: MAIN, isCustom: true, countsToward: null, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null }],
      balances: [{ key: potKey, label: 'Holiday fund', base: 1000, baseManual: false, annualRate: 0 }],
    };
    expect(calculateMonth(notLinked).balancesDeltaPence[potKey]).toBe(0);
  });
});

describe('syncCustomPotBalances', () => {
  const potKey = customPotKey('c_holiday_fund');

  it('leaves a pot alone while the expense that made it still exists', () => {
    const state: MonthState = {
      ...structuredClone(month),
      entries: [...structuredClone(month.entries), { kind: 'expense', key: 'c_holiday_fund', label: 'Holiday fund', amount: 0, accountId: MAIN, isCustom: true, countsToward: potKey, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null }],
      balances: [...structuredClone(month.balances), { key: potKey, label: 'Holiday fund', base: 500, baseManual: false, annualRate: 0 }],
    };
    expect(syncCustomPotBalances(state)).toBe(false);
    expect(state.balances.some((b) => b.key === potKey)).toBe(true);
  });

  it('drops a pot once the expense that made it is removed, even if it no longer counts toward it', () => {
    const state: MonthState = {
      ...structuredClone(month),
      balances: [...structuredClone(month.balances), { key: potKey, label: 'Holiday fund', base: 500, baseManual: false, annualRate: 0 }],
    };
    expect(syncCustomPotBalances(state)).toBe(true);
    expect(state.balances.some((b) => b.key === potKey)).toBe(false);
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
    expect(totals.balancesDeltaPence).toEqual({ [SAVINGS_POT]: 0, [TAX_POT]: 0, [CREDIT_POT]: 0 });
    expect(totals.balancesFinalPence).toEqual({ [SAVINGS_POT]: 50000, [TAX_POT]: 10000, [CREDIT_POT]: 90000 });
  });

  it('keeps a starting figure the user typed in', () => {
    const cleared = structuredClone(month);
    cleared.balances[0] = { key: SAVINGS_POT, label: 'Savings', base: 1234, baseManual: true, annualRate: 0 };
    clearAmounts(cleared);
    expect(calculateMonth(cleared).balancesFinalPence[SAVINGS_POT]).toBe(123400);
  });
});

describe('moving an expense between accounts', () => {
  const keys = (state: MonthState, accountId: string) =>
    state.entries.filter((e) => e.kind === 'expense' && e.accountId === accountId).map((e) => e.key);

  it('drops a line into another account, keeping its amount', () => {
    const state = structuredClone(month);
    expect(moveExpense(state, 'rent', CREDIT, null)).toBe(true);
    expect(keys(state, CREDIT)).toEqual(['c_massage', 'rent']);
    expect(keys(state, MAIN)).toEqual(['groceries', 'savings', 'tax', 'credit_card']);
    expect(state.entries.find((e) => e.key === 'rent')?.amount).toBe(1000);
    // Only where the line sits changes, not what it is; moving it never touches its own account's
    // Out. CREDIT is not funded here though, so Rent landing there — unlinked, on a credit-kind
    // account nothing pays into — stops counting toward the whole month's pocket money, the same
    // as CREDIT's own Massage already does not.
    expect(calculateMonth(state).outgoingPence).toBe(calculateMonth(month).outgoingPence - 100000);
    expect(accountTotals(calculateMonth(state), CREDIT).outgoingPence).toBe(5000 + 100000);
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
    expect(moveExpense(state, 'main_income', CREDIT, null)).toBe(false); // income is not draggable
    expect(moveExpense(state, 'nope', CREDIT, null)).toBe(false);
    expect(moveExpense(state, 'rent', 'gone', null)).toBe(false);
    expect(state).toEqual(month);
  });

  it('is sent to the server as the new order, so the move survives a save', () => {
    const state = structuredClone(month);
    moveExpense(state, 'rent', CREDIT, 'c_massage');
    const moved = buildMonthPayload(state).entries.find((e) => e.key === 'rent');
    expect(moved?.accountId).toBe(CREDIT);
    expect(moved?.position).toBe(buildMonthPayload(state).entries.findIndex((e) => e.key === 'c_massage') - 1);
  });

  it('stays in its own month, leaving the months after it as they are', () => {
    const state = structuredClone(month);
    const december = structuredClone({ ...month, month: '2026-12' });
    const before = structuredClone(december);
    moveExpense(state, 'rent', CREDIT, null);
    expect(state.entries.find((e) => e.key === 'rent')?.accountId).toBe(CREDIT);
    expect(december).toEqual(before);
  });
});

describe('moving a Deposit line between accounts', () => {
  const SAVINGS = 'savings-account';
  const SAVINGS_TOTAL = depositBalanceKey(SAVINGS);
  const CREDIT_TOTAL = depositBalanceKey(CREDIT);
  const withDeposits: MonthState = {
    ...month,
    accounts: [...month.accounts, { id: SAVINGS, name: 'Trading 212', kind: 'savings', currency: 'GBP' }],
    entries: [
      ...month.entries,
      transfer(CREDIT, 50, MAIN, CREDIT_TOTAL),
      { ...transfer(SAVINGS, 30, MAIN, SAVINGS_TOTAL), key: 'transfer_second' },
      { ...transfer(SAVINGS, 70, MAIN, SAVINGS_TOTAL), key: 'transfer_third' },
    ],
  };
  const keys = (state: MonthState, accountId: string) =>
    state.entries.filter((e) => e.kind === 'transfer' && e.accountId === accountId).map((e) => e.key);

  it('reorders within the same account, in front of the line dropped on', () => {
    const state = structuredClone(withDeposits);
    expect(moveDeposit(state, 'transfer_third', SAVINGS, 'transfer_second')).toBe(true);
    expect(keys(state, SAVINGS)).toEqual(['transfer_third', 'transfer_second']);
  });

  it('drops a line into another account, re-pointing its pot link at the new account', () => {
    const state = structuredClone(withDeposits);
    expect(moveDeposit(state, 'transfer_second', CREDIT, null)).toBe(true);
    expect(keys(state, SAVINGS)).toEqual(['transfer_third']);
    expect(keys(state, CREDIT)).toEqual([transferEntryKey(CREDIT), 'transfer_second']);
    const moved = state.entries.find((e) => e.key === 'transfer_second');
    expect(moved?.accountId).toBe(CREDIT);
    expect(moved?.countsToward).toBe(CREDIT_TOTAL);
    expect(moved?.amount).toBe(30); // only where it sits, and what it counts toward, changes
  });

  it('leaves a line pointed elsewhere alone when moved, since the user chose that link themselves', () => {
    const state = structuredClone(withDeposits);
    const custom = state.entries.find((e) => e.key === 'transfer_second')!;
    custom.countsToward = customPotKey('rent'); // a pot the user picked, not the default account link
    expect(moveDeposit(state, 'transfer_second', CREDIT, null)).toBe(true);
    expect(state.entries.find((e) => e.key === 'transfer_second')?.countsToward).toBe(customPotKey('rent'));
  });

  it('answers false, and changes nothing, when the line is dropped where it already is', () => {
    const state = structuredClone(withDeposits);
    expect(moveDeposit(state, 'transfer_second', SAVINGS, 'transfer_third')).toBe(false);
    expect(moveDeposit(state, 'transfer_second', SAVINGS, 'transfer_second')).toBe(false);
    expect(moveDeposit(state, 'transfer_third', SAVINGS, null)).toBe(false);
    expect(state).toEqual(withDeposits);
  });

  it('leaves the month alone for an unknown line or account', () => {
    const state = structuredClone(withDeposits);
    expect(moveDeposit(state, 'rent', SAVINGS, null)).toBe(false); // an expense is not a Deposit line
    expect(moveDeposit(state, 'nope', SAVINGS, null)).toBe(false);
    expect(moveDeposit(state, 'transfer_second', 'gone', null)).toBe(false);
    expect(state).toEqual(withDeposits);
  });
});

describe('moving an account', () => {
  const POT = 'pot';
  const withThree: MonthState = {
    ...month,
    accounts: [...month.accounts, { id: POT, name: 'Trading 212', kind: 'savings', currency: 'GBP' }],
  };
  const ids = (state: MonthState) => state.accounts.map((a) => a.id);

  it('moves one account before another, leaving the rest in place', () => {
    const state = structuredClone(withThree);
    expect(moveAccount(state, POT, MAIN)).toBe(true);
    expect(ids(state)).toEqual([POT, MAIN, CREDIT]);
  });

  it('sends an account to the end of the list', () => {
    const state = structuredClone(withThree);
    expect(moveAccount(state, MAIN, null)).toBe(true);
    expect(ids(state)).toEqual([CREDIT, POT, MAIN]);
  });

  it('changes nothing about the account itself: its lines and totals all travel with it', () => {
    const state = structuredClone(withThree);
    const before = structuredClone(state.accounts.find((a) => a.id === MAIN));
    moveAccount(state, MAIN, null);
    expect(state.accounts.find((a) => a.id === MAIN)).toEqual(before);
    expect(state.entries.filter((e) => e.accountId === MAIN)).toEqual(month.entries.filter((e) => e.accountId === MAIN));
  });

  it('answers false, and changes nothing, when dropped where it already is', () => {
    // withThree is ordered [MAIN, CREDIT, POT].
    const state = structuredClone(withThree);
    expect(moveAccount(state, MAIN, CREDIT)).toBe(false); // already right before CREDIT
    expect(moveAccount(state, CREDIT, POT)).toBe(false); // already right before POT
    expect(moveAccount(state, POT, null)).toBe(false); // already last
    expect(moveAccount(state, MAIN, MAIN)).toBe(false); // before itself
    expect(state).toEqual(withThree);
  });

  it('leaves the list alone for an unknown account', () => {
    const state = structuredClone(withThree);
    expect(moveAccount(state, 'gone', MAIN)).toBe(false);
    expect(state).toEqual(withThree);
  });

  it('is sent to the server as the new order, so the move survives a save', () => {
    const state = structuredClone(withThree);
    moveAccount(state, POT, MAIN);
    const sent = buildMonthPayload(state).accounts;
    expect(sent.map((a) => a.id)).toEqual([POT, MAIN, CREDIT]);
    expect(sent.map((a) => a.position)).toEqual([0, 1, 2]);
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
    countsToward: CREDIT_POT,
    countsTowardDirection: 'subtract',
    sourceAccountId: null,
    destAmount: null,
    fxRateMicros: null,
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
    expect(calculateMonth(november).balancesFinalPence[CREDIT_POT]).toBe(40500);

    const december = nextMonth(november);
    expect(december.entries.find((e) => e.key === 'c_refunds')?.amount).toBe(0);
    expect(december.entries.find((e) => e.key === 'main_income')?.amount).toBe(3000);
    // December starts at what November left and stays there until something is entered.
    const totals = calculateMonth(december);
    expect(totals.balancesDeltaPence[CREDIT_POT]).toBe(0);
    expect(totals.balancesFinalPence[CREDIT_POT]).toBe(40500);
  });

  it('takes December\'s own card payment off that carried figure, and nothing else', () => {
    const november: MonthState = { ...structuredClone(month), entries: [...structuredClone(month.entries), { ...refund }] };
    const december = nextMonth(november);
    const payment = december.entries.find((e) => e.key === 'credit_card');
    if (payment) payment.amount = 200;
    expect(calculateMonth(december).balancesFinalPence[CREDIT_POT]).toBe(40500 - 20000);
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
    accounts: [{ id: MAIN, name: 'Main account', kind: 'current', currency: 'GBP'}],
    entries: [
      // The direction is explicit here (the fixture has no credit-kind account to default
      // the reducing direction from), matching exactly how a card payment always behaves.
      { kind: 'expense', key: 'credit_card', label: 'Credit card', amount: payment, accountId: MAIN, isCustom: true, countsToward: CREDIT_POT, countsTowardDirection: 'subtract' , sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'income', key: 'c_refunds', label: 'Refunds', amount: refund, accountId: MAIN, isCustom: true, countsToward: CREDIT_POT, countsTowardDirection: 'subtract' , sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [{ key: CREDIT_POT, label: 'Credit card remaining', base, baseManual: manual, annualRate: 0 }],
  });

  it('corrects a start stored before the income box counted toward the card', () => {
    // November really ends at 1,028 - 200 - 347 = 481, but December was stored starting at 828:
    // the figure November had before its income boxes moved the card.
    const november = card('2026-11', 1028, 200, 347);
    const december = card('2026-12', 828, 200, 0);
    rebaseFromPreviousMonths([december, november]);
    expect(december.balances[0].base).toBe(481);
    expect(calculateMonth(december).balancesFinalPence[CREDIT_POT]).toBe(28100);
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
  const MORTGAGE_ACCOUNT = 'mortgage-account';
  const MORTGAGE_TOTAL = depositBalanceKey(MORTGAGE_ACCOUNT);
  const mortgageAccounts = [
    { id: MAIN, name: 'Main account', kind: 'current' as const, currency: 'GBP' as const },
    { id: MORTGAGE_ACCOUNT, name: 'Mortgage', kind: 'mortgage' as const, currency: 'GBP' as const },
  ];

  const mortgage = (payment: number, rate = 2.91, base = 205733): MonthState => ({
    month: '2026-11',
    revision: 1,
    accounts: mortgageAccounts,
    entries: [transfer(MORTGAGE_ACCOUNT, payment, MAIN, MORTGAGE_TOTAL)],
    balances: [{ key: MORTGAGE_TOTAL, label: 'Mortgage', base, baseManual: true, annualRate: rate }],
  });

  it('works out a month of interest from the annual rate', () => {
    // 2.91% of £205,733 a year, accrued daily (actual/365) over November's 30 days:
    // 20,573,300p * 2.91 * 30 / 36500 = 49,207p (£492.07) — a few pounds less than a flat twelfth.
    expect(monthlyInterestPence({ key: MORTGAGE_TOTAL, base: 205733, annualRate: 2.91 }, mortgageAccounts, '2026-11')).toBe(
      49207,
    );
    expect(monthlyInterestPence({ key: MORTGAGE_TOTAL, base: 205733, annualRate: 0 }, mortgageAccounts, '2026-11')).toBe(0);
    expect(monthlyInterestPence({ key: MORTGAGE_TOTAL, base: -5000, annualRate: 2.91 }, mortgageAccounts, '2026-11')).toBe(
      0,
    ); // nothing owed
    // Only a mortgage is split: every other kind of pot takes a payment in full.
    expect(monthlyInterestPence({ key: CREDIT_POT, base: 205733, annualRate: 2.91 }, month.accounts, '2026-11')).toBe(0);
  });

  it('identifies a mortgage-kind pot as reducing and interest-bearing, and a custom pot as neither', () => {
    expect(isReducingBalance(MORTGAGE_TOTAL, mortgageAccounts)).toBe(true);
    expect(isInterestBearing(MORTGAGE_TOTAL, mortgageAccounts)).toBe(true);
    expect(isReducingBalance(SAVINGS_POT, mortgageAccounts)).toBe(false);
    expect(isInterestBearing(SAVINGS_POT, mortgageAccounts)).toBe(false);
  });

  it('takes the interest out of the payment and puts the rest against the debt', () => {
    // mortgage() dates this '2026-11' (30 days): 20,573,300p * 2.91 * 30 / 36500 = 49,207p.
    const totals = calculateMonth(mortgage(900));
    expect(totals.balancesInterestPence[MORTGAGE_TOTAL]).toBe(49207);
    expect(totals.balancesFinalPence[MORTGAGE_TOTAL]).toBe(20573300 - 40793); // £407.93 of capital
    expect(totals.outgoingPence).toBe(90000); // paying the mortgage down leaves pocket money too
  });

  it('charges the interest once, however many payments go in', () => {
    const state = mortgage(900);
    state.entries.push({ kind: 'expense', key: 'c_overpay', label: 'Overpayment', amount: 100, accountId: MAIN, isCustom: true, countsToward: MORTGAGE_TOTAL, countsTowardDirection: null , sourceAccountId: null, destAmount: null, fxRateMicros: null });
    expect(calculateMonth(state).balancesInterestPence[MORTGAGE_TOTAL]).toBe(49207);
    expect(calculateMonth(state).balancesFinalPence[MORTGAGE_TOTAL]).toBe(20573300 + 49207 - 100000);
  });

  it('charges nothing in a month that pays nothing, so an empty month never grows the debt', () => {
    const totals = calculateMonth(mortgage(0));
    expect(totals.balancesInterestPence[MORTGAGE_TOTAL]).toBe(0);
    expect(totals.balancesFinalPence[MORTGAGE_TOTAL]).toBe(20573300);
  });

  it('grows the debt when the payment does not cover the interest', () => {
    expect(calculateMonth(mortgage(100)).balancesFinalPence[MORTGAGE_TOTAL]).toBe(20573300 + 49207 - 10000);
  });

  it('puts the whole payment against a pot with no rate, as before', () => {
    const totals = calculateMonth(mortgage(900, 0));
    expect(totals.balancesInterestPence[MORTGAGE_TOTAL]).toBe(0);
    expect(totals.balancesFinalPence[MORTGAGE_TOTAL]).toBe(20573300 - 90000);
  });

  it('sends the rate to the server in basis points', () => {
    expect(buildMonthPayload(mortgage(900)).balances[0].annualRateBp).toBe(291);
    expect(buildMonthPayload(mortgage(900, 0)).balances[0].annualRateBp).toBe(0);
  });

  // Daily accrual (actual/365) over November's 30 days, not the flat-twelfth amortisation-table
  // convention: I = 20,000,000p x 4.5 x 30 / 36500 = 73,973p.
  it('accrues daily over the month: £200,000 at 4.5%, paying £1,265.30', () => {
    const totals = calculateMonth(mortgage(1265.3, 4.5, 200000));
    expect(totals.balancesInterestPence[MORTGAGE_TOTAL]).toBe(73973);
    expect(totals.balancesDeltaPence[MORTGAGE_TOTAL]).toBe(-52557); // C = 1,265.30 - 739.73
    expect(totals.balancesFinalPence[MORTGAGE_TOTAL]).toBe(19947443); // £199,474.43 still owing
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
      months.push(totals.balancesInterestPence[MORTGAGE_TOTAL]);
      base = totals.balancesFinalPence[MORTGAGE_TOTAL] / 100;
    }
    expect(months).toEqual([49207, 49109, 49011]); // interest falls as the balance does
    expect(Math.round(base)).toBe(204506);
  });
});

/**
 * Pocket money remaining is, by the app's own definition (see the info dialog), total income
 * minus everything that went out — including what went into a pot. Spendable money only ever
 * sits in a spending (current or cash) account, so this must always agree with `remainingPence`:
 * barring legacy data (a built-in balance key, or an old money-in line — see `linkedBalance`),
 * nothing should be able to leave pocket money without also leaving some spending account's own
 * Remaining, or vice versa.
 */
function spendingAccountsAvailablePence(totals: MonthTotals, accounts: Account[]): number {
  return accounts
    .filter((a) => SPENDING_POT_KINDS.has(a.kind))
    .reduce((sum, a) => sum + accountTotals(totals, a.id).availablePence, 0);
}

describe("pocket money remaining agrees with every spending account's own Remaining", () => {
  // Barclays (current) and Revolut (cash) are the only two spending accounts. Barclays funds
  // Revolut directly (spending feeding spending), and also funds a Mortgage account on its own.
  // Revolut in turn funds a Natwest credit card — which also carries its own card purchase,
  // entered straight onto it rather than routed through a Deposit. Revolut's own TAX and TUNISIA
  // expenses are each put "In a pot" of their own with "Create a pot".
  const BARCLAYS = 'barclays';
  const REVOLUT = 'revolut';
  const NATWEST = 'natwest';
  const MORTGAGE = 'mortgage_acct';
  const TAX_POT = customPotKey('tax');
  const TUNISIA_POT = customPotKey('tunisia');
  const NATWEST_POT = depositBalanceKey(NATWEST);
  const MORTGAGE_POT = depositBalanceKey(MORTGAGE);

  const state: MonthState = {
    month: '2026-11',
    revision: 1,
    accounts: [
      { id: BARCLAYS, name: 'Barclays', kind: 'current', currency: 'GBP' },
      { id: REVOLUT, name: 'Revolut', kind: 'cash', currency: 'GBP' },
      { id: NATWEST, name: 'Natwest', kind: 'credit', currency: 'GBP' },
      { id: MORTGAGE, name: 'Mortgage', kind: 'mortgage', currency: 'GBP' },
    ],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 3000, accountId: BARCLAYS, isCustom: false, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'rent', label: 'Rent', amount: 1000, accountId: BARCLAYS, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'tax', label: 'TAX', amount: 200, accountId: REVOLUT, isCustom: true, countsToward: TAX_POT, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'tunisia', label: 'TUNISIA', amount: 84, accountId: REVOLUT, isCustom: true, countsToward: TUNISIA_POT, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'expense', key: 'groceries', label: 'Groceries', amount: 50, accountId: REVOLUT, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      // Barclays funding Revolut: a spending account feeding another spending account.
      transfer(REVOLUT, 500, BARCLAYS, depositBalanceKey(REVOLUT)),
      // Revolut funding the Natwest credit card: spending feeding a pot account.
      transfer(NATWEST, 100, REVOLUT, NATWEST_POT),
      // A purchase made directly on the card — never routed through anyone's Deposit.
      { kind: 'expense', key: 'natwest_purchase', label: 'Purchase', amount: 345, accountId: NATWEST, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      // Barclays funding the Mortgage directly, without going through Revolut.
      transfer(MORTGAGE, 200, BARCLAYS, MORTGAGE_POT),
    ],
    balances: [
      { key: depositBalanceKey(BARCLAYS), label: 'Barclays', base: 0, baseManual: true, annualRate: 0 },
      { key: depositBalanceKey(REVOLUT), label: 'Revolut', base: 0, baseManual: true, annualRate: 0 },
      { key: NATWEST_POT, label: 'Natwest', base: 0, baseManual: false, annualRate: 0 },
      { key: MORTGAGE_POT, label: 'Mortgage', base: 0, baseManual: false, annualRate: 0 },
      { key: TAX_POT, label: 'Tax', base: 0, baseManual: false, annualRate: 0 },
      { key: TUNISIA_POT, label: 'Tunisia', base: 0, baseManual: false, annualRate: 0 },
    ],
  };

  it("never lets a credit card's own purchase leave pocket money twice — once itself, and again when Revolut's Deposit pays it", () => {
    const totals = calculateMonth(state);
    expect(spendingAccountsAvailablePence(totals, state.accounts)).toBe(totals.remainingPence);
  });

  it("still agrees once the card's purchase is explicitly put in a pot of its own with \"In a pot\"", () => {
    // Linking the purchase to a custom pot (the same "In a pot" a spending account's expense can
    // use) is the one way an unfunded line on a pot account is still meant to count once, on
    // purpose — and the invariant has to hold then too.
    const linked: MonthState = {
      ...state,
      entries: state.entries.map((e) => (e.key === 'natwest_purchase' ? { ...e, countsToward: customPotKey('natwest_purchase') } : e)),
      balances: [...state.balances, { key: customPotKey('natwest_purchase'), label: 'Purchase', base: 0, baseManual: false, annualRate: 0 }],
    };
    const totals = calculateMonth(linked);
    expect(spendingAccountsAvailablePence(totals, linked.accounts)).toBe(totals.remainingPence);
  });

  it('folds a nonzero starting balance into pocket money, so it diverges from income minus outgoing', () => {
    // Barclays starts the month holding £150, Revolut £195: money already sitting there before any
    // income or expense this month touches it, but still spendable right now. The flow-only
    // definition (income - outgoing) has no way to see it; the fold does.
    const funded: MonthState = {
      ...state,
      balances: state.balances.map((b) =>
        b.key === depositBalanceKey(BARCLAYS)
          ? { ...b, base: 150 }
          : b.key === depositBalanceKey(REVOLUT)
            ? { ...b, base: 195 }
            : b,
      ),
    };
    const totals = calculateMonth(funded);
    const startingBalancesPence = 15000 + 19500;
    expect(totals.remainingPence).toBe(spendingAccountsAvailablePence(totals, funded.accounts));
    expect(totals.remainingPence - (totals.incomePence - totals.outgoingPence)).toBe(startingBalancesPence);
  });
});

describe('a brand new month', () => {
  it('starts with the default income boxes, no expenses and no pots', () => {
    const fresh = createEmptyMonth('2026-11');
    expect(fresh.entries.map((e) => e.key)).toEqual(['main_income', 'additional_income']);
    expect(fresh.balances).toEqual([]);
  });
});
