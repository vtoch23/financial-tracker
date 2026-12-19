import {
  Account,
  AccountKind,
  Balance,
  BalanceDirection,
  Currency,
  Entry,
  MORTGAGE_DEFAULT_RATE,
  MonthState,
  POT_ACCOUNT_KINDS,
  SPENDING_POT_KINDS,
  customPotOwner,
  depositBalanceKey,
  isCustomPotBalance,
  isDepositBalance,
  shiftMonth,
} from './month.model';

type Linkable = Pick<Entry, 'kind' | 'key' | 'accountId' | 'countsToward' | 'countsTowardDirection'>;
type AccountLike = Pick<Account, 'id' | 'kind'>;

/**
 * The fixed totals every month once had, before pots belonged to an account or a custom expense.
 * A month saved before that change may still hold one of these keys and must go on being accepted
 * and behaving as it always did — there is no single new-model owner to rewrite it onto, since
 * "Holidays" in particular could be fed by a different custom field in different months, which a
 * pot now tied to one expense cannot be. Mirror of LEGACY_BALANCE_KEYS in the backend's summary.py.
 */
export const LEGACY_BALANCE_KEYS = new Set(['savings', 'tax_saved', 'holidays', 'credit_card', 'mortgage']);
const LEGACY_REDUCING_KEYS = new Set(['credit_card', 'mortgage']);
const LEGACY_INTEREST_BEARING_KEYS = new Set(['mortgage']);

/** Any pot this month's save is allowed to carry: an account's, a custom one, or a legacy one. */
export function isKnownBalance(key: string): boolean {
  return isDepositBalance(key) || isCustomPotBalance(key) || LEGACY_BALANCE_KEYS.has(key);
}

/**
 * The account kind that owns a pot, or null for a custom pot (made with "Create a pot" on an
 * expense) — those belong to no account. Mirror of `account_kind_for` in the backend's summary.py.
 */
export function accountKindFor(key: Balance['key'], accounts: AccountLike[]): AccountKind | null {
  if (!isDepositBalance(key)) return null;
  return accounts.find((a) => depositBalanceKey(a.id) === key)?.kind ?? null;
}

type AccountCurrencyLike = Pick<Account, 'id' | 'currency'>;

/**
 * The currency of the account a per-account pot belongs to, or `'GBP'` for a custom pot (made
 * with "Create a pot" on an expense, so it belongs to no account) or one whose account is gone.
 * Mirror of `accountKindFor`'s own lookup, kept separate rather than widening `AccountLike` so
 * every caller that only ever needed `kind` (e.g. `defaultExpenseLink`'s test fixtures) is
 * unaffected.
 */
export function accountCurrencyFor(key: Balance['key'], accounts: AccountCurrencyLike[]): Currency {
  if (!isDepositBalance(key)) return 'GBP';
  return accounts.find((a) => depositBalanceKey(a.id) === key)?.currency ?? 'GBP';
}

/**
 * Totals whose payments are partly interest. A mortgage account's pot is: most of a payment
 * covers the month's interest at first and only the rest comes off what is owed. Everything else
 * takes a payment in full — money moved into savings is all savings. Mirror of INTEREST_BEARING
 * in the backend.
 */
export function isInterestBearing(key: Balance['key'], accounts: AccountLike[] = []): boolean {
  if (LEGACY_INTEREST_BEARING_KEYS.has(key)) return true;
  return accountKindFor(key, accounts) === 'mortgage';
}

/** Mirror of backend/app/services/summary.py. Keep the two in step; both are tested with the same numbers. */
export interface AccountTotals {
  incomePence: number; // real income paid in, earmarked income included
  outgoingPence: number; // real expenses paid out, plus what this account moves on to one it funds
  transferInPence: number; // the "Deposit" figure typed for this account, moved in from its funder
  availablePence: number; // income (and transfers in) minus this account's expenses and earmarked income
}

const NO_ACCOUNT_TOTALS: AccountTotals = {
  incomePence: 0,
  outgoingPence: 0,
  transferInPence: 0,
  availablePence: 0,
};

export interface MonthTotals {
  incomePence: number;
  outgoingPence: number;
  // Pocket money: the sum of what every spending account's own card currently shows as Remaining,
  // starting balance folded in. Not a flow figure, so it does not generally equal
  // incomePence - outgoingPence — see the fold in calculateMonth for why.
  remainingPence: number;
  balancesDeltaPence: Record<string, number>; // what the month's lines moved, interest included
  balancesInterestPence: Record<string, number>; // the interest part of that, for the UI to show
  balancesFinalPence: Record<string, number>;
  perAccount: Record<string, AccountTotals>;
}

/** A pot its lines pay off (a credit card, a mortgage) instead of growing. Mirror of `is_reducing_balance`. */
export function isReducingBalance(key: Balance['key'], accounts: AccountLike[] = []): boolean {
  if (LEGACY_REDUCING_KEYS.has(key)) return true;
  const kind = accountKindFor(key, accounts);
  return kind === 'credit' || kind === 'mortgage';
}

