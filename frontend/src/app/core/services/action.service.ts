import { Injectable, signal } from '@angular/core';

import { environment } from '../../../environments/environment';
import { MonthSavePayload } from '../../month/month-payload';
import { Account, AccountKind, Balance, BalanceDirection, Currency, CustomPotKey, DepositBalanceKey, Entry, EntryKind, LegacyBalanceKey, MonthState, createEmptyMonth, isCustomPotBalance, isDepositBalance, newId } from '../../month/month.model';
import { LEGACY_BALANCE_KEYS } from '../../month/month-calc';

export type CommandStatus = 'pending' | 'succeeded' | 'superseded' | 'failed';

export interface CommandResult {
  commandId: string;
  status: CommandStatus;
  error?: string | null;
}

interface ServerMonth {
  month: string;
  status: 'draft' | 'saved';
  revision: number;
  // `currency` is optional on the wire: a month saved before Phase 1 of multi-currency accounts
  // carries no such field, and defaults to GBP the same way `toMonthState` below does.
  accounts: { id: string; name: string; kind: AccountKind; currency?: Currency }[];
  entries: {
    kind: EntryKind;
    key: string;
    label: string;
    amountPence: number;
    accountId: string;
    isCustom: boolean;
    meta?: Record<string, unknown>;
    sourceAccountId: string | null;
    // Optional on the wire: a month saved before Phase 2 of multi-currency accounts carries
    // neither field, and both default to null the same way `toMonthState` below handles any other
    // optional field added over this session.
    destAmountPence?: number | null;
    fxRateMicros?: number | null;
  }[];
  balances: { key: string; label: string; basePence: number; baseIsManual?: boolean; annualRateBp?: number }[];
  fields: { kind: EntryKind; key: string; label: string; accountId: string | null }[];
}

const TOKEN_KEY = 'ft.accessToken';
const EMAIL_KEY = 'ft.email';

/** Talks to the FastAPI gateway. The browser never sees Azure credentials, only a JWT. */
@Injectable({ providedIn: 'root' })
export class ActionService {
  readonly email = signal<string | null>(this.read(EMAIL_KEY));

  // The most recent save started for each month, keyed by `YYYY-MM`. A save in flight compares
  // its own number against this on every poll: if a later save for the same month has since
  // started, the server's eventual answer to the earlier one is stale and must not win — only
  // the newest save's outcome may ever set the UI's success/failure state.
  private readonly latestSaveToken = new Map<string, number>();

  get signedIn(): boolean {
    return this.read(TOKEN_KEY) !== null;
  }

  async register(email: string, password: string): Promise<void> {
    await this.authenticate('/api/auth/register', email, password);
  }

  async login(email: string, password: string): Promise<void> {
    await this.authenticate('/api/auth/login', email, password);
  }

  signOut(): void {
    this.write(TOKEN_KEY, null);
    this.write(EMAIL_KEY, null);
    this.email.set(null);
  }

  /**
   * Command: the gateway answers 202 immediately; a job persists it; we poll the status table.
   * Starting this bumps the month's save token, so an earlier call still polling for the same
   * month immediately knows its own answer is stale once it next checks (see `waitForCommand`).
   */
  async saveMonth(payload: MonthSavePayload, idempotencyKey: string = crypto.randomUUID()): Promise<CommandResult> {
    const monthKey = payload.month.slice(0, 7);
    const token = (this.latestSaveToken.get(monthKey) ?? 0) + 1;
    this.latestSaveToken.set(monthKey, token);

    const accepted = await this.request<{ commandId: string; status: CommandStatus }>(
      'POST',
      `/api/months/${monthKey}/save`,
      payload,
      { 'Idempotency-Key': idempotencyKey },
    );
    return this.waitForCommand(accepted.commandId, monthKey, token);
  }

  async loadMonths(): Promise<MonthState[]> {
    const list = await this.request<{ month: string }[]>('GET', '/api/months');
    const months = await Promise.all(list.map((m) => this.request<ServerMonth>('GET', `/api/months/${m.month}`)));
    return months.map(toMonthState);
  }

