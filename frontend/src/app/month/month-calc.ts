import {
  Account,
  Balance,
  BuiltInBalanceKey,
  DEPOSIT_ACCOUNT_KINDS,
  Entry,
  MonthState,
  customPotOwner,
  depositBalanceKey,
  isCustomPotBalance,
  isDepositBalance,
  shiftMonth,
  transferEntryKey,
} from './month.model';

type Linkable = Pick<Entry, 'kind' | 'key' | 'accountId' | 'countsToward' | 'countsTowardDirection'>;

/** Expense key -> balance it feeds. Mirror of LINKED_EXPENSES in backend/app/services/summary.py. */
export const LINKED_EXPENSES: Record<string, BuiltInBalanceKey> = {
  savings: 'savings',
  tax: 'tax_saved',
  credit_card: 'credit_card',
  mortgage: 'mortgage',
};

/**
 * Totals whose payments are partly interest. A mortgage payment is: most of it covers the month's
 * interest at first and only the rest comes off what is owed. Everything else takes a payment in
 * full — money moved into savings is all savings. Mirror of INTEREST_BEARING in the backend.
 */
export const INTEREST_BEARING = new Set<Balance['key']>(['mortgage']);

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
  remainingPence: number; // pocket money
  balancesDeltaPence: Record<string, number>; // what the month's lines moved, interest included
  balancesInterestPence: Record<string, number>; // the interest part of that, for the UI to show
  balancesFinalPence: Record<string, number>;
  perAccount: Record<string, AccountTotals>;
}

/** A total its lines pay off (a card, a mortgage) instead of growing. Mirror of REDUCING_BALANCES. */
const REDUCING = new Set<Balance['key']>(['credit_card', 'mortgage']);

/**
 * Which total a line feeds: a built-in expense key, or the one the user chose. Mirror of
 * linked_balance().
 *
 * A money-in line always feeds the total of the account it was paid into, and never Savings: the
 * Savings expense leaving the account that pays it *is* the month's saving, and the money-in lines
 * only say how that money was then split up, so letting one feed Savings as well would count the
 * same money twice. An older line that still names a total is ignored for the same reason. (New
 * money-in lines can no longer be added — see the account cards' template — but an older one still
 * feeds its total exactly as it always did, for whichever month it was saved against.)
 *
 * A Deposit line feeds the same total, on the one account it is possible for: a savings or
 * investments account funded from another — the only money in such an account can take now that
 * the UI no longer offers adding a money-in line to one. `linked` needs the account's current kind
 * to tell this apart from an ordinary transfer, which is why this takes `accounts` and the other
 * two mirrors of it (`carriesToNextMonth`, the backend's `linked_balance`) do not need to.
 */
export function linkedBalance(entry: Linkable, accounts: Pick<Account, 'id' | 'kind'>[] = []): Balance['key'] | null {
  if (entry.kind === 'deposit') return depositBalanceKey(entry.accountId);
  if (entry.kind === 'transfer') {
    // A savings or investments account has no other way left to feed its own total (see
    // syncDepositBalances and the account cards' template), so its one Deposit line now does the
    // job a money-in line used to: `accounts` is how this looks up what kind the entry's account
    // currently is, since the entry itself does not say.
    const account = accounts.find((a) => a.id === entry.accountId);
    return account && DEPOSIT_ACCOUNT_KINDS.has(account.kind) ? depositBalanceKey(entry.accountId) : null;
  }
  const builtIn = entry.kind === 'expense' ? LINKED_EXPENSES[entry.key] : undefined;
  return builtIn ?? entry.countsToward ?? null;
}

/**
 * Give every account that should have a total of its own one, and take away the ones no account
 * needs any more. Answers whether anything changed.
 *
 * An account whose kind is there to hold money put aside — savings or investments — always has
 * one, from the moment it is added and before anything has been paid in: holding a balance is what
 * the account is for, so the page shows it at zero and "Edit start" can seed it with whatever the
 * account already holds. Any other kind gets one only while it has money-in lines or a figure to
 * carry, so a total never vanishes because a kind was changed under it, and a pot with no lines, no
 * money and no reason to exist is dropped.
 *
 * The total is an ordinary pot: it starts where last month's finished, the user may type a starting
 * figure instead, and this month's money-in lines add to it — so what is put aside in that account
 * builds up month after month rather than reading as this month's split alone. Its label follows
 * the account's name, since that is what the page calls the total.
 */
