import { Balance, Entry, MonthState, cloneMonth, shiftMonth } from './month.model';

type Linkable = Pick<Entry, 'kind' | 'key' | 'countsToward' | 'countsTowardDirection'>;

/** Expense key -> balance it feeds. Mirror of LINKED_EXPENSES in backend/app/services/summary.py. */
export const LINKED_EXPENSES: Record<string, Balance['key']> = {
  savings: 'savings',
  tax: 'tax_saved',
  credit_card: 'credit_card',
};

/** Mirror of backend/app/services/summary.py. Keep the two in step; both are tested with the same numbers. */
export interface AccountTotals {
  incomePence: number; // real income paid in, earmarked income included
  outgoingPence: number; // real expenses paid out
  transferInPence: number; // top-up from the funding account
  availablePence: number; // income (and top-ups) minus this account's expenses and its earmarked income
}

const NO_ACCOUNT_TOTALS: AccountTotals = { incomePence: 0, outgoingPence: 0, transferInPence: 0, availablePence: 0 };

export interface MonthTotals {
  incomePence: number;
  outgoingPence: number;
  remainingPence: number; // pocket money
  balancesDeltaPence: Record<string, number>; // what the month's lines moved, interest included
  balancesInterestPence: Record<string, number>; // the interest part of that, for the UI to show
  balancesFinalPence: Record<string, number>;
  perAccount: Record<string, AccountTotals>;
}

/** A total its lines pay off (a card, a mortgage) instead of growing. Mirror of REDUCING_BALANCES. */
const REDUCING = new Set<Balance['key']>(['credit_card', 'mortgage']);

/** Which total a line feeds: a built-in expense key, or the one the user chose. Mirror of linked_balance(). */
export function linkedBalance(entry: Linkable): Balance['key'] | null {
  const builtIn = entry.kind === 'expense' ? LINKED_EXPENSES[entry.key] : undefined;
  return builtIn ?? entry.countsToward ?? null;
}

/**
 * +1 when the line grows the total, -1 when it pays it off. The line may say which way it goes,
 * which is how an income box chooses; otherwise the total decides. Mirror of balance_direction().
 */
export function balanceDirection(entry: Linkable, key: Balance['key']): 1 | -1 {
  if (entry.countsTowardDirection) return entry.countsTowardDirection === 'subtract' ? -1 : 1;
  return REDUCING.has(key) ? -1 : 1;
}

/**
 * Does this line's amount belong to the next month too, or only to the month it was entered in?
 *
 * Only plain income carries: a salary turns up again. An expense does not — each month's spending
 * is entered fresh. Neither does income that names a total: a refund that paid the credit card
 * down is a one-off, and the total it moved is already inside the figure carried into the next
 * month, so bringing the amount over as well would take it off a second time. Mirror of
 * `_carries_over` in backend/app/services/month_save.py.
 */
export function carriesToNextMonth(entry: Entry): boolean {
  return entry.kind === 'income' && linkedBalance(entry) === null;
}

/** A rate in basis points, the wire format: 2.91% a year is 291, so rates stay whole numbers. */
export function toRateBp(percent: number | null | undefined): number {
  const value = Number(percent);
  return Number.isFinite(value) && value > 0 ? Math.round(Math.min(value, 100) * 100) : 0;
}

/**
 * Pence as the page shows them: "£900" when it is whole pounds, "£498.90" when it is not. The
 * currency pipe's "1.0-2" prints £498.90 as "£498.9", which reads as a typo on a page of money.
 */