  /**
   * `token` is this call's own save number for `monthKey`; `superseded` below means "a newer save
   * for this month has started since", not the server's own idempotency-conflict status of the
   * same name — either way, this call's result is stale and must not be allowed to set the UI's
   * state, so it is returned early rather than left to keep polling for an answer nothing uses.
   */
  private async waitForCommand(commandId: string, monthKey: string, token: number): Promise<CommandResult> {
    for (let attempt = 0; attempt < 10; attempt++) {
      if (this.latestSaveToken.get(monthKey) !== token) return { commandId, status: 'superseded' };
      const result = await this.request<CommandResult>('GET', `/api/commands/${commandId}`);
      if (result.status !== 'pending') {
        return this.latestSaveToken.get(monthKey) === token ? result : { commandId, status: 'superseded' };
      }
      // A month is usually applied within a few milliseconds of the response, so the first wait is
      // short and saving feels immediate; the rest are a second apart, as a slow one deserves.
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 150 : 1000));
    }
    return this.latestSaveToken.get(monthKey) === token ? { commandId, status: 'pending' } : { commandId, status: 'superseded' };
  }

  private async authenticate(path: string, email: string, password: string): Promise<void> {
    const body = await this.request<{ access_token: string; user: { email: string } }>(
      'POST',
      path,
      { email, password },
      {},
      false,
    );
    this.write(TOKEN_KEY, body.access_token);
    this.write(EMAIL_KEY, body.user.email);
    this.email.set(body.user.email);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    auth = true,
  ): Promise<T> {
    const token = this.read(TOKEN_KEY);
    const response = await fetch(environment.apiBaseUrl + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 401 && auth) this.signOut();
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      const message = detail?.message ?? detail?.detail?.message ?? `Request failed (${response.status})`;
      throw new Error(typeof message === 'string' ? message : 'Request failed');
    }
    return response.json() as Promise<T>;
  }

  // localStorage can throw (private windows, blocked storage): degrade to "not signed in".
  private read(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private write(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }
}

function toMonthState(server: ServerMonth): MonthState {
  const accounts: Account[] = server.accounts.map(({ id, name, kind, currency }) => ({ id, name, kind, currency: currency ?? 'GBP' }));
  const fallbackAccount = accounts[0]?.id ?? newId();

  // Fallback for a draft stored before carry-forward wrote its lines: rebuild them from the catalogue.
  const entries: Entry[] = server.entries.length
    ? server.entries.map((e) => ({
        kind: e.kind,
        key: e.key,
        label: e.label,
        amount: e.amountPence / 100,
        accountId: e.accountId,
        isCustom: e.isCustom,
        // A money-in line names no total of its own: it always feeds the one belonging to the
        // account it was paid into. Months saved before that was settled still carry a name in
        // their meta; dropping it here keeps it out of the payload, so it clears on the next
        // save. The totals ignore it either way (see linkedBalance).
        countsToward: e.kind === 'deposit' ? null : asCountsToward(e.meta?.['countsToward']),
        countsTowardDirection: e.kind === 'deposit' ? null : asDirection(e.meta?.['countsTowardDirection']),
        sourceAccountId: e.sourceAccountId,
        destAmount: e.kind === 'transfer' && e.destAmountPence != null ? String(e.destAmountPence / 100) : null,
        fxRateMicros: e.kind === 'transfer' ? e.fxRateMicros ?? null : null,
      }))
    : server.fields.map((f) => ({
        kind: f.kind,
        key: f.key,
        label: f.label,
        amount: 0,
        accountId: f.accountId ?? fallbackAccount,
        isCustom: f.key.startsWith('c_'),
        countsToward: null,
        countsTowardDirection: null,
        sourceAccountId: null,
        destAmount: null,
        fxRateMicros: null,
      }));

  // There are no fixed built-in pots any more: every balance the server holds is either an
  // account's own pot or one a user made with "Create a pot" — `syncDepositBalances` /
  // `syncCustomPotBalances` drop any whose account or expense has since gone.
  const balances: Balance[] = server.balances.map(toBalance);
  const template = createEmptyMonth(server.month);

  return { month: server.month, revision: server.revision, accounts: accounts.length ? accounts : template.accounts, entries, balances };
}

/** Pence and basis points on the wire, pounds and percent in the UI. */
function toBalance(wire: ServerMonth['balances'][number]): Balance {
  return {
    key: wire.key as Balance['key'],
    label: wire.label,
    base: wire.basePence / 100,
    baseManual: wire.baseIsManual ?? false,
    annualRate: (wire.annualRateBp ?? 0) / 100,
  };
}

/**
 * What a line's `countsToward` may name: an account's pot, one a custom expense made for itself,
 * or — a month saved before either existed — one of the old fixed totals.
 */
function asCountsToward(value: unknown): DepositBalanceKey | CustomPotKey | LegacyBalanceKey | null {
  if (typeof value !== 'string') return null;
  if (isCustomPotBalance(value)) return value;
  if (isDepositBalance(value)) return value;
  if (LEGACY_BALANCE_KEYS.has(value as LegacyBalanceKey)) return value as LegacyBalanceKey;
  return null;
}

function asDirection(value: unknown): BalanceDirection | null {
  return value === 'add' || value === 'subtract' ? value : null;
}