/**
 * Which pot a line feeds: whatever it names in `countsToward`, with one exception. Mirror of
 * `linked_balance()`.
 *
 * A money-in line always feeds the total of the account it was paid into, and never anything a
 * line's own `countsToward` might still name: that money has already been counted once, as the
 * expense that moved it, so feeding a pot here too would count it twice. (New money-in lines can
 * no longer be added — see the account cards' template — but an older one still feeds its
 * account's total exactly as it always did, for whichever month it was saved against.)
 *
 * An expense, income or transfer ("Deposit") line all resolve the same way: `countsToward` names
 * the pot directly, whether that pot belongs to an account (made automatically, or with the
 * Deposit row's own "Create a pot") or to the expense itself. Nothing here needs to know account
 * kinds any more — see `isReducingBalance` and `isInterestBearing` for where that still matters.
 */
export function linkedBalance(entry: Linkable): Balance['key'] | null {
  if (entry.kind === 'deposit') return depositBalanceKey(entry.accountId);
  return entry.countsToward ?? null;
}

/**
 * Keep an account's pot labelled after its account, and drop a pot whose account is gone.
 * Answers whether anything changed, mirroring `syncCustomPotBalances`.
 *
 * This never creates a pot just because an account exists or has the right kind — only
 * `ensureAccountPot` does that, once, as a default rather than a standing rule. Deleting a pot
 * with × in Monthly total pots is final unless the user re-triggers that default (funding the
 * account for the first time, or changing its kind into a money-holding one).
 */
export function syncDepositBalances(state: MonthState): boolean {
  let changed = false;
  const kept = state.balances.filter((b) => {
    if (!isDepositBalance(b.key)) return true;
    const account = state.accounts.find((a) => depositBalanceKey(a.id) === b.key);
    if (!account) {
      changed = true;
      return false;
    }
    if (b.label !== account.name) {
      b.label = account.name;
      changed = true;
    }
    return true;
  });
  if (kept.length !== state.balances.length) state.balances = kept;
  return changed;
}

/**
 * The one-shot default behind "each custom account creates a pot of its own": every account gets
 * its own pot the moment it is created — `addAccount` always forces this, for every kind, so a
 * savings, investments, credit or mortgage account no longer waits on a "Deposit" row to appear
 * before it gets one, the same as a spending account always has. Creates the pot if it does not
 * already exist, and links the account's transfer entry to it; does nothing otherwise, so calling
 * it again after the user deleted the pot with × does not bring it back on its own.
 *
 * Every Deposit line already sitting on the account gets linked here, not just one — an account
 * can carry several (each naming its own source), and all of them need to count toward the pot
 * being created, e.g. a month saved before this function linked every line, or a kind change made
 * on an account that already had more than one.
 *
 * `force` skips the "wait until funded" rule below. Every call site that is deliberately and
 * solely about the pot itself forces it: the account's own creation, a kind change, typing a
 * starting balance or rate straight into the account card, and clicking "Create a pot" — there is
 * no sense in which the pot should fail to appear in any of those, forced or not, just because no
 * Deposit line happens to exist yet. The one remaining unforced caller, `addDepositLine`, is left
 * lazy for an account that predates "always eager on creation" and so may still have no pot of its
 * own (a month saved under the old rule) — a Deposit line arriving is as good a moment as any to
 * create one, same as it always was, and a self-funded kind (`SPENDING_POT_KINDS`) never needed to
 * wait regardless.
 */
export function ensureAccountPot(state: MonthState, account: Account, force = false): void {
  const key = depositBalanceKey(account.id);
  if (state.balances.some((b) => b.key === key)) return; // already exists: leave it exactly as it is
  // Nothing to link to yet — wait until the account is actually funded, unless it is a self-funded
  // kind (SPENDING_POT_KINDS) or the caller already knows the pot should exist regardless (force).
  const transfers = state.entries.filter((e) => e.kind === 'transfer' && e.accountId === account.id);
  if (transfers.length === 0 && !SPENDING_POT_KINDS.has(account.kind) && !force) return;
  const annualRate = account.kind === 'mortgage' ? MORTGAGE_DEFAULT_RATE : 0;
  state.balances.push({ key, label: account.name, base: 0, baseManual: true, annualRate });
  for (const transfer of transfers) transfer.countsToward = key;
}

/**
 * Where a brand new expense on `account` should link by default: nothing, for a spending account
 * (its expenses are real spending, or build their own pot with "Create a pot"); otherwise the
 * account's own pot, in the direction *opposite* a Deposit — spending on a credit card or mortgage
 * grows what is owed, where a Deposit pays it down, and spending straight out of a savings or
 * investments account shrinks it, where a Deposit builds it up. The direction is set explicitly
 * rather than left to default, because the no-override default in `balanceDirection` resolves to
 * the *Deposit's* direction (`isReducingBalance(key) ? -1 : 1`), not its opposite.
 */
export function defaultExpenseLink(account: AccountLike): Pick<Entry, 'countsToward' | 'countsTowardDirection'> {
  if (!POT_ACCOUNT_KINDS.has(account.kind)) return { countsToward: null, countsTowardDirection: null };
  const key = depositBalanceKey(account.id);
  const direction: BalanceDirection = isReducingBalance(key, [account]) ? 'add' : 'subtract';
  return { countsToward: key, countsTowardDirection: direction };
}

/**
 * Keep every expense sitting directly on a savings, investments, credit or mortgage account linked
 * to that account's own pot, per `defaultExpenseLink` — unlike `ensureAccountPot`, this is not a
 * one-shot default: it must stay true for every expense the account ever has, including one added
 * before this rule existed (and so still carries `countsToward: null`) or added through some other
 * path than `addEntry`. Run every pass, the same as `syncDepositBalances`/`syncCustomPotBalances`.
 *
 * An expense already pointed somewhere (not null) is left alone — the same caution
 * `ensureAccountPot` takes with a pot the user has deleted, applied here to a link instead.
 */