export function syncDepositBalances(state: MonthState): boolean {
  const wanted = new Set<string>();
  let changed = false;
  for (const account of state.accounts) {
    const key = depositBalanceKey(account.id);
    const existing = state.balances.find((b) => b.key === key);
    const carries = existing !== undefined && (toSignedPence(existing.base) !== 0 || existing.baseManual);
    const hasLines = state.entries.some((e) => e.kind === 'deposit' && e.accountId === account.id);
    if (!DEPOSIT_ACCOUNT_KINDS.has(account.kind) && !hasLines && !carries) continue;
    wanted.add(key);
    if (existing === undefined) {
      state.balances.push({ key, label: account.name, base: 0, baseManual: false, annualRate: 0 });
      changed = true;
    } else if (existing.label !== account.name) {
      existing.label = account.name;
      changed = true;
    }
  }
  const kept = state.balances.filter((b) => !isDepositBalance(b.key) || wanted.has(b.key));
  if (kept.length !== state.balances.length) {
    state.balances = kept;
    changed = true;
  }
  return changed;
}

/**
 * Give every funded account exactly one "Deposit" line, and take away the one belonging to an
 * account no longer funded by another. Answers whether anything changed, mirroring
 * `syncDepositBalances`.
 *
 * The line is typed in directly rather than derived, so there is nothing to seed it with beyond
 * zero; an existing figure is left alone. Its account is what decides who it is added to — see
 * `calculateMonth` — so changing "Funded from" simply redirects the same figure to the new funder
 * without this needing to do anything about it.
 */