export function formatMoney(pence: number): string {
  const pounds = pence / 100;
  const digits = Number.isInteger(pounds) ? 0 : 2;
  return pounds.toLocaleString('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function toPence(pounds: number | null | undefined): number {
  const value = Number(pounds);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : 0;
}

/** Carried balances may be negative (e.g. an overpaid card), unlike entry amounts. */
export function toSignedPence(pounds: number | null | undefined): number {
  const value = Number(pounds);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}

/**
 * One month's interest on what is owed: the opening balance times a twelfth of the annual rate,
 * so 2.91% on £205,733 is £498.90. Mirror of `monthly_interest` in the backend's summary.py.
 *
 * Interest is charged on what the month opens with, before anything is paid off it — which is how
 * a lender bills it. Nothing is charged on a total with no rate, nor on one that is not in debt
 * (an overpaid card sits below zero and is owed nothing).
 */
export function monthlyInterestPence(balance: Pick<Balance, 'base' | 'annualRate'>): number {
  const rate = Number(balance.annualRate);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return Math.round((Math.max(0, toSignedPence(balance.base)) * rate) / 1200);
}

/** `deltaPence` is signed, so the total's own direction is already in it. */
function balanceFinalPence(balance: Pick<Balance, 'key' | 'base'>, deltaPence: number): number {
  return toSignedPence(balance.base) + deltaPence;
}

export function calculateMonth(state: MonthState): MonthTotals {
  let income = 0;
  let outgoing = 0;
  // i: income paid in, o: expenses paid out, e: income already spoken for by a total
  const perAccount: Record<string, { i: number; o: number; e: number }> = {};
  const bucket = (id: string) => (perAccount[id] ??= { i: 0, o: 0, e: 0 });
  const balancesDeltaPence: Record<string, number> = { savings: 0, tax_saved: 0, credit_card: 0, mortgage: 0 };
  // Totals this month put something against: only those are charged their month of interest, so a
  // month left empty does not quietly grow the mortgage before its payment has been entered.
  const paid = new Set<string>();

  for (const entry of state.entries) {
    const pence = toPence(entry.amount);
    const linked = linkedBalance(entry);
    if (entry.kind === 'expense') {
      outgoing += pence;
      bucket(entry.accountId).o += pence;
    } else {
      income += pence;
      bucket(entry.accountId).i += pence;
      if (linked) {
        // Earmarked income arrives and goes straight back out to its total, so it is counted once
        // each way and never reaches pocket money or "remaining to move". It is not an expense of
        // the account, so it must stay out of `o`, which is what sizes the transfer below.
        outgoing += pence;
        bucket(entry.accountId).e += pence;
      }
    }
    if (linked) {
      balancesDeltaPence[linked] += balanceDirection(entry, linked) * pence;
      // An empty box is a line waiting to be filled in, not a payment, so it charges no interest.
      if (pence > 0) paid.add(linked);
    }
  }

  // Transfers only move money between accounts. A funded account is topped up by exactly its own
  // expenses; month totals are untouched (the expenses already reduced income).
  const transferIn: Record<string, number> = {};
  for (const account of state.accounts) {
    if (account.fundedBy) transferIn[account.id] = bucket(account.id).o;
  }

  // Interest is added to what is owed, so a payment only comes off the debt by what is left of it
  // once the month's interest is covered: that remainder is the capital repaid.
  const balancesInterestPence: Record<string, number> = {};
  const balancesFinalPence: Record<string, number> = {};
  for (const balance of state.balances) {
    const interest = paid.has(balance.key) ? monthlyInterestPence(balance) : 0;
    balancesInterestPence[balance.key] = interest;
    balancesDeltaPence[balance.key] = (balancesDeltaPence[balance.key] ?? 0) + interest;
    balancesFinalPence[balance.key] = balanceFinalPence(balance, balancesDeltaPence[balance.key]);
  }

  return {
    incomePence: income,
    outgoingPence: outgoing,
    remainingPence: income - outgoing,
    balancesDeltaPence,
    balancesInterestPence,
    balancesFinalPence,
    perAccount: Object.fromEntries(
      Object.entries(perAccount).map(([id, v]) => [
        id,
        {
          incomePence: v.i,
          outgoingPence: v.o,
          transferInPence: transferIn[id] ?? 0,
          availablePence: v.i + (transferIn[id] ?? 0) - v.o - v.e,
        },
      ]),
    ),
  };
}

/**
 * When an already-saved month's totals change, every later month's carried-in balance moves by the
 * same amount (mirror of _shift_later_months in backend/app/services/month_save.py). The shift is
 * additive, so a starting balance set by hand with "Edit amount" survives.
 */
export function shiftLaterMonths(later: MonthState[], before: MonthState, after: MonthState): void {
  const was = calculateMonth(before).balancesFinalPence;
  const now = calculateMonth(after).balancesFinalPence;
  const deltas: Record<string, number> = {};
  for (const [key, finalPence] of Object.entries(now)) {
    const delta = finalPence - (was[key] ?? finalPence);
    if (delta !== 0) deltas[key] = delta;
  }
  for (const month of [...later].sort((x, y) => x.month.localeCompare(y.month))) {
    for (const key of Object.keys(deltas)) {
      const balance = month.balances.find((b) => b.key === key);
      if (!balance) continue;
      if (balance.baseManual) {
        // This month starts from a figure the user typed, so nothing after it moves either.
        delete deltas[key];
        continue;
      }
      balance.base = (toSignedPence(balance.base) + deltas[key]) / 100;
    }
  }
}

/**
 * Put `source`'s layout on `target`: its accounts, and which lines exist with their order, labels,
 * account and `countsToward`. Amounts stay with the target month: a line it already has keeps its
 * amount, a line it gains starts at zero, and a line `source` no longer has is dropped.
 */
export function applyLayout(target: MonthState, source: MonthState): void {
  const amounts = new Map(target.entries.map((e) => [e.key, e.amount]));
  target.accounts = source.accounts.map((a) => ({ ...a }));
  target.entries = source.entries.map((e) => ({ ...e, amount: amounts.get(e.key) ?? 0 }));
  // The rate a debt charges belongs to the debt, not to one month, so it travels with the layout.
  // The balances themselves do not: each month carries its own in from the month before it.
  for (const balance of target.balances) {
    const source_ = source.balances.find((b) => b.key === balance.key);
    if (source_) balance.annualRate = source_.annualRate;
  }
}

/**
 * Layout belongs to the user, not to one month, so saving a month puts its layout on every later
 * month — not just the next one. Dropping a line drops its amount too, so a month whose totals
 * move carries that change on to the months after it, the same way editing a saved month does.
 * Mirror of _apply_layout_to_later_months in backend/app/services/month_save.py.
 */
export function applyLayoutToLaterMonths(later: MonthState[], source: MonthState): void {
  const ordered = [...later].sort((x, y) => x.month.localeCompare(y.month));
  ordered.forEach((month, i) => {
    const before = cloneMonth(month);
    applyLayout(month, source);
    shiftLaterMonths(ordered.slice(i + 1), before, month);
  });
}

/**
 * Fill `target` in from `source`: every line of `source` with the amount it holds there, so the
 * extra income and custom expense boxes come across too and not only the built-in lines, whose
 * keys every month shares. A line only `target` has is left as it is, and so are its balances:
 * those carried in from the month before it and have nothing to do with `source`.
 */
export function fillFromMonth(target: MonthState, source: MonthState): void {
  // Any account `source` uses that `target` lacks, so every copied line has somewhere to sit.
  const accounts = new Set(target.accounts.map((a) => a.id));
  for (const account of source.accounts) {
    if (!accounts.has(account.id)) target.accounts.push({ ...account });
  }
  const copied = new Set(source.entries.map((e) => e.key));
  target.entries = [
    ...source.entries.map((e) => ({ ...e })),
    ...target.entries.filter((e) => !copied.has(e.key)),
  ];
}

/**
 * Make every carried-in starting balance agree with the month before it.
 *
 * A start that was not typed by hand *is* last month's total, so it is worked out here from the
 * month before rather than trusted: one stored by an older version of the app, or one whose
 * predecessor changed while this month was not loaded, otherwise goes on starting from a figure
 * that no longer matches what came before it, and every later month inherits the gap. Months are
 * walked in order, so a correction carries along the chain.
 *
 * A start the user typed is the source of truth and is left alone, and so is a month whose
 * predecessor is missing: nothing is known about the gap, so the stored figure stands.
 */
export function rebaseFromPreviousMonths(months: MonthState[]): void {
  const byMonth = new Map(months.map((m) => [m.month, m]));
  for (const month of [...months].sort((x, y) => x.month.localeCompare(y.month))) {
    const previous = byMonth.get(shiftMonth(month.month, -1));
    if (!previous) continue;
    const finals = calculateMonth(previous).balancesFinalPence;
    for (const balance of month.balances) {
      const final = finals[balance.key];
      if (!balance.baseManual && final !== undefined) balance.base = final / 100;
    }
  }
}

/**
 * Zero every amount on the month, income and expenses alike. The starting balances are left
 * untouched, so each total falls back to the figure the month started at — last month's total, or
 * one typed in by hand — rather than being wiped: what this month put into them is taken back off.
 */
export function clearAmounts(state: MonthState): void {
  for (const entry of state.entries) entry.amount = 0;
}

/**
 * Move an expense line into an account (the one it is already in, or another) and place it in that
 * account's list: before `beforeKey`, or last when that is null. Only where the line sits changes;
 * its label, amount and links come with it. Order is what the payload sends as `position`, so a
 * move survives a save. Answers whether anything actually moved.
 */
export function moveExpense(
  state: MonthState,
  key: string,
  accountId: string,
  beforeKey: string | null,
): boolean {
  if (key === beforeKey || !state.accounts.some((a) => a.id === accountId)) return false;
  const isExpense = (k: string) => (e: Entry) => e.kind === 'expense' && e.key === k;
  const from = state.entries.findIndex(isExpense(key));
  if (from === -1) return false;

  const [entry] = state.entries.splice(from, 1);
  const found = beforeKey === null ? -1 : state.entries.findIndex(isExpense(beforeKey));
  const to = found === -1 ? state.entries.length : found; // an unknown line, or null: go last
  if (entry.accountId === accountId && to === from) {
    state.entries.splice(from, 0, entry); // dropped where it already was
    return false;
  }
  entry.accountId = accountId;
  state.entries.splice(to, 0, entry);
  return true;
}

export function accountTotals(totals: MonthTotals, accountId: string): AccountTotals {
  return totals.perAccount[accountId] ?? NO_ACCOUNT_TOTALS;
}