export function syncExpensePotLinks(state: MonthState): void {
  for (const account of state.accounts) {
    if (!POT_ACCOUNT_KINDS.has(account.kind)) continue;
    const link = defaultExpenseLink(account);
    for (const entry of state.entries) {
      if (entry.kind !== 'expense' || entry.accountId !== account.id || entry.countsToward !== null) continue;
      entry.countsToward = link.countsToward;
      entry.countsTowardDirection = link.countsTowardDirection;
    }
  }
}

/**
 * Take away a pot made with "Accumulate in Month totals" once the expense that started it is gone
 * — its key names that expense for good, so nothing else can ever feed it again. Answers whether
 * anything changed, mirroring `syncDepositBalances`. A pot a user still has the expense for is left
 * untouched even if that expense currently counts toward something else instead: switching away
 * and back should find the figure it had already built up still there.
 */
export function syncCustomPotBalances(state: MonthState): boolean {
  const entryKeys = new Set(state.entries.map((e) => e.key));
  const kept = state.balances.filter((b) => !isCustomPotBalance(b.key) || entryKeys.has(customPotOwner(b.key)));
  if (kept.length === state.balances.length) return false;
  state.balances = kept;
  return true;
}

/**
 * Walking backward from `sourceId` through every Deposit line already in `entries` — the account
 * each one names as its own source, and that account's sources, and so on — do we ever arrive back
 * at `accountId`?
 *
 * An account may hold several Deposit lines, each naming its own source (added with "+ Deposit"),
 * and a chain is fine — the current account tops the card up, which tops the savings pot up, each
 * line's own figure typed in independently. The one shape that cannot work is a loop, where funding
 * never bottoms out at an account that pays for itself, so it is the only one refused. The visited
 * set also stops a loop already present in the data from spinning here. Mirror of the check in the
 * backend's schema.
 */
export function fundingWouldLoop(entries: Entry[], accountId: string, sourceId: string): boolean {
  if (accountId === sourceId) return true;
  const sourcesOf = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.kind !== 'transfer' || !e.sourceAccountId) continue;
    (sourcesOf.get(e.accountId) ?? sourcesOf.set(e.accountId, new Set()).get(e.accountId)!).add(e.sourceAccountId);
  }
  const seen = new Set<string>();
  const stack = [sourceId];
  while (stack.length) {
    const node = stack.pop()!;
    if (node === accountId) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const parent of sourcesOf.get(node) ?? []) stack.push(parent);
  }
  return false;
}

/** The accounts a Deposit line into `accountId` may name as its source: every other account that would not make a loop. */
export function fundingSources(accounts: Account[], entries: Entry[], accountId: string): Account[] {
  return accounts.filter((a) => a.id !== accountId && !fundingWouldLoop(entries, accountId, a.id));
}

/**
 * +1 when the line grows the total, -1 when it pays it off. The line may say which way it goes,
 * which is how an income box chooses; otherwise the total decides. Mirror of balance_direction().
 */
export function balanceDirection(entry: Linkable, key: Balance['key'], accounts: AccountLike[] = []): 1 | -1 {
  if (entry.countsTowardDirection) return entry.countsTowardDirection === 'subtract' ? -1 : 1;
  return isReducingBalance(key, accounts) ? -1 : 1;
}

/**
 * Does this line's amount belong to the next month too, or only to the month it was entered in?
 *
 * Only plain income carries: a salary turns up again. An expense or a deposit does not — each
 * month's spending and saving is entered fresh. Neither does income that names a total: a refund that paid the credit card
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
 *
 * `currency` picks the symbol (GBP/EUR/USD), defaulting to GBP for a figure with no specific
 * account behind it (e.g. a blended total across currencies). The `en-GB` locale stays fixed
 * either way, for the same UK-style grouping/decimal punctuation on every amount regardless of
 * whose currency it is in — Phase 1 of multi-currency accounts changes which symbol shows, never
 * the number formatting around it.
 */