export function syncTransferEntries(state: MonthState): boolean {
  const wanted = new Set<string>();
  let changed = false;
  for (const account of state.accounts) {
    if (!account.fundedBy) continue;
    const key = transferEntryKey(account.id);
    wanted.add(key);
    if (!state.entries.some((e) => e.kind === 'transfer' && e.key === key)) {
      state.entries.push({
        kind: 'transfer',
        key,
        label: 'Deposit',
        amount: 0,
        accountId: account.id,
        isCustom: false,
        countsToward: null,
        countsTowardDirection: null,
      });
      changed = true;
    }
  }
  const kept = state.entries.filter((e) => e.kind !== 'transfer' || wanted.has(e.key));
  if (kept.length !== state.entries.length) {
    state.entries = kept;
    changed = true;
  }
  return changed;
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
 * Walking up the funding chain from `sourceId`, do we arrive back at `accountId`?
 *
 * Funding may be chained — the current account tops the card up, the card tops the savings pot up
 * — with each link's own "Deposit" figure typed in independently. A loop is the one shape
 * that cannot work, where funding never bottoms out at an account that pays for itself, so it is
 * the only one refused. The visited set also stops a loop already present in the data from
 * spinning here. Mirror of the check in the backend's schema.
 */
export function fundingWouldLoop(accounts: Account[], accountId: string, sourceId: string): boolean {
  const sourceOf = new Map(accounts.map((a) => [a.id, a.fundedBy]));
  const seen = new Set<string>();
  let node: string | null | undefined = sourceId;
  while (node) {
    if (node === accountId) return true;
    if (seen.has(node)) return false; // a loop that does not pass through `accountId`
    seen.add(node);
    node = sourceOf.get(node);
  }
  return false;
}

/** The accounts `account` may be funded from: every other one that would not make a loop. */
export function fundingSources(accounts: Account[], account: Account): Account[] {
  return accounts.filter((a) => a.id !== account.id && !fundingWouldLoop(accounts, account.id, a.id));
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
export function monthlyInterestPence(balance: Pick<Balance, 'key' | 'base' | 'annualRate'>): number {
  if (!INTEREST_BEARING.has(balance.key)) return 0;
  const rate = Number(balance.annualRate);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return Math.round((Math.max(0, toSignedPence(balance.base)) * rate) / 1200);
}

export function calculateMonth(state: MonthState): MonthTotals {
  let income = 0;
  let outgoing = 0;
  // i: income paid in, o: expenses paid out, e: income already spoken for by a total,
  // t: moved in by this account's own "Deposit" line
  const perAccount: Record<string, { i: number; o: number; e: number; t: number }> = {};
  const bucket = (id: string) => (perAccount[id] ??= { i: 0, o: 0, e: 0, t: 0 });
  // The built-ins always show a movement, even of zero; an account's own total is
  // only here when the month has one.
  const balancesDeltaPence: Record<string, number> = { savings: 0, tax_saved: 0, holidays: 0, credit_card: 0, mortgage: 0 };
  for (const balance of state.balances) balancesDeltaPence[balance.key] ??= 0;
  // Every account has a row, so one with no lines of its own still shows what it was sent.
  for (const account of state.accounts) bucket(account.id);
  // Who funds whom, and what kind each account currently is — a transfer entry needs both, to
  // decide whether it also belongs on its funder's Out (see the 'transfer' branch below).
  const fundedBy: Record<string, string> = {};
  const accountKindOf: Record<string, Account['kind']> = {};
  for (const account of state.accounts) {
    if (account.fundedBy) fundedBy[account.id] = account.fundedBy;
    accountKindOf[account.id] = account.kind;
  }
  // Totals this month put something against: only those are charged their month of interest, so a
  // month left empty does not quietly grow the mortgage before its payment has been entered.
  const paid = new Set<string>();

  for (const entry of state.entries) {
    const pence = toPence(entry.amount);
    const linked = linkedBalance(entry, state.accounts);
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
      outgoing += pence;
      bucket(entry.accountId).o += pence;
    } else if (entry.kind === 'transfer') {
      // Always shows as In on the account it was moved to. Whether it also shows as Out on the
      // account funding it depends on what it actually is:
      //
      // On a savings or investments account it is a split of money a real expense already took
      // off the funding account once — the same reason a deposit touches no account's in or out —
      // so it must not be subtracted a second time there. Splitting the same saving across two
      // such accounts, both funded from the same place, costs that place nothing extra either.
      //
      // Anywhere else it is itself the real expense: nothing else on the funding account already
      // accounted for this money leaving, so it has to be the thing that does.
      bucket(entry.accountId).t += pence;
      const funder = fundedBy[entry.accountId];
      if (funder && !DEPOSIT_ACCOUNT_KINDS.has(accountKindOf[entry.accountId])) {
        bucket(funder).o += pence;
      }
    }
    // Money in on a savings account is in neither: it says how what was already saved has been
    // split up, and the Savings expense that moved the money has been counted once already, so
    // counting it here would take it off the month twice. All it does is build up the account's
    // own total, which `linked` names.
    if (linked) {
      balancesDeltaPence[linked] = (balancesDeltaPence[linked] ?? 0) + balanceDirection(entry, linked) * pence;
      // An empty box is a line waiting to be filled in, not a payment, so it charges no interest.
      if (pence > 0) paid.add(linked);
    }
  }

  // Interest is added to what is owed, so a payment only comes off the debt by what is left of it
  // once the month's interest is covered: that remainder is the capital repaid. `balancesDeltaPence`
  // is signed, so each total's own direction is already in it.
  const balancesInterestPence: Record<string, number> = {};
  const balancesFinalPence: Record<string, number> = {};
  for (const balance of state.balances) {
    const interest = paid.has(balance.key) ? monthlyInterestPence(balance) : 0;
    balancesInterestPence[balance.key] = interest;
    balancesDeltaPence[balance.key] = (balancesDeltaPence[balance.key] ?? 0) + interest;
    balancesFinalPence[balance.key] = toSignedPence(balance.base) + balancesDeltaPence[balance.key];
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
          transferInPence: v.t,
          availablePence: v.i + v.t - v.o - v.e,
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
  let previous = after;
  for (const month of [...later].sort((x, y) => x.month.localeCompare(y.month))) {
    // A month saved before this account had a total of its own has no pot to move, so it is given
    // one, starting at what the month before it now finishes at. That figure already has the
    // movement in it, so the shift below leaves these alone. Without this, a savings account's
    // total would be the one figure that went stale when an earlier month was edited.
    const seeded = month.month === shiftMonth(previous.month, 1) ? seedDepositTotals(month, previous) : new Set<string>();
    previous = month;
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
 * Give `month` any per-account total that `previous` has and it lacks, starting at what `previous`
 * finishes at. Answers which keys were added, since those need no shifting afterwards.
 */
function seedDepositTotals(month: MonthState, previous: MonthState): Set<string> {
  const added = new Set<string>();
  const finals = calculateMonth(previous).balancesFinalPence;
  for (const pot of previous.balances) {
    if (!isDepositBalance(pot.key) || month.balances.some((b) => b.key === pot.key)) continue;
    if (!month.accounts.some((a) => depositBalanceKey(a.id) === pot.key)) continue;
    month.balances.push({ key: pot.key, label: pot.label, base: (finals[pot.key] ?? 0) / 100, baseManual: false, annualRate: 0 });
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

/**
 * Move an account to a new place in the list: before `beforeId`, or last when that is null.
 * Nothing about the account changes, only where it sits — its name, lines and totals, and any
 * other account's `fundedBy` pointing at it, all travel with it. Order is what the payload sends
 * as `position`, so a move survives a save. Answers whether anything actually moved, mirroring
 * `moveExpense`.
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
