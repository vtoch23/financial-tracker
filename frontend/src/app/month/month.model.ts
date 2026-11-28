export type AccountKind = 'current' | 'savings' | 'credit_card' | 'cash' | 'investments';
/**
 * A line on the page.
 *
 * A *deposit* is a money-in line on an account that holds money put aside — a savings or an
 * investments account (see `DEPOSIT_ACCOUNT_KINDS`). It says where money an expense has already
 * moved then went, so it takes nothing off the month. What it does feed is the account's own
 * carried total, which builds up month after month (see `depositBalanceKey`).
 *
 * A *transfer* is the "Deposit" line on an account funded from another (see `Account.fundedBy`
 * and `transferEntryKey`): how much moves in from the account that funds it. It is typed directly,
 * not spending and not income, so like a deposit it changes neither the month's income nor its
 * outgoing — but it does show on both ends: as this account's In, and as Out on the account funding
 * it. There is exactly one per funded account, kept in step by `syncTransferEntries`.
 */
export type EntryKind = 'income' | 'expense' | 'deposit' | 'transfer';

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  /**
   * When set, this account is funded by a transfer from that account: see the "Deposit" line
   * on it, a transfer entry the user types an amount into (`transferEntryKey`). Any account may
   * fund any other; only a loop is refused.
   */
  fundedBy: string | null;
}

export type BalanceDirection = 'add' | 'subtract';

/**
 * The carried total of one account that holds money put aside, fed by the money-in lines paid into
 * it. The account id is in the key, so the total survives a rename, and there are no dashes
 * because the wire format is `^[a-z0-9_]{1,64}$`. It is keyed by account rather than by kind, so
 * every savings and investments account carries its own. Mirror of DEPOSIT_BALANCE_PREFIX in
 * backend/app/services/summary.py.
 */
export type DepositBalanceKey = `deposits_${string}`;

export function depositBalanceKey(accountId: string): DepositBalanceKey {
  return `deposits_${accountId.replace(/-/g, '')}`;
}

export function isDepositBalance(key: string): key is DepositBalanceKey {
  return key.startsWith('deposits_');
}

/**
 * The key of the one "Deposit" entry a funded account has: how much moves into it from the
 * account funding it, typed in directly. Keyed by account like `depositBalanceKey`, for the same
 * reason — it survives a rename, and the wire format allows no dashes.
 */
export function transferEntryKey(accountId: string): string {
  return `transfer_${accountId.replace(/-/g, '')}`;
}

/**
 * A total a user builds for one particular custom expense, via "Accumulate in Month totals" on
 * that expense. Keyed by the expense's own key, so the pot survives a rename and is tied for good
 * to the expense that started it — removing the expense line removes the pot with it, the way a
 * `deposits_<account>` total goes with its account. No dashes, for the same wire-format reason.
 * Mirror of CUSTOM_POT_PREFIX in backend/app/services/summary.py.
 */
export type CustomPotKey = `pot_${string}`;

export function customPotKey(entryKey: string): CustomPotKey {
  return `pot_${entryKey}`;
}

export function isCustomPotBalance(key: string): key is CustomPotKey {
  return key.startsWith('pot_');
}

/** The expense key a pot belongs to — the inverse of `customPotKey`. */
export function customPotOwner(key: CustomPotKey): string {
  return key.slice('pot_'.length);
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
   * A custom line can feed one of the totals (e.g. a card payment), or a pot of its own made with
   * "Accumulate in Month totals" (see `customPotKey`). Built-in lines are fixed, and a money-in
   * line names none: it always feeds the total of the account it was paid into.
   */
  countsToward: BuiltInBalanceKey | CustomPotKey | null;
  /**
   * Which way it moves that total. Null follows the total's own direction (a card or a mortgage is
   * paid off, the rest grow); an income box sets it, so a refund can pay the card down.
   */
  countsTowardDirection: BalanceDirection | null;
}

/** The totals every month has. A savings account's own total is keyed per account instead. */
export const BUILT_IN_BALANCE_KEYS = ['savings', 'tax_saved', 'credit_card', 'mortgage', 'holidays'] as const;

export type BuiltInBalanceKey = (typeof BUILT_IN_BALANCE_KEYS)[number];

/**
 * A pot that carries forward: savings, tax saved, the credit card, the mortgage, or one savings
 * account's own total. Only the carried-in base is stored; this month's movement comes from the
 * lines that feed it — the linked expenses (see LINKED_EXPENSES), or an account's money-in lines.
 */
export interface Balance {
  key: BuiltInBalanceKey | DepositBalanceKey | CustomPotKey;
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
  { value: 'investments', label: 'Investments' },
];

/**
 * The account kinds money-in lines belong on: the ones money is put into and left, rather than
 * spent from. Each such account carries a total of its own (see `depositBalanceKey`), built up by
 * the lines paid into it, so what it holds reads as a running figure rather than this month's
 * split alone. Everything downstream of this — the totals, the payload, carry-forward — works off
 * the lines and the account id, never the kind, so this set is the only thing that decides.
 */
export const DEPOSIT_ACCOUNT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>([
  'savings',
  'investments',
]);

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
      { key: 'holidays', label: 'Holidays total', base: 0, baseManual: false, annualRate: 0 },
      { key: 'credit_card', label: 'Credit card remaining', base: 0, baseManual: false, annualRate: 0 },
      // The one total a payment does not come off in full: see MORTGAGE_DEFAULT_RATE.
      { key: 'mortgage', label: 'Mortgage remaining', base: 0, baseManual: false, annualRate: MORTGAGE_DEFAULT_RATE },
    ],
  };
}

export function cloneMonth(state: MonthState): MonthState {
  return structuredClone(state);
}

/** The first of a "YYYY-MM" month, `by` months on. Rolls over the year, as Date does. */
function firstOfMonth(key: string, by = 0): Date {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1 + by, 1);
}

export function shiftMonth(key: string, by: number): string {
  const d = firstOfMonth(key, by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(key: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(firstOfMonth(key));
}

/** "Nov 26": the overview puts six of these side by side, where the long label will not fit. */
export function monthShortLabel(key: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit' }).format(firstOfMonth(key));
}
