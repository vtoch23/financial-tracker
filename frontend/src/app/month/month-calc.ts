import { Balance, Entry, MonthState } from './month.model';

/** Expense key -> balance it feeds. Mirror of LINKED_EXPENSES in backend/app/services/summary.py. */
export const LINKED_EXPENSES: Record<string, Balance['key']> = {
  savings: 'savings',
  tax: 'tax_saved',
  credit_card: 'credit_card',
};

/** Mirror of backend/app/services/summary.py. Keep the two in step; both are tested with the same numbers. */
export interface AccountTotals {
  incomePence: number; // real income paid in
  outgoingPence: number; // real expenses paid out
  transferInPence: number; // top-up from the funding account
  transferOutPence: number; // moved to accounts this one funds
  availablePence: number; // income (and top-ups) minus this account's own expenses: left to move on
  netPence: number;
}

export interface MonthTotals {
  incomePence: number;
  outgoingPence: number;
  remainingPence: number; // pocket money
  balancesDeltaPence: Record<string, number>;
  balancesFinalPence: Record<string, number>;
  perAccount: Record<string, AccountTotals>;
}

const REDUCING = new Set(['credit_card']);

/** Which total an expense feeds: its built-in key, or the one the user chose. Mirror of linked_balance(). */
export function linkedBalance(entry: Pick<Entry, 'kind' | 'key' | 'countsToward'>): Balance['key'] | null {
  if (entry.kind !== 'expense') return null;
  return LINKED_EXPENSES[entry.key] ?? entry.countsToward ?? null;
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

export function balanceFinalPence(balance: Pick<Balance, 'key' | 'base'>, deltaPence: number): number {
  const sign = REDUCING.has(balance.key) ? -1 : 1;
  return toSignedPence(balance.base) + sign * deltaPence;
}

export function calculateMonth(state: MonthState): MonthTotals {
  let income = 0;
  let outgoing = 0;
  const perAccount: Record<string, { i: number; o: number }> = {};
  const bucket = (id: string) => (perAccount[id] ??= { i: 0, o: 0 });
  const balancesDeltaPence: Record<string, number> = { savings: 0, tax_saved: 0, credit_card: 0 };

  for (const entry of state.entries) {
    const pence = toPence(entry.amount);
    if (entry.kind === 'income') {
      income += pence;
      bucket(entry.accountId).i += pence;
    } else {
      outgoing += pence;
      bucket(entry.accountId).o += pence;
      const linked = linkedBalance(entry);
      if (linked) balancesDeltaPence[linked] += pence;
    }
  }

  // Transfers only move money between accounts. A funded account is topped up by exactly its own
  // expenses, so it nets to zero; totals are untouched (the expenses already reduced income).
  const transferIn: Record<string, number> = {};
  const transferOut: Record<string, number> = {};
  for (const account of state.accounts) {
    if (!account.fundedBy) continue;
    const needed = perAccount[account.id]?.o ?? 0;
    transferIn[account.id] = needed;
    transferOut[account.fundedBy] = (transferOut[account.fundedBy] ?? 0) + needed;
    bucket(account.id);
    bucket(account.fundedBy);
  }

  const balancesFinalPence: Record<string, number> = {};
  for (const balance of state.balances) {
    balancesFinalPence[balance.key] = balanceFinalPence(balance, balancesDeltaPence[balance.key] ?? 0);
  }

  return {
    incomePence: income,
    outgoingPence: outgoing,
    remainingPence: income - outgoing,
    balancesDeltaPence,
    balancesFinalPence,
    perAccount: Object.fromEntries(
      Object.entries(perAccount).map(([id, v]) => [
        id,
        {
          incomePence: v.i,
          outgoingPence: v.o,
          transferInPence: transferIn[id] ?? 0,
          transferOutPence: transferOut[id] ?? 0,
          availablePence: v.i + (transferIn[id] ?? 0) - v.o,
          netPence: v.i + (transferIn[id] ?? 0) - v.o - (transferOut[id] ?? 0),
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

export function accountTotals(totals: MonthTotals, accountId: string): AccountTotals {
  return (
    totals.perAccount[accountId] ?? {
      incomePence: 0,
      outgoingPence: 0,
      transferInPence: 0,
      transferOutPence: 0,
      availablePence: 0,
      netPence: 0,
    }
  );
}