export function formatMoney(pence: number, currency: Currency = 'GBP'): string {
  const pounds = pence / 100;
  const digits = Number.isInteger(pounds) ? 0 : 2;
  return pounds.toLocaleString('en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** `pounds` may be a plain string (e.g. `Entry.destAmount`, typed the same way `amount` is) as well
 *  as a number — `Number()` coerces either the same way, so one function still serves both. */
export function toPence(pounds: number | string | null | undefined): number {
  const value = Number(pounds);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : 0;
}

/** Carried balances may be negative (e.g. an overpaid card), unlike entry amounts. */
export function toSignedPence(pounds: number | null | undefined): number {
  const value = Number(pounds);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}

/** The two figures a cross-currency Deposit line types independently — see `Entry.destAmount`. */
export type FxTransferAmounts = Pick<Entry, 'amount' | 'destAmount' | 'fxRateMicros'>;

/**
 * Recomputes the one of `amount`/`destAmount` the user did not just edit, after a cross-currency
 * Deposit line's `amount`, `destAmount` or `fxRateMicros` changes — a UI-only convenience, never
 * part of `calculateMonth` itself (see `Entry.destAmount`'s own doc comment: both amounts stay
 * independently authoritative, a rate only ever pre-fills or displays). `amount` is always the
 * anchor when the rate itself is what changed, same as when `amount` changed directly; editing
 * `destAmount` instead treats that as the anchor and recomputes `amount` from it. With no rate set
 * yet, neither figure is touched — there is nothing to convert by, so the user is free to type the
 * second one in by hand without this fighting them on their next keystroke.
 *
 * Pure and side-effect free, so the component (`month-workspace.component.ts`) can unit-test it
 * directly rather than through the DOM, and assigns the two fields it returns back onto the entry
 * itself.
 */
export function applyFxEdit(
  fields: FxTransferAmounts,
  edited: 'amount' | 'destAmount' | 'fxRateMicros',
): Pick<FxTransferAmounts, 'amount' | 'destAmount'> {
  const rate = fields.fxRateMicros;
  if (rate == null) return { amount: fields.amount, destAmount: fields.destAmount };
  if (edited === 'destAmount') return { amount: amountFromRate(fields.destAmount, rate), destAmount: fields.destAmount };
  return { amount: fields.amount, destAmount: destAmountFromRate(fields.amount, rate) };
}

/** `amount` converted at `fxRateMicros` (destination per 1 source, ×1,000,000), rounded to the nearest penny, as a pounds string — the same shape `Entry.destAmount` already holds. */
function destAmountFromRate(amount: Entry['amount'], fxRateMicros: number): string {
  const destPence = Math.round((toPence(amount) * fxRateMicros) / 1_000_000);
  return String(destPence / 100);
}

/** The inverse of `destAmountFromRate`: a destination-currency figure converted back to the source currency at the same rate, rounded to the nearest penny. */
function amountFromRate(destAmount: Entry['destAmount'], fxRateMicros: number): number {
  if (fxRateMicros === 0) return 0;
  const pence = Math.round((toPence(destAmount) * 1_000_000) / fxRateMicros);
  return pence / 100;
}

/** The number of days in a `YYYY-MM` month, e.g. `'2026-02'` → 28 — `new Date(y, m, 0)` is the last day of month `m` (1-indexed), so this follows JS's own Gregorian leap-year rules. */
function daysInMonth(month: string): number {
  const [year, m] = month.split('-').map(Number);
  return new Date(year, m, 0).getDate();
}

/**
 * One month's interest on what is owed: the opening balance times the rate accrued daily over the
 * actual number of days in this month (annual rate ÷ 365 × days), not a flat twelfth — this is how
 * UK mortgage lenders actually bill (confirmed against a real statement: the old flat ÷12 formula
 * overstated interest by several pounds vs. the lender's daily-accrual figure for that month).
 * Fixed 365-day divisor year-round (not 366 in a leap year) — the common "actual/365" convention.
 * Mirror of `monthly_interest` in the backend's summary.py.
 *
 * Interest is charged on what the month opens with, before anything is paid off it — which is how
 * a lender bills it. Nothing is charged on a total with no rate, nor on one that is not in debt
 * (an overpaid card sits below zero and is owed nothing).
 */
export function monthlyInterestPence(
  balance: Pick<Balance, 'key' | 'base' | 'annualRate'>,
  accounts: AccountLike[],
  month: string,
): number {
  if (!isInterestBearing(balance.key, accounts)) return 0;
  const rate = Number(balance.annualRate);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  const days = daysInMonth(month);
  return Math.round((Math.max(0, toSignedPence(balance.base)) * rate * days) / 36500);
}

export function calculateMonth(state: MonthState): MonthTotals {
  let income = 0;
  let outgoing = 0;
  // i: income paid in, o: expenses paid out, e: income already spoken for by a total,
  // t: moved in by this account's own "Deposit" line
  const perAccount: Record<string, { i: number; o: number; e: number; t: number }> = {};
  const bucket = (id: string) => (perAccount[id] ??= { i: 0, o: 0, e: 0, t: 0 });
  // A pot is only here when the month has one — there are no fixed built-ins any more.
  const balancesDeltaPence: Record<string, number> = {};
  for (const balance of state.balances) balancesDeltaPence[balance.key] ??= 0;
  // Every account has a row, so one with no lines of its own still shows what it was sent.
  for (const account of state.accounts) bucket(account.id);
  const kindOf: Record<string, AccountKind> = {};
  for (const account of state.accounts) kindOf[account.id] = account.kind;
  // Totals this month put something against: only those are charged their month of interest, so a
  // month left empty does not quietly grow the mortgage before its payment has been entered.
  const paid = new Set<string>();

  for (const entry of state.entries) {
    const pence = toPence(entry.amount);
    // A genuine cross-currency transfer types its destination-currency amount separately —
    // `destAmount` — rather than converting `amount` for it; every other entry, and a same-currency
    // transfer with no `destAmount` of its own, has no second figure, so `destPence` just falls
    // back to `pence` and nothing below behaves any differently than before this existed.
    const destPence = entry.kind === 'transfer' && entry.destAmount != null && entry.destAmount !== ''
      ? toPence(entry.destAmount)
      : pence;
    const linked = linkedBalance(entry);
    if (entry.kind === 'income') {
      income += pence;
      bucket(entry.accountId).i += pence;
      if (linked) {
        // Earmarked income arrives and goes straight back out to its total, so it is counted once
        // each way and never reaches pocket money or "remaining to move". It is not an outgoing of
        // the account, so it must stay out of `o`, which sizes the transfer below.
        outgoing += pence;
        bucket(entry.accountId).e += pence;
      }
    } else if (entry.kind === 'expense') {
      bucket(entry.accountId).o += pence;
      // An expense sitting directly on a savings, investments, credit or mortgage account is that
      // account's own pot building or paying itself down — whether or not it is itself tied to a
      // pot with "In a pot". The one place that already leaves pocket money for such an account is
      // the Deposit that funds it (see the 'transfer' branch below); counting this too would take
      // the same money off twice. Only a spending account's own expense is real spending now.
      if (SPENDING_POT_KINDS.has(kindOf[entry.accountId])) outgoing += pence;
    } else if (entry.kind === 'transfer') {
      // Always shows as In on the account it was moved to, and as Out on the account named in its
      // own `sourceAccountId` — a Deposit is a real expense of whichever account funds it. In uses
      // `destPence`, the destination-currency figure — what actually lands here; Out below stays
      // `pence`, the source-currency figure — that account never sees the other currency's number.
      bucket(entry.accountId).t += destPence;
      if (entry.sourceAccountId) bucket(entry.sourceAccountId).o += pence;
      // Money parked in savings or investments, or paid off a credit card or mortgage, is this
      // month's spending exactly like any other expense, so it also leaves pocket money. A
      // transfer between two spending accounts (current or cash) does not: that money is still
      // sitting somewhere spendable, just moved.
      if (POT_ACCOUNT_KINDS.has(kindOf[entry.accountId])) outgoing += pence;
    }
    // A legacy money-in line is in neither In nor Out: it says how money already counted once,
    // when the expense that moved it was paid, has since been split up. All it does is build up
    // the account's own total, which `linked` names.
    if (linked) {
      // `destPence` here too: a transfer's pot (almost always its own destination account's) is
      // built from what actually lands in it, same reasoning as the `.t` bucket above — every
      // other entry kind has no second figure, so this is `pence` for them, unchanged.
      balancesDeltaPence[linked] = (balancesDeltaPence[linked] ?? 0) + balanceDirection(entry, linked, state.accounts) * destPence;
      // An empty box is a line waiting to be filled in, not a payment, so it charges no interest.
      if (destPence > 0) paid.add(linked);
    }
  }

  // Interest is added to what is owed, so a payment only comes off the debt by what is left of it
  // once the month's interest is covered: that remainder is the capital repaid. `balancesDeltaPence`
  // is signed, so each total's own direction is already in it.
  const balancesInterestPence: Record<string, number> = {};
  const balancesFinalPence: Record<string, number> = {};
  for (const balance of state.balances) {
    const interest = paid.has(balance.key) ? monthlyInterestPence(balance, state.accounts, state.month) : 0;
    balancesInterestPence[balance.key] = interest;
    balancesDeltaPence[balance.key] = (balancesDeltaPence[balance.key] ?? 0) + interest;
    balancesFinalPence[balance.key] = toSignedPence(balance.base) + balancesDeltaPence[balance.key];
  }

  // A current or cash account's pot is the account itself, unlike a savings or investments pot,
  // which only its Deposit line feeds: every one of its own lines moves its running total, linked
  // to it or not, the same way they already move In, Out and Remaining on the card. Its starting
  // balance is real money already sitting in the account, so it joins them too — both here and in
  // Remaining, which is folded in below — and the pot shown in Monthly total pots is made to equal
  // that same Remaining; otherwise the two would disagree, one counting only what was explicitly
  // linked and the other counting every expense on the account.
  for (const account of state.accounts) {
    if (!SPENDING_POT_KINDS.has(account.kind)) continue;
    const key = depositBalanceKey(account.id);
    const balance = state.balances.find((b) => b.key === key);
    if (!balance) continue;
    const base = toSignedPence(balance.base);
    const v = bucket(account.id);
    const legacyDepositPence = state.entries
      .filter((e) => e.kind === 'deposit' && e.accountId === account.id)
      .reduce((sum, e) => sum + toPence(e.amount), 0);
    balancesFinalPence[key] = base + v.i + legacyDepositPence + v.t - v.o - v.e;
    balancesDeltaPence[key] = balancesFinalPence[key] - base;
    v.i += base; // folds into In, and so into Remaining, shown on the account card
  }

  // Pocket money is what is actually left to spend right now, not this month's flow: the sum of
  // every spending account's own Remaining, starting balance included (just folded into `v.i`
  // above for an account with a pot; unfolded, the same as its card would show, for one without).
  // That means it generally will NOT equal `incomePence - outgoingPence` — a spending account that
  // did not start the month at zero carries that gap, and this figure is meant to carry it too.
  let remaining = 0;
  for (const account of state.accounts) {
    if (!SPENDING_POT_KINDS.has(account.kind)) continue;
    const v = bucket(account.id);
    remaining += v.i + v.t - v.o - v.e;
  }

  return {
    incomePence: income,
    outgoingPence: outgoing,
    remainingPence: remaining,
    balancesDeltaPence,
    balancesInterestPence,
    balancesFinalPence,
    perAccount: Object.fromEntries(
      Object.entries(perAccount).map(([id, v]) => [
        id,
        {
          incomePence: v.i,
          outgoingPence: v.o,
          transferInPence: v.t,
          availablePence: v.i + v.t - v.o - v.e,
        },
      ]),
    ),
  };
}

export interface CurrencyTotals {
  currency: Currency;
  incomePence: number;
  outgoingPence: number;
  remainingPence: number;
}

/**
 * `calculateMonth`'s income/outgoing/remaining split by each account's own currency, with no
 * conversion anywhere (Phase 1 of multi-currency accounts — see `Currency` in month.model.ts):
 * every entry only ever counts toward the group its own account already belongs to. Scoping
 * `calculateMonth` itself to one currency's own accounts and entries, rather than re-deriving
 * which entries/account kinds count as "outgoing" or build "remaining" a second time, keeps this
 * in step with the blended figure's rules automatically. A currency with no activity this month
 * (no accounts, or none that moved anything) is left out of the result — so a month whose
 * accounts are all one currency, today's only case, comes back with exactly one entry, numerically
 * identical to `calculateMonth(state)` itself.
 *
 * A genuine cross-currency transfer (Phase 2) complicates the "scope to this currency's own
 * accounts and entries" trick above: the entry's own `accountId` is its *destination*, so the plain
 * filter below would otherwise count it only there — in the source currency's amount, which is
 * neither currency's own correct figure, and would double-count it if both ends tried to claim it.
 * It belongs to the *source* currency's blended outgoing instead, since that is whose pocket money
 * actually left (the destination's own pot balance already reflects it independently, via its own
 * `destAmount`, entirely outside this blended income/outgoing/remaining figure) — worked out once,
 * explicitly, below, rather than left to the per-currency filter to stumble onto by accident.
 */
export function calculateMonthByCurrency(state: MonthState): CurrencyTotals[] {
  const currencyOf = new Map(state.accounts.map((a) => [a.id, a.currency ?? 'GBP']));
  const kindOf = new Map(state.accounts.map((a) => [a.id, a.kind]));
  const currencies = new Set(state.accounts.map((a) => a.currency ?? 'GBP'));

  // Every transfer whose source and destination accounts are in different currencies, and — same
  // rule `calculateMonth` itself uses for whether a Deposit leaves pocket money at all — whose
  // destination is a pot-holding kind (savings, investments, credit, mortgage); a cross-currency
  // Deposit between two spending accounts leaves this blended figure exactly as it already does
  // today (nothing), so it needs no entry here.
  const crossCurrencyKeys = new Set<string>();
  const crossCurrencyOutgoing = new Map<Currency, number>();
  for (const entry of state.entries) {
    if (entry.kind !== 'transfer' || !entry.sourceAccountId) continue;
    const sourceCurrency = currencyOf.get(entry.sourceAccountId);
    const destCurrency = currencyOf.get(entry.accountId);
    if (!sourceCurrency || !destCurrency || sourceCurrency === destCurrency) continue;
    crossCurrencyKeys.add(entry.key);
    if (!POT_ACCOUNT_KINDS.has(kindOf.get(entry.accountId)!)) continue;
    crossCurrencyOutgoing.set(sourceCurrency, (crossCurrencyOutgoing.get(sourceCurrency) ?? 0) + toPence(entry.amount));
  }

  const groups: CurrencyTotals[] = [];
  for (const currency of currencies) {
    const accounts = state.accounts.filter((a) => (a.currency ?? 'GBP') === currency);
    const accountIds = new Set(accounts.map((a) => a.id));
    // A cross-currency transfer is dropped out of every currency's own scoped calculation here —
    // its destination-side effects (In, its pot) are not part of this blended figure at all, and
    // its source-side effect (outgoing) is added back in explicitly below, once, never twice.
    const entries = state.entries.filter((e) => accountIds.has(e.accountId) && !crossCurrencyKeys.has(e.key));
    const totals = calculateMonth({ ...state, accounts, entries });
    const outgoingPence = totals.outgoingPence + (crossCurrencyOutgoing.get(currency) ?? 0);
    if (totals.incomePence === 0 && outgoingPence === 0 && totals.remainingPence === 0) continue;
    groups.push({
      currency,
      incomePence: totals.incomePence,
      outgoingPence,
      remainingPence: totals.remainingPence,
    });
  }
  return groups;
}

/**
 * When an already-saved month's totals change, every later month's carried-in balance moves by the
 * same amount (mirror of _shift_later_months in backend/app/services/month_save.py). The shift is
 * additive, so a starting balance set by hand with "Edit amount" survives.
 */
export function shiftLaterMonths(later: MonthState[], before: MonthState, after: MonthState): void {
  seedNewPots(later, before, after);
  const was = calculateMonth(before).balancesFinalPence;
  const now = calculateMonth(after).balancesFinalPence;
  const deltas: Record<string, number> = {};
  for (const [key, finalPence] of Object.entries(now)) {
    const delta = finalPence - (was[key] ?? finalPence);
    if (delta !== 0) deltas[key] = delta;
  }
  // The rate a debt charges belongs to the debt, not to one month, so a changed rate is written
  // into every later month's own row — not additive like the balance, and it moves even for a
  // month whose starting balance was typed by hand, since the rate was never that figure's to keep.
  const rateChanges: Record<string, number> = {};
  for (const balance of after.balances) {
    const was_ = before.balances.find((b) => b.key === balance.key);
    if (was_ && was_.annualRate !== balance.annualRate) rateChanges[balance.key] = balance.annualRate;
  }
  let previous = after;
  for (const month of [...later].sort((x, y) => x.month.localeCompare(y.month))) {
    // A month saved before this account had a total of its own has no pot to move, so it is given
    // one, starting at what the month before it now finishes at. That figure already has the
    // movement in it, so the shift below leaves these alone. Without this, a savings account's
    // total would be the one figure that went stale when an earlier month was edited.
    const seeded = month.month === shiftMonth(previous.month, 1) ? seedDepositTotals(month, previous) : new Set<string>();
    previous = month;
    for (const [key, rate] of Object.entries(rateChanges)) {
      const balance = month.balances.find((b) => b.key === key);
      if (balance) balance.annualRate = rate;
    }
    for (const key of Object.keys(deltas)) {
      if (seeded.has(key)) continue;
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
 * Any pot — an account's own, or one made with "Create a pot" — keeps building month after month
 * like every other one, even into a month that already exists, unlike a plain expense or
 * transfer line, which stays each month's own business (see `carriesToNextMonth`). Brand new here
 * means the key was not part of `before` at all, so no month after `after` can have it either. It
 * is seeded into every later month in order, chained the same way any other pot is: starting at
 * whatever the month before it finishes at. Whichever line feeds it travels too — linked to a
 * line that month already has, if one shares its key, or added fresh at a zero amount otherwise —
 * so the pot always has something to belong to.
 */
function seedNewPots(later: MonthState[], before: MonthState, after: MonthState): void {
  const newKeys = after.balances
    .map((b) => b.key)
    .filter((key) => !before.balances.some((x) => x.key === key));
  if (newKeys.length === 0) return;
  // A transfer wins over another candidate, since it is the one line an account's own pot is
  // normally fed by (see `ensureAccountPot`).
  const ownerOf = new Map<Balance['key'], Entry>();
  for (const candidate of after.entries) {
    const key = linkedBalance(candidate);
    if (key === null) continue;
    if (!ownerOf.has(key) || candidate.kind === 'transfer') ownerOf.set(key, candidate);
  }
  let previousFinals = calculateMonth(after).balancesFinalPence;
  for (const month of [...later].sort((x, y) => x.month.localeCompare(y.month))) {
    let touched = false;
    for (const key of newKeys) {
      if (month.balances.some((b) => b.key === key)) continue;
      const ownerEntry = ownerOf.get(key);
      if (!ownerEntry) continue;
      const pot = after.balances.find((b) => b.key === key)!;
      const existingLine = month.entries.find((e) => e.key === ownerEntry.key);
      if (existingLine) {
        // Already here, carrying its own amount: only its link to the pot is new.
        existingLine.countsToward = ownerEntry.countsToward;
        existingLine.countsTowardDirection = ownerEntry.countsTowardDirection;
      } else {
        month.entries.push({ ...ownerEntry, amount: 0 });
      }
      const owningAccount = isDepositBalance(key) ? after.accounts.find((a) => depositBalanceKey(a.id) === key) : undefined;
      // The account itself travels with its pot: each month's own `accounts` is what the account
      // cards render from, so a brand new account seeded into an already-saved later month is
      // invisible there — its entry and balance exist, but nothing on screen shows them — unless
      // the account row comes along too. `month` may already hold this same account under a
      // different id (e.g. a historical case-variant duplicate), matched by name (trimmed,
      // case-insensitive) as well as id — that row is left exactly as `month` already has it,
      // since it is that month's own and authoritative, not `after`'s to overwrite.
      const hasOwningAccount = owningAccount
        ? month.accounts.some(
            (a) =>
              a.id === owningAccount.id || a.name.trim().toLowerCase() === owningAccount.name.trim().toLowerCase(),
          )
        : false;
      if (owningAccount && !hasOwningAccount) {
        month.accounts.push({ ...owningAccount });
      }
      month.balances.push({
        key,
        label: pot.label,
        base: (previousFinals[key] ?? 0) / 100,
        baseManual: false,
        annualRate: pot.annualRate,
      });
      touched = true;
    }
    if (touched) previousFinals = calculateMonth(month).balancesFinalPence;
  }
}

/**
 * Give `month` any per-account total that `previous` has and it lacks, starting at what `previous`
 * finishes at. Answers which keys were added, since those need no shifting afterwards.
 */
function seedDepositTotals(month: MonthState, previous: MonthState): Set<string> {
  const added = new Set<string>();
  const finals = calculateMonth(previous).balancesFinalPence;
  for (const pot of previous.balances) {
    if (!isDepositBalance(pot.key) || month.balances.some((b) => b.key === pot.key)) continue;
    const account = month.accounts.find((a) => depositBalanceKey(a.id) === pot.key);
    if (!account) continue;
    month.balances.push({
      key: pot.key,
      label: pot.label,
      base: (finals[pot.key] ?? 0) / 100,
      baseManual: false,
      annualRate: pot.annualRate,
    });
    added.add(pot.key);
  }
  return added;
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
 * Fill `target` in from `source`: every line of `source`, with the amount it holds there, replaces
 * whatever `target` had — "Copy previous month" is a full resync onto the previous month's current
 * lines, not a merge, so a box deleted and saved out of `source` does not go on reappearing here
 * just because an earlier carry-forward had already planted a copy of it in `target`. Accounts are
 * resynced the same way: `target` takes on exactly `source`'s accounts, so one `target` has that
 * `source` has since dropped (e.g. a leftover default account from "Reset month") does not go on
 * sitting there as a stray extra card.
 *
 * Balances resync too, seeded at what `source` finishes each one at — not `source`'s own starting
 * figure, which would leave out everything that happened during `source` itself — the same figure
 * every other carry-forward in this file hands a pot that is only now starting to be tracked (see
 * `seedDepositTotals`/`seedNewPots`). In the normal case this is a no-op: `source` already is the
 * month before `target`, so this is exactly what `target` already carried in. It only matters after
 * "Reset month" has wiped `target` bare first, where it is this call's only chance to put a real
 * starting balance back rather than leaving every pot at zero.
 */
export function fillFromMonth(target: MonthState, source: MonthState): void {
  target.accounts = source.accounts.map((a) => ({ ...a }));
  target.entries = source.entries.map((e) => ({ ...e }));
  const finals = calculateMonth(source).balancesFinalPence;
  target.balances = source.balances.map((b) => ({
    key: b.key,
    label: b.label,
    base: (finals[b.key] ?? 0) / 100,
    baseManual: false,
    annualRate: b.annualRate,
  }));
}

/**
 * Make every carried-in starting balance agree with the month before it.
 *
 * A start that was not typed by hand *is* last month's total, so it is worked out here from the
 * month before rather than trusted: one stored by an older version of the app, or one whose
 * predecessor changed while this month was not loaded, otherwise goes on starting from a figure
 * that no longer matches what came before it, and every later month inherits the gap. Months are
 * walked in order, so a correction carries along the chain. This applies to every pot alike,
 * including a spending/cash account's own — its starting balance carries forward from what the
 * account finished the month before at, exactly like a savings, credit or mortgage pot.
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
    // A savings account's total exists from the month it was first paid into, so a later month may
    // have none of its own — nothing was put in that month, or it was saved before accounts had
    // totals at all. It is given one here, so what the account holds goes on carrying along the
    // chain as every other pot does.
    seedDepositTotals(month, previous);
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
 * Shared splice/reinsert behind `moveExpense` and `moveDeposit`: move the `kind`-matching line
 * keyed `key` into `accountId` and place it in that account's list, before `beforeKey` or last
 * when that is null. `onAccountChanged` runs only on a genuine cross-account move, before the
 * entry's `accountId` is overwritten, so it can still see where the line came from. Answers
 * whether anything actually moved.
 */
function moveEntryOfKind(
  state: MonthState,
  kind: Entry['kind'],
  key: string,
  accountId: string,
  beforeKey: string | null,
  onAccountChanged?: (entry: Entry) => void,
): boolean {
  if (key === beforeKey || !state.accounts.some((a) => a.id === accountId)) return false;
  const matches = (k: string) => (e: Entry) => e.kind === kind && e.key === k;
  const from = state.entries.findIndex(matches(key));
  if (from === -1) return false;

  const [entry] = state.entries.splice(from, 1);
  const found = beforeKey === null ? -1 : state.entries.findIndex(matches(beforeKey));
  const to = found === -1 ? state.entries.length : found; // an unknown line, or null: go last
  if (entry.accountId === accountId && to === from) {
    state.entries.splice(from, 0, entry); // dropped where it already was
    return false;
  }
  if (entry.accountId !== accountId) onAccountChanged?.(entry);
  entry.accountId = accountId;
  state.entries.splice(to, 0, entry);
  return true;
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
  return moveEntryOfKind(state, 'expense', key, accountId, beforeKey);
}

/**
 * Move a "Deposit" (`transfer`-kind) line into an account and place it in that account's list:
 * before `beforeKey`, or last when that is null. Mirrors `moveExpense`, with one difference: a
 * transfer's `countsToward` names the pot of the account it sits *on* (see `addDepositLine`), so a
 * cross-account move re-points it at the new account's pot rather than carrying the old one's key
 * along — unlike an expense, which never names a pot by default. Answers whether anything moved.
 */
export function moveDeposit(
  state: MonthState,
  key: string,
  accountId: string,
  beforeKey: string | null,
): boolean {
  return moveEntryOfKind(state, 'transfer', key, accountId, beforeKey, (entry) => {
    if (entry.countsToward === depositBalanceKey(entry.accountId)) {
      entry.countsToward = depositBalanceKey(accountId);
    }
  });
}

/**
 * Move an account to a new place in the list: before `beforeId`, or last when that is null.
 * Nothing about the account changes, only where it sits — its name, lines and totals, and any
 * Deposit line elsewhere naming it as a source, all travel with it. Order is what the payload
 * sends as `position`, so a move survives a save. Answers whether anything actually moved,
 * mirroring `moveExpense`.
 */
export function moveAccount(state: MonthState, accountId: string, beforeId: string | null): boolean {
  if (accountId === beforeId) return false;
  const from = state.accounts.findIndex((a) => a.id === accountId);
  if (from === -1) return false;

  const [account] = state.accounts.splice(from, 1);
  const found = beforeId === null ? -1 : state.accounts.findIndex((a) => a.id === beforeId);
  const to = found === -1 ? state.accounts.length : found; // an unknown account, or null: go last
  if (to === from) {
    state.accounts.splice(from, 0, account); // dropped where it already was
    return false;
  }
  state.accounts.splice(to, 0, account);
  return true;
}

export function accountTotals(totals: MonthTotals, accountId: string): AccountTotals {
  return totals.perAccount[accountId] ?? NO_ACCOUNT_TOTALS;
}
