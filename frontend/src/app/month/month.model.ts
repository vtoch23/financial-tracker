export type AccountKind = 'current' | 'savings' | 'credit' | 'cash' | 'investments' | 'mortgage';

/**
 * The currency an account's own money is in. Phase 1 of multi-currency accounts: every amount on
 * an account stays in that account's own currency, with no conversion anywhere — a transfer
 * between two accounts of different currencies still just moves the typed figure unchanged (see
 * ARCHITECTURE.md). A later phase adds a user-entered rate for that case; nothing here does.
 */
export type Currency = 'GBP' | 'EUR' | 'USD';

/**
 * A line on the page.
 *
 * A *deposit* is a money-in line on an account that holds money put aside — a savings or an
 * investments account (see `DEPOSIT_ACCOUNT_KINDS`). It says where money an expense has already
 * moved then went, so it takes nothing off the month. What it does feed is the account's own
 * carried total, which builds up month after month (see `depositBalanceKey`).
 *
 * A *transfer* is a "Deposit" line: how much moves in from the account named in its own
 * `Entry.sourceAccountId`. It is typed directly, not spending and not income, so like a deposit it
 * changes neither the month's income nor its outgoing — but it does show on both ends: as this
 * account's In, and as Out on the account funding it. An account may have several, added with
 * "+ Deposit", each independently naming its own source.
 */
export type EntryKind = 'income' | 'expense' | 'deposit' | 'transfer';

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  currency: Currency;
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

/**
 * The fixed totals every month once had, before pots belonged to an account or a custom expense.
 * A month saved before that change may still carry one of these keys, in a `countsToward` or as
 * its own balance row, and must go on being accepted and behaving as it always did: there is no
 * single new-model owner to rewrite it onto, since "Holidays" in particular could be fed by a
 * different custom field in different months, which a pot now tied to one expense cannot be.
 * Mirror of LEGACY_BALANCE_KEYS in backend/app/services/summary.py.
 */
export type LegacyBalanceKey = 'savings' | 'tax_saved' | 'holidays' | 'credit_card' | 'mortgage';

/** An income or expense line. Amounts are pounds in the UI and converted to pence at the edge. */
export interface Entry {
  kind: EntryKind;
  key: string; // stable slug, survives renames ('rent', or 'c_<id>' for custom fields)
  label: string;
  amount: number;
  accountId: string;
  isCustom: boolean;
  /**
   * Which pot this line feeds: an account's own pot (`DepositBalanceKey`), or one a custom
   * expense built for itself with "Create a pot" (`CustomPotKey`). A money-in line names none: it
   * always feeds the total of the account it was paid into.
   */
  countsToward: DepositBalanceKey | CustomPotKey | LegacyBalanceKey | null;
  /**
   * Which way it moves that total. Null follows the total's own direction (a card or a mortgage is
   * paid off, the rest grow); an income box sets it, so a refund can pay the card down.
   */
  countsTowardDirection: BalanceDirection | null;
  /**
   * Only meaningful on a `transfer`-kind line: which account its Deposit money comes from. Null on
   * every other kind, and on a transfer line nobody has picked a source for yet.
   */
  sourceAccountId: string | null;
  /**
   * Only meaningful on a `transfer`-kind line whose own account and `sourceAccountId` account hold
   * different currencies: the destination-currency amount, typed independently of `amount` (which
   * stays the source-currency figure) — Phase 2 of multi-currency accounts. Nobody converts between
   * the two automatically; see `applyFxEdit` in month-calc.ts for the only assistance offered (a
   * rate-driven pre-fill, never authoritative). Null on every other kind, and on a same-currency
   * transfer, where `amount` alone is authoritative and this is never shown.
   */
  destAmount: string | null;
  /**
   * Only meaningful alongside `destAmount`: the destination-currency amount per 1 unit of the
   * source currency, ×1,000,000 so it stays a whole number on the wire (e.g. 1 GBP ≈ 1.1667 EUR is
   * stored as 1166700). Purely a convenience pre-fill/display for the two amounts above — never
   * used by `calculateMonth`, which treats both amounts as independently authoritative; see
   * `applyFxEdit`. Null until a rate has been fetched or typed for this line.
   */
  fxRateMicros: number | null;
}

/**
 * A pot that carries forward: either an account's own total (`DepositBalanceKey`, auto-created
 * for a money-holding account kind and fed by its Deposit) or one a custom expense built for
 * itself with "Create a pot" (`CustomPotKey`). There are no fixed built-in pots any more — every
 * month starts with none, and every pot can be deleted. Only the carried-in base is stored; this
 * month's movement comes from whatever entry names it in `countsToward`.
 */
export interface Balance {
  key: DepositBalanceKey | CustomPotKey | LegacyBalanceKey;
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
  { value: 'credit', label: 'Credit' },
  { value: 'cash', label: 'Cash' },
  { value: 'investments', label: 'Investments' },
  { value: 'mortgage', label: 'Mortgage' },
];

/** The currencies an account's own dropdown offers, for the UI to iterate. */
export const CURRENCIES: { value: Currency; label: string; symbol: string }[] = [
  { value: 'GBP', label: 'GBP', symbol: '£' },
  { value: 'EUR', label: 'EUR', symbol: '€' },
  { value: 'USD', label: 'USD', symbol: '$' },
];

/**
 * The account kinds a brand new "Money in" line can no longer be added to — a savings or an
 * investments account, which left that to its "Deposit" line instead. Frozen: an older line that
 * already exists keeps working regardless (see the account cards' template). Nothing downstream
 * of this set decides whether an account gets a pot of its own any more — see `POT_ACCOUNT_KINDS`.
 */
export const DEPOSIT_ACCOUNT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>([
  'savings',
  'investments',
]);

/**
 * The account kinds that hold a running total worth its own pot: added automatically (and linked
 * to the account's Deposit) the moment an account becomes one of these, named after the account.
 * That is a default, not a standing rule — deleting the pot with × in Monthly total pots does not
 * bring it back on its own; see `accumulate` in month-workspace.component.ts. Mirror of
 * POT_ACCOUNT_KINDS in backend/app/services/summary.py.
 */
export const POT_ACCOUNT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>([
  'savings',
  'investments',
  'credit',
  'mortgage',
]);

/**
 * Spending account kinds (current, cash) that also keep a running starting balance, typed in
 * directly rather than fed by a Deposit line from another account — there is no funder to wait
 * for, so the pot is created the moment the account exists (see `ensureAccountPot`). Kept apart
 * from `POT_ACCOUNT_KINDS`: a transfer between two of these is not spending (see `calculateMonth`
 * and the backend's `summary.py`), unlike a transfer into a `POT_ACCOUNT_KINDS` account.
 */
export const SPENDING_POT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(['current', 'cash']);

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

/**
 * A brand new month: the main income box plus one starter income box (additional income)
 * that the user can rename or delete, no expenses and no pots — every expense is a
 * custom field the user adds themselves with "+ Expense", and a pot only exists once an account
 * creates one for itself or the user makes one with "Create a pot".
 */
export function createEmptyMonth(month: string): MonthState {
  const main: Account = { id: newId(), name: 'Main account', kind: 'current', currency: 'GBP' };
  return {
    month,
    revision: 0,
    accounts: [main],
    entries: [
      { kind: 'income', key: 'main_income', label: 'Main income', amount: 0, accountId: main.id, isCustom: false, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
      { kind: 'income', key: 'additional_income', label: 'Additional income', amount: 0, accountId: main.id, isCustom: true, countsToward: null, countsTowardDirection: null, sourceAccountId: null, destAmount: null, fxRateMicros: null },
    ],
    balances: [],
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
