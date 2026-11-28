import { Injectable, signal } from '@angular/core';

import { environment } from '../../../environments/environment';
import { MonthSavePayload } from '../../month/month-payload';
import { Account, AccountKind, BUILT_IN_BALANCE_KEYS, Balance, BalanceDirection, BuiltInBalanceKey, CustomPotKey, Entry, EntryKind, MonthState, createEmptyMonth, isCustomPotBalance, isDepositBalance, newId } from '../../month/month.model';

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
  accounts: { id: string; name: string; kind: AccountKind; fundedByAccountId: string | null }[];
  entries: { kind: EntryKind; key: string; label: string; amountPence: number; accountId: string; isCustom: boolean; meta?: Record<string, unknown> }[];
  balances: { key: string; label: string; basePence: number; baseIsManual?: boolean; annualRateBp?: number }[];
  fields: { kind: EntryKind; key: string; label: string; accountId: string | null }[];
}

const TOKEN_KEY = 'ft.accessToken';
const EMAIL_KEY = 'ft.email';

/** Talks to the FastAPI gateway. The browser never sees Azure credentials, only a JWT. */
@Injectable({ providedIn: 'root' })
export class ActionService {
  readonly email = signal<string | null>(this.read(EMAIL_KEY));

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

  /** Command: the gateway answers 202 immediately; a job persists it; we poll the status table. */
  async saveMonth(payload: MonthSavePayload, idempotencyKey: string = crypto.randomUUID()): Promise<CommandResult> {
    const accepted = await this.request<{ commandId: string; status: CommandStatus }>(
      'POST',
      `/api/months/${payload.month.slice(0, 7)}/save`,
      payload,
      { 'Idempotency-Key': idempotencyKey },
    );
    return this.waitForCommand(accepted.commandId);
  }

  async loadMonths(): Promise<MonthState[]> {
    const list = await this.request<{ month: string }[]>('GET', '/api/months');
    const months = await Promise.all(list.map((m) => this.request<ServerMonth>('GET', `/api/months/${m.month}`)));
    return months.map(toMonthState);
  }

  private async waitForCommand(commandId: string): Promise<CommandResult> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = await this.request<CommandResult>('GET', `/api/commands/${commandId}`);
      if (result.status !== 'pending') return result;
      // A month is usually applied within a few milliseconds of the response, so the first wait is
      // short and saving feels immediate; the rest are a second apart, as a slow one deserves.
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 150 : 1000));
    }
    return { commandId, status: 'pending' };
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
  const accounts: Account[] = server.accounts.map(({ id, name, kind, fundedByAccountId }) => ({ id, name, kind, fundedBy: fundedByAccountId }));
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
      }));

  const template = createEmptyMonth(server.month);
  const balances: Balance[] = [
    // The built-ins always exist: the template supplies any the server has never stored.
    ...template.balances.map((b) => {
      const found = server.balances.find((s) => s.key === b.key);
      return found ? toBalance(found) : { ...b };
    }),
    // An account's own total: one per account, so there is none of it in the template.
    // It is taken as it comes, and `syncDepositBalances` drops any whose account has gone.
    ...server.balances.filter((b) => isDepositBalance(b.key)).map(toBalance),
    // A pot a user made with "Accumulate in Month totals": one per expense, same reasoning.
    // `syncCustomPotBalances` drops any whose expense has gone.
    ...server.balances.filter((b) => isCustomPotBalance(b.key)).map(toBalance),
  ];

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
 * What a line's `countsToward` may name: a built-in total, or a pot it made for itself with
 * "Accumulate in Month totals". An account's own total is never one of these — it is fed by its
 * own money-in lines, not chosen by a line elsewhere.
 */
function asCountsToward(value: unknown): BuiltInBalanceKey | CustomPotKey | null {
  if (typeof value === 'string' && isCustomPotBalance(value)) return value;
  return BUILT_IN_BALANCE_KEYS.find((key) => key === value) ?? null;
}

function asDirection(value: unknown): BalanceDirection | null {
  return value === 'add' || value === 'subtract' ? value : null;
}
