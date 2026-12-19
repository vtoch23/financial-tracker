import { calculateMonth, toPence, toRateBp, toSignedPence } from './month-calc';
import { MonthState } from './month.model';

/** Wire format of the month.save command (matches backend/app/schemas/month.py). */
export interface MonthSavePayload {
  month: string; // YYYY-MM-01
  revision: number;
  schemaVersion: 1;
  accounts: { id: string; name: string; kind: string; currency: string; position: number }[];
  entries: {
    kind: string;
    key: string;
    label: string;
    amountPence: number;
    accountId: string;
    isCustom: boolean;
    position: number;
    meta: Record<string, string>;
    sourceAccountId: string | null;
    // Only meaningful on a transfer whose source and destination currencies differ — see
    // Entry.destAmount/fxRateMicros. Null (never omitted) on every other entry.
    destAmountPence: number | null;
    fxRateMicros: number | null;
  }[];
  balances: { key: string; label: string; basePence: number; baseIsManual: boolean; annualRateBp: number }[];
  clientTotals: { incomePence: number; outgoingPence: number; remainingPence: number };
}

export function buildMonthPayload(state: MonthState): MonthSavePayload {
  const totals = calculateMonth(state);
  return {
    month: `${state.month}-01`,
    revision: state.revision,
    schemaVersion: 1,
    accounts: state.accounts.map(({ id, name, kind, currency }, position) => ({
      id,
      name: name.trim() || 'Account',
      kind,
      currency,
      position,
    })),
    entries: state.entries.map((entry, position) => ({
      kind: entry.kind,
      key: entry.key,
      label: entry.label.trim() || 'Untitled',
      amountPence: toPence(entry.amount),
      accountId: entry.accountId,
      isCustom: entry.isCustom,
      position,
      meta: (entry.countsToward
        ? {
            countsToward: entry.countsToward,
            ...(entry.countsTowardDirection ? { countsTowardDirection: entry.countsTowardDirection } : {}),
          }
        : {}) as Record<string, string>,
      sourceAccountId: entry.kind === 'transfer' ? entry.sourceAccountId : null,
      destAmountPence:
        entry.kind === 'transfer' && entry.destAmount != null && entry.destAmount !== '' ? toPence(entry.destAmount) : null,
      fxRateMicros: entry.kind === 'transfer' ? entry.fxRateMicros : null,
    })),
    // Only the carried-in base is sent; the server derives each movement from the linked expense.
    balances: state.balances.map((b) => ({
      key: b.key,
      // A per-account total is labelled after its account, so clearing the account's name would
      // otherwise send a blank label and the server would refuse the whole month.
      label: b.label.trim() || 'Total',
      basePence: toSignedPence(b.base),
      baseIsManual: b.baseManual,
      // Basis points: 2.91% a year is 291, so a rate stays an integer like every amount does.
      annualRateBp: toRateBp(b.annualRate),
    })),
    clientTotals: {
      incomePence: totals.incomePence,
      outgoingPence: totals.outgoingPence,
      remainingPence: totals.remainingPence,
    },
  };
}
