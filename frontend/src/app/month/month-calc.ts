import { Balance, MonthState } from './month.model';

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
      const linked = LINKED_EXPENSES[entry.key];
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
          netPence: v.i + (transferIn[id] ?? 0) - v.o - (transferOut[id] ?? 0),
        },
      ]),
    ),
  };
}

export function accountTotals(totals: MonthTotals, accountId: string): AccountTotals {
  return (
    totals.perAccount[accountId] ?? {
      incomePence: 0,
      outgoingPence: 0,
      transferInPence: 0,
      transferOutPence: 0,
      netPence: 0,
    }
  );
}
