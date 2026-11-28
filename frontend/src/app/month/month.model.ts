export type AccountKind = 'current' | 'savings' | 'credit_card' | 'cash';
/**
 * A line on the page. A *deposit* is a money-in line on a savings account: it says how money the
 * month's Savings expense has already moved was then split between named pots, so it takes
 * nothing off the month. What it does feed is the account's own carried total, which builds up
 * month after month (see `depositBalanceKey`).
 */
export type EntryKind = 'income' | 'expense' | 'deposit';

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  /**
   * When set, this account is topped up by a transfer from that account, sized to cover its own
   * outgoings — its expenses and its savings deposits — plus whatever it passes on to the
   * accounts it funds in turn. Any account may fund any other; only a loop is refused.
   */
  fundedBy: string | null;
}

export type BalanceDirection = 'add' | 'subtract';

/**
 * A savings account's own carried total, fed by the money-in lines paid into it. The account id is
 * in the key, so the total survives a rename, and there are no dashes because the wire format is
 * `^[a-z0-9_]{1,64}$`. Mirror of DEPOSIT_BALANCE_PREFIX in backend/app/services/summary.py.
 */
export type DepositBalanceKey = `deposits_${string}`;

export function depositBalanceKey(accountId: string): DepositBalanceKey {
  return `deposits_${accountId.replace(/-/g, '')}`;
}

export function isDepositBalance(key: string): key is DepositBalanceKey {
  return key.startsWith('deposits_');
}

/** An income or expense line. Amounts are pounds in the UI and converted to pence at the edge. */
export interface Entry {
  kind: EntryKind;
  key: string; // stable slug, survives renames ('rent', or 'c_<id>' for custom fields)
  label: string;
  amount: number;
  accountId: string;
  isCustom: boolean;
  /**
   * A custom line can feed one of the totals (e.g. a card payment). Built-in lines are fixed, and
   * a money-in line names none: it always feeds the total of the account it was paid into.
   */
  countsToward: BuiltInBalanceKey | null;
  /**
   * Which way it moves that total. Null follows the total's own direction (a card or a mortgage is
   * paid off, the rest grow); an income box sets it, so a refund can pay the card down.
   */
  countsTowardDirection: BalanceDirection | null;
}

/** The four totals every month has. A savings account's own total is keyed per account instead. */
export type BuiltInBalanceKey = 'savings' | 'tax_saved' | 'credit_card' | 'mortgage';

/**
 * A pot that carries forward: savings, tax saved, the credit card, the mortgage, or one savings
 * account's own total. Only the carried-in base is stored; this month's movement comes from the
 * lines that feed it — the linked expenses (see LINKED_EXPENSES), or an account's money-in lines.
 */
export interface Balance {
  key: BuiltInBalanceKey | DepositBalanceKey;
  label: string;
  base: number; // starting amount: carried in from the previous month, or typed by the user
  baseManual: boolean; // true when typed: the source of truth, never overwritten by carry-forward
  /**
   * Interest the debt charges, as a percentage a year (2.91 for 2.91%), or 0 for a total that
   * charges none. A mortgage payment is mostly interest at first, so only what is left of it
   * comes off what is owed; see `monthlyInterestPence`.
   */
  annualRate: number;
}

export interface MonthState {
  month: string; // YYYY-MM
  revision: number;
  accounts: Account[];
  entries: Entry[];
  balances: Balance[];
}

export const ACCOUNT_KINDS: { value: AccountKind; label: string }[] = [
  { value: 'current', label: 'Current' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'cash', label: 'Cash' },
];

export function newId(): string {
  return crypto.randomUUID();
}

export function customKey(): string {
  return 'c_' + newId().replace(/-/g, '').slice(0, 12);
}

/**
 * What a mortgage charges until the user says otherwise, as a percentage a year. A mortgage always
 * charges something, so starting at zero would quietly take the whole payment off the debt and
 * overstate how fast it is clearing. Each total's rate is editable on the page.
 */
export const MORTGAGE_DEFAULT_RATE = 2.91;

const DEFAULT_EXPENSES: [string, string][] = [
  ['transport', 'Transport'],
  ['rent', 'Rent'],
  ['gym', 'Gym'],
  ['groceries', 'Groceries'],
  ['netflix', 'Netflix'],
  ['tax', 'Tax'], // adds to "Tax saved"
  ['savings', 'Savings'], // adds to "Savings"
  ['credit_card', 'Credit card'], // payment, reduces "Credit card remaining"
  ['mortgage', 'Mortgage'], // payment, reduces "Mortgage remaining" by its capital part
];

/** A brand new month: everything zero, names editable, no demo data. */
export function createEmptyMonth(month: string): MonthState {
  const main: Account = { id: newId(), name: 'Main account', kind: 'current', fundedBy: null };
  return {
    month,
    revision: 0,
    accounts: [main],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 0, accountId: main.id, isCustom: false, countsToward: null, countsTowardDirection: null },
      ...DEFAULT_EXPENSES.map(
        ([key, label]): Entry => ({ kind: 'expense', key, label, amount: 0, accountId: main.id, isCustom: false, countsToward: null, countsTowardDirection: null }),
      ),
    ],
    balances: [
      { key: 'savings', label: 'Savings', base: 0, baseManual: false, annualRate: 0 },
      { key: 'tax_saved', label: 'Tax saved', base: 0, baseManual: false, annualRate: 0 },
      { key: 'credit_card', label: 'Credit card remaining', base: 0, baseManual: false, annualRate: 0 },
      // The one total a payment does not come off in full: see MORTGAGE_DEFAULT_RATE.
      { key: 'mortgage', label: 'Mortgage remaining', base: 0, baseManual: false, annualRate: MORTGAGE_DEFAULT_RATE },
    ],
  };
}

export function cloneMonth(state: MonthState): MonthState {
  return structuredClone(state);
}

export function shiftMonth(key: string, by: number): string {
  const [year, month] = key.split('-').map(Number);
  const d = new Date(year, month - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
}

/** "Nov 26": the overview puts six of these side by side, where the long label will not fit. */
export function monthShortLabel(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit' }).format(new Date(year, month - 1, 1));
}
