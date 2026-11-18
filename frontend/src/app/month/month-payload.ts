import { calculateMonth, toPence, toSignedPence } from './month-calc';
import { MonthState } from './month.model';

/** Wire format of the month.save command (matches backend/app/schemas/month.py). */
export interface MonthSavePayload {
  month: string; // YYYY-MM-01
  revision: number;
  schemaVersion: 1;
  accounts: { id: string; name: string; kind: string; position: number; fundedByAccountId: string | null }[];
  entries: {
    kind: string;
    key: string;
    label: string;
    amountPence: number;
    accountId: string;
    isCustom: boolean;
    position: number;
  }[];
  balances: { key: string; label: string; basePence: number }[];
  clientTotals: { incomePence: number; outgoingPence: number; remainingPence: number };
}

export function buildMonthPayload(state: MonthState): MonthSavePayload {
  const totals = calculateMonth(state);
  return {
    month: `${state.month}-01`,
    revision: state.revision,
    schemaVersion: 1,
    accounts: state.accounts.map(({ id, name, kind, fundedBy }, position) => ({
      id,
      name: name.trim() || 'Account',
      kind,
      position,
      fundedByAccountId: fundedBy,
    })),
    entries: state.entries.map((entry, position) => ({
      kind: entry.kind,
      key: entry.key,
      label: entry.label.trim() || 'Untitled',
      amountPence: toPence(entry.amount),
      accountId: entry.accountId,
      isCustom: entry.isCustom,
      position,
    })),
    // Only the carried-in base is sent; the server derives each movement from the linked expense.
    balances: state.balances.map((b) => ({ key: b.key, label: b.label, basePence: toSignedPence(b.base) })),
    clientTotals: {
      incomePence: totals.incomePence,
      outgoingPence: totals.outgoingPence,
      remainingPence: totals.remainingPence,
    },
  };
}
