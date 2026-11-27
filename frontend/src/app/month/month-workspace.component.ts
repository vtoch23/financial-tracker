import { CurrencyPipe } from '@angular/common';
import { Component, DoCheck, HostListener, effect, inject, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ActionService } from '../core/services/action.service';
import {
  MonthTotals,
  accountTotals,
  applyLayout,
  balanceDirection,
  applyLayoutToLaterMonths,
  calculateMonth,
  fillFromMonth,
  shiftLaterMonths,
  toSignedPence,
} from './month-calc';
import { buildMonthPayload } from './month-payload';
import {
  ACCOUNT_KINDS,
  Account,
  Balance,
  BalanceDirection,
  Entry,
  EntryKind,
  MonthState,
  cloneMonth,
  createEmptyMonth,
  customKey,
  monthLabel,
  newId,
  shiftMonth,
} from './month.model';

type SaveState = 'idle' | 'saving' | 'done' | 'error';

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@Component({
  selector: 'app-month-workspace',
  standalone: true,
  imports: [FormsModule, CurrencyPipe],
  template: `
    <main class="mx-auto max-w-[1920px] px-4 py-4 sm:px-6 lg:px-8">
      <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p class="text-[10px] font-bold uppercase tracking-[0.2em] text-indigo-600">Monthly budget</p>
          <h1 class="text-2xl font-black tracking-tight text-slate-950">My finances</h1>
        </div>

        <div class="flex items-center gap-2">
        <button type="button" class="flex h-11 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 shadow-sm hover:bg-indigo-100 disabled:opacity-40 disabled:hover:bg-indigo-50" [disabled]="!canCopyFromPrevious" (click)="copyFromPreviousMonth()" title="Fills this month in with every amount from the month before it, replacing what is there. Nothing is saved until you press Save month.">
          <span aria-hidden="true">←</span> Copy from previous month
        </button>
        <div class="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" [disabled]="!canGoBack" (click)="previousMonth()" aria-label="Previous month">←</button>
          <div class="min-w-[138px] text-center">
            <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Viewing</p>
            <p class="text-sm font-black text-slate-800">{{ label }}</p>
          </div>
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" [disabled]="!canGoForward" (click)="nextMonth()" aria-label="Next month">→</button>
        </div>
        </div>
      </header>

      @if (dirty || status || blockedMessage || saveMessage) {
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm" role="status">
        <div aria-live="polite">
          @if (status) { <p class="text-xs font-bold text-slate-700">{{ status }}</p> }
          @if (blockedMessage) { <p class="text-[11px] text-amber-700">{{ blockedMessage }}</p> }
          @if (saveMessage) { <p class="text-[11px]" [class]="saveState === 'error' ? 'text-rose-600' : 'text-slate-500'">{{ saveMessage }}</p> }
        </div>
        <div class="flex items-center gap-2">
          @if (dirty) {
            <button type="button" class="rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100" (click)="discardChanges()">Discard</button>
            <button type="button" class="rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50" [disabled]="saveState === 'saving'" (click)="saveMonth()" title="Press Enter to save">Save month</button>
          }
        </div>
      </div>
      }

      <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div class="space-y-4">
          <!-- Income: its own section, not part of any account -->
          <section class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" aria-labelledby="income-heading">
            <div class="mb-2 flex items-center justify-between">
              <h2 id="income-heading" class="text-sm font-black text-slate-900">Income</h2>
              <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addIncome()">
                <span class="text-base leading-none">+</span> Income
              </button>
            </div>
            <div class="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
              @for (entry of incomeEntries; track entry.key) {
                <div class="rounded-xl border px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-indigo-100" [class]="entry.isCustom ? 'border-dashed border-indigo-300 bg-indigo-50/30' : 'border-emerald-200 bg-emerald-50/50'">
                  <div class="flex h-8 items-center gap-2">
                    @if (entry.isCustom) {
                      <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-indigo-700 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Custom field name" />
                    } @else {
                      <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-emerald-800">{{ entry.label }}</span>
                    }
                    <span class="text-sm font-bold text-slate-400">£</span>
                    <input class="w-24 border-0 bg-transparent text-right text-lg font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                    @if (entry.isCustom) {
                      <button type="button" class="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label">×</button>
                    }
                  </div>
                  @if (state.accounts.length > 1) {
                    <label class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Paid into
                      <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600" [(ngModel)]="entry.accountId" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' paid into account'">
                        @for (a of state.accounts; track a.id) { <option [ngValue]="a.id">{{ a.name }}</option> }
                      </select>
                    </label>
                  }
                  @if (entry.isCustom) {
                    <label class="mt-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Counts toward
                      <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600" [ngModel]="incomeTotalValue(entry)" (ngModelChange)="setIncomeTotal(entry, $event)" [attr.aria-label]="entry.label + ' counts toward'" title="This income always counts toward Total income. Pick a total here to also have it add to, or take off, one of the totals on the right — a refund can pay the credit card down.">
                        @for (o of incomeTotalOptions; track o.value) { <option [value]="o.value">{{ o.label }}</option> }
                      </select>
                    </label>
                  }
                </div>
              }
            </div>
          </section>

          <!-- Accounts: what goes in and what comes out of each -->
          <section aria-labelledby="accounts-heading">
            <div class="mb-2 flex items-center justify-between">
              <h2 id="accounts-heading" class="text-sm font-black text-slate-900">Accounts</h2>
              <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addAccount()">
                <span class="text-base leading-none">+</span> Account
              </button>
            </div>

            <div class="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(300px,1fr))]">
              @for (account of state.accounts; track account.id) {
                <article class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" [attr.aria-label]="account.name + ' account'">
                  <div class="mb-2 flex items-center gap-2">
                    <input class="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 text-sm font-black text-slate-900 outline-none hover:border-slate-200 focus:border-indigo-400" [(ngModel)]="account.name" (ngModelChange)="markChanged()" [attr.aria-label]="'Account name'" />
                    <select class="h-7 rounded-lg border border-slate-200 bg-white px-1 text-[11px] font-semibold text-slate-600" [(ngModel)]="account.kind" (ngModelChange)="markChanged()" aria-label="Account type">
                      @for (k of kinds; track k.value) { <option [ngValue]="k.value">{{ k.label }}</option> }
                    </select>
                    @if (state.accounts.length > 1) {
                      <button type="button" class="h-7 w-7 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeAccount(account.id)" [attr.aria-label]="'Remove ' + account.name">×</button>
                    }
                  </div>

                  @if (state.accounts.length > 1) {
                    <label class="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Funded from
                      <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600 disabled:opacity-50" [ngModel]="account.fundedBy" (ngModelChange)="setFunding(account, $event)" [disabled]="fundsOthers(account.id)" [attr.title]="fundsOthers(account.id) ? 'This account funds another one' : null" aria-label="Funded from">
                        <option [ngValue]="null">Its own income</option>
                        @for (o of fundingOptions(account); track o.id) { <option [ngValue]="o.id">{{ o.name }}</option> }
                      </select>
                    </label>
                  }

                  @if (account.fundedBy) {
                    <div class="mb-2">
                      <p class="mb-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">Money in</p>
                      <div class="flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5" [attr.title]="'Covers the expenses below, moved from ' + accountName(account.fundedBy)">
                        <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-indigo-700">Move to here</span>
                        <span class="text-base font-black text-indigo-900" data-testid="transfer-in">{{ pounds(accountTotals(account.id).transferInPence) | currency:'GBP':'symbol':'1.0-2' }}</span>
                      </div>
                    </div>
                  }

                  <div class="mb-2">
                    <div class="mb-1 flex items-center justify-between">
                      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Money out</p>
                      <button type="button" class="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="addEntry(account.id, 'expense')">+ Expense</button>
                    </div>
                    <div class="space-y-1.5">
                      @if (showsRemainingToMove(account)) {
                        <div class="flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5" title="Income paid into this account minus its own expenses: what is left to move to the other accounts">
                          <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-indigo-700">Remaining to move</span>
                          <span class="text-base font-black" [class]="availableOf(account.id) < 0 ? 'text-rose-600' : 'text-indigo-900'" data-testid="remaining-to-move">{{ pounds(availableOf(account.id)) | currency:'GBP':'symbol':'1.0-2' }}</span>
                        </div>
                      }
                      @for (entry of entriesFor(account.id, 'expense'); track entry.key) {
                        <div class="flex h-10 items-center gap-2 rounded-xl border px-2.5 focus-within:ring-2 focus-within:ring-indigo-100" [class]="entry.isCustom ? 'border-dashed border-indigo-300 bg-indigo-50/30' : entry.key === 'savings' ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'">
                          @if (entry.isCustom) {
                            <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-indigo-700 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Custom field name" />
                            <select class="h-6 w-[86px] shrink-0 rounded-md border border-slate-200 bg-white px-1 text-[10px] font-semibold text-slate-500" [ngModel]="entry.countsToward" (ngModelChange)="setCountsToward(entry, $event)" [attr.aria-label]="entry.label + ' counts toward'" title="Make this expense count toward one of the totals on the right">
                              <option [ngValue]="null">No total</option>
                              @for (b of state.balances; track b.key) { <option [ngValue]="b.key">{{ shortLabel(b) }}</option> }
                            </select>
                          } @else {
                            <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider" [class]="entry.key === 'savings' ? 'text-emerald-700' : 'text-slate-500'">{{ entry.label }}</span>
                          }
                          <span class="text-sm font-bold text-slate-400">£</span>
                          <input class="w-20 border-0 bg-transparent text-right text-base font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                          <button type="button" class="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label">×</button>
                        </div>
                      } @empty {
                        @if (!showsRemainingToMove(account)) {
                          <p class="px-1 text-[11px] text-slate-400">Nothing yet</p>
                        }
                      }
                    </div>
                  </div>

                  <dl class="mt-2 grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 text-center">
                    <div><dt class="text-[10px] font-bold uppercase text-slate-400">In</dt><dd class="text-sm font-black text-emerald-700" data-testid="account-in">{{ pounds(inOf(account.id)) | currency:'GBP':'symbol':'1.0-2' }}</dd></div>
                    <div><dt class="text-[10px] font-bold uppercase text-slate-400">Out</dt><dd class="text-sm font-black text-slate-900" data-testid="account-out">{{ pounds(outOf(account.id)) | currency:'GBP':'symbol':'1.0-2' }}</dd></div>
                  </dl>
                </article>
              }
            </div>
          </section>
        </div>

        <aside class="lg:sticky lg:top-4">
          <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="Month totals">
            <div class="border-b border-slate-200 px-4 py-3"><p class="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Month totals</p></div>
            <dl class="divide-y divide-slate-100 px-4">
              <div class="flex items-center justify-between py-3"><dt class="text-xs font-semibold text-slate-500">Total income</dt><dd class="text-lg font-black text-slate-950">{{ pounds(totals.incomePence) | currency:'GBP':'symbol':'1.0-2' }}</dd></div>
              <div class="flex items-center justify-between py-3"><dt class="text-xs font-semibold text-slate-500">Total outgoing</dt><dd class="text-lg font-black text-slate-950">{{ pounds(totals.outgoingPence) | currency:'GBP':'symbol':'1.0-2' }}</dd></div>

              @for (b of state.balances; track b.key) {
                <div class="py-3">
                  <div class="flex items-center justify-between">
                    <dt class="text-xs font-semibold text-slate-500">{{ totalLabel(b) }}</dt>
                    <button type="button" class="rounded-md px-2 py-1 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="beginEdit(b)" title="Type the amount this total starts the month at. It stays as you typed it.">Edit start</button>
                  </div>
                  <dd class="mt-1 text-right text-lg font-black" [class]="totalColour(b)">
                    @if (editing !== b.key) {
                      {{ pounds(finalOf(b)) | currency:'GBP':'symbol':'1.0-2' }}
                    } @else {
                      <span class="mr-1 text-sm">£</span>
                      <input class="w-24 border-b border-slate-300 bg-transparent text-right text-lg font-black outline-none" type="number" step="0.01" [(ngModel)]="draft" (keyup.enter)="saveEdit(b)" (keyup.escape)="cancelEdit()" [attr.aria-label]="'New starting ' + totalLabel(b)" />
                      <button type="button" class="ml-2 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-bold text-white" (click)="saveEdit(b)">Save</button>
                      <button type="button" class="ml-1 h-6 w-6 rounded-md text-sm text-slate-400 hover:bg-slate-100" (click)="cancelEdit()" aria-label="Cancel edit">×</button>
                    }
                  </dd>
                  <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-400" data-testid="starts-at">
                    Starts at {{ pounds(startOf(b)) | currency:'GBP':'symbol':'1.0-2' }}
                    @if (b.baseManual) {
                      · set by you
                      <button type="button" class="font-bold text-indigo-600 hover:underline" (click)="useCarriedForward(b)" title="Go back to starting from last month's total">use last month's total</button>
                    }
                  </p>
                </div>
              }
            </dl>

            <div class="px-4 py-4 text-white" [class]="totals.remainingPence < 0 ? 'bg-rose-700' : 'bg-emerald-600'" aria-label="Pocket money remaining">
              <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-white/70">Pocket money remaining</p>
              <p class="mt-1 text-3xl font-black tracking-tight">{{ pounds(totals.remainingPence) | currency:'GBP':'symbol':'1.0-2' }}</p>
              <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-black/20"><div class="h-full rounded-full bg-white" [style.width.%]="remainingPercentage"></div></div>
            </div>
          </section>
        </aside>
      </div>

    </main>
  `,
})
export class MonthWorkspaceComponent implements DoCheck {
  private readonly api = inject(ActionService);

  protected readonly kinds = ACCOUNT_KINDS;

  private currentKey = todayKey();
  private readonly snapshots = new Map<string, MonthState>();
  private readonly savedMonths = new Set<string>();

  protected state: MonthState = createEmptyMonth(this.currentKey);
  protected dirty = false;
  protected saveState: SaveState = 'idle';
  protected saveMessage = '';
  protected blockedMessage = '';
  protected editing: Balance['key'] | null = null;
  protected draft = 0;

  constructor() {
    // Load saved months whenever the signed-in user changes (also on first render).
    effect(() => {
      const email = this.api.email();
      untracked(() => void this.syncFromServer(email !== null));
    });
  }

  // ---- derived -------------------------------------------------------------------------------
  /**
   * Totals for the month on screen. The form edits `state` in place, so they are recomputed once
   * per change-detection pass (before the template reads them) instead of on every template read.
   */
  protected totals: MonthTotals = calculateMonth(this.state);

  ngDoCheck(): void {
    this.totals = calculateMonth(this.state);
  }

  protected get label(): string {
    return monthLabel(this.currentKey);
  }

  protected get remainingPercentage(): number {
    const { incomePence, remainingPence } = this.totals;
    return incomePence > 0 ? Math.max(0, Math.min(100, (remainingPence / incomePence) * 100)) : 0;
  }

  protected get status(): string {
    if (this.dirty) return 'This month has unsaved changes';
    return this.savedMonths.has(this.currentKey) ? 'This month is saved' : '';
  }

  protected get canGoBack(): boolean {
    return this.snapshots.has(shiftMonth(this.currentKey, -1));
  }

  protected get canGoForward(): boolean {
    return this.snapshots.has(shiftMonth(this.currentKey, 1));
  }

  protected get canCopyFromPrevious(): boolean {
    return this.snapshots.has(shiftMonth(this.currentKey, -1));
  }

  protected pounds(pence: number): number {
    return pence / 100;
  }

  protected inOf(id: string): number {
    const t = this.accountTotals(id);
    return t.incomePence + t.transferInPence;
  }

  /** Out is only what was entered as expenses in this account; transfers to a funded account are not counted. */
  protected outOf(id: string): number {
    return this.accountTotals(id).outgoingPence;
  }

  /** Shown on accounts running on their own income, once there are other accounts to move money to. */
  protected showsRemainingToMove(account: Account): boolean {
    return this.state.accounts.length > 1 && !account.fundedBy;
  }

  protected availableOf(id: string): number {
    return this.accountTotals(id).availablePence;
  }

  protected accountName(id: string): string {
    return this.state.accounts.find((a) => a.id === id)?.name ?? '';
  }

  protected fundsOthers(id: string): boolean {
    return this.state.accounts.some((a) => a.fundedBy === id);
  }

  /** Only accounts that are not themselves funded can fund another (no chains). */
  protected fundingOptions(account: Account): Account[] {
    return this.state.accounts.filter((a) => a.id !== account.id && !a.fundedBy);
  }

  protected setFunding(account: Account, sourceId: string | null): void {
    account.fundedBy = sourceId;
    this.markChanged();
  }

  protected finalOf(b: Balance): number {
    return this.totals.balancesFinalPence[b.key] ?? 0;
  }

  protected accountTotals(id: string) {
    return accountTotals(this.totals, id);
  }

  protected get incomeEntries(): Entry[] {
    return this.state.entries.filter((e) => e.kind === 'income');
  }

  protected addIncome(): void {
    this.addEntry(this.state.accounts[0].id, 'income');
  }

  protected entriesFor(accountId: string, kind: EntryKind): Entry[] {
    return this.state.entries.filter((e) => e.accountId === accountId && e.kind === kind);
  }

  private static readonly TOTALS: Record<Balance['key'], { long: string; short: string; colour: string }> = {
    savings: { long: 'Savings total', short: 'Savings', colour: 'text-emerald-700' },
    tax_saved: { long: 'Tax saved total', short: 'Tax saved', colour: 'text-amber-700' },
    credit_card: { long: 'Credit card remaining', short: 'Credit card', colour: 'text-indigo-700' },
    mortgage: { long: 'Mortgage remaining', short: 'Mortgage', colour: 'text-sky-700' },
  };

  protected totalLabel(b: Balance): string {
    return MonthWorkspaceComponent.TOTALS[b.key].long;
  }

  /** The name used in the small "counts toward" dropdowns, where there is no room for the long one. */
  protected shortLabel(b: Balance): string {
    return MonthWorkspaceComponent.TOTALS[b.key].short;
  }

  protected totalColour(b: Balance): string {
    return MonthWorkspaceComponent.TOTALS[b.key].colour;
  }

  /**
   * What an income box may do to a total: nothing beyond the income it already is, or add to / take
   * off each of them. Every income box counts toward Total income either way, which is why that is
   * the first option and the default. An expense only picks the total, because which way it goes
   * never varies (a card payment pays it down).
   */
  protected get incomeTotalOptions(): { value: string; label: string }[] {
    return [
      { value: '', label: 'Total income' },
      ...this.state.balances.flatMap((b) => [
        { value: `${b.key}:add`, label: `Add to ${this.shortLabel(b)}` },
        { value: `${b.key}:subtract`, label: `Take off ${this.shortLabel(b)}` },
      ]),
    ];
  }

  protected incomeTotalValue(entry: Entry): string {
    if (!entry.countsToward) return '';
    return `${entry.countsToward}:${balanceDirection(entry, entry.countsToward) === -1 ? 'subtract' : 'add'}`;
  }

  protected setIncomeTotal(entry: Entry, value: string): void {
    const [key, direction] = value.split(':');
    entry.countsToward = (key || null) as Balance['key'] | null;
    entry.countsTowardDirection = entry.countsToward ? (direction as BalanceDirection) : null;
    this.markChanged();
  }

  // ---- editing -------------------------------------------------------------------------------
  protected markChanged(): void {
    this.dirty = true;
    this.saveState = 'idle';
    this.saveMessage = '';
    this.blockedMessage = '';
  }

  protected addAccount(): void {
    let n = this.state.accounts.length + 1;
    while (this.state.accounts.some((a) => a.name.toLowerCase() === `account ${n}`)) n++;
    this.state.accounts.push({ id: newId(), name: `Account ${n}`, kind: 'current', fundedBy: null });
    this.markChanged();
  }

  protected removeAccount(id: string): void {
    if (this.state.accounts.length < 2) return;
    const remaining = this.state.accounts.filter((a) => a.id !== id);
    const fallback = remaining[0].id;
    // Custom expenses die with their account; income and built-in lines move to the first account.
    this.state.entries = this.state.entries.filter(
      (e) => !(e.accountId === id && e.isCustom && e.kind === 'expense'),
    );
    for (const e of this.state.entries) if (e.accountId === id) e.accountId = fallback;
    for (const a of remaining) if (a.fundedBy === id) a.fundedBy = null;
    this.state.accounts = remaining;
    this.markChanged();
  }

  protected addEntry(accountId: string, kind: EntryKind): void {
    this.state.entries.push({
      kind,
      key: customKey(),
      label: kind === 'income' ? 'Extra income' : 'Custom expense',
      amount: 0,
      accountId,
      isCustom: true,
      countsToward: null,
      countsTowardDirection: null,
    });
    this.markChanged();
  }

  protected removeEntry(key: string, kind: EntryKind): void {
    this.state.entries = this.state.entries.filter((e) => !(e.key === key && e.kind === kind));
    this.markChanged();
  }

  protected startOf(b: Balance): number {
    return toSignedPence(b.base);
  }

  protected beginEdit(b: Balance): void {
    this.draft = b.base;
    this.editing = b.key;
  }

  /**
   * What you type is the starting amount for this month and the source of truth: it is kept as
   * typed. The expenses entered this month then move it (card payments reduce it, Tax and Savings
   * add to theirs).
   */
  protected saveEdit(b: Balance): void {
    b.base = toSignedPence(this.draft) / 100;
    b.baseManual = true;
    this.editing = null;
    this.markChanged();
  }

  /** Drop a typed start and follow last month's total again (when last month is known). */
  protected useCarriedForward(b: Balance): void {
    const previous = this.snapshots.get(shiftMonth(this.currentKey, -1));
    if (previous) b.base = (calculateMonth(previous).balancesFinalPence[b.key] ?? 0) / 100;
    b.baseManual = false;
    this.markChanged();
  }

  protected setCountsToward(entry: Entry, target: Balance['key'] | null): void {
    entry.countsToward = target;
    this.markChanged();
  }

  protected cancelEdit(): void {
    this.editing = null;
  }

  // ---- month navigation and saving -----------------------------------------------------------
  /**
   * Enter saves the month while there are unsaved changes. It stays out of the way of the places
   * where Enter already means something: the balance "Edit amount" box, the sign-in form, buttons
   * and dropdowns.
   */
  @HostListener('window:keydown.enter', ['$event'])
  protected onEnter(event: Event): void {
    const e = event as KeyboardEvent;
    const target = e.target as HTMLElement | null;
    if (!this.dirty || this.saveState === 'saving' || this.editing !== null || e.isComposing) return;
    if (target?.closest('form, button, select, textarea, a')) return;
    e.preventDefault();
    void this.saveMonth();
  }

  /** Back, refresh or closing the tab with unsaved edits asks for confirmation first. */
  @HostListener('window:beforeunload', ['$event'])
  protected warnBeforeLeaving(event: BeforeUnloadEvent): void {
    if (this.dirty) event.preventDefault();
  }

  @HostListener('window:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if ((event.target as HTMLElement | null)?.matches('input, select, textarea, [contenteditable="true"]')) return;
    if (event.key === 'ArrowLeft') this.previousMonth();
    if (event.key === 'ArrowRight') this.nextMonth();
  }

  protected previousMonth(): void {
    this.goTo(shiftMonth(this.currentKey, -1), this.canGoBack);
  }

  protected nextMonth(): void {
    this.goTo(shiftMonth(this.currentKey, 1), this.canGoForward);
  }

  private goTo(key: string, allowed: boolean): void {
    if (!allowed) return;
    if (this.dirty) {
      // Navigation never auto-saves and never silently drops edits.
      this.blockedMessage = 'Save or discard your changes before switching month.';
      return;
    }
    this.load(key);
  }

  /**
   * Fills this month in from the month before it: every line last month has, with the amount it has
   * there — the extra income and custom expense boxes included, not only the built-in lines. That
   * is how a month that repeats is filled in now that expenses start at zero. It arrives as unsaved
   * changes, so nothing is stored until Save month and Discard undoes it. The carried starting
   * balances are this month's own and are left alone.
   */
  protected copyFromPreviousMonth(): void {
    if (this.dirty) {
      this.blockedMessage = 'Save or discard your changes before copying last month in.';
      return;
    }
    const previous = this.snapshots.get(shiftMonth(this.currentKey, -1));
    if (!previous) return;
    fillFromMonth(this.state, previous);

    this.dirty = true;
    this.editing = null;
    this.saveState = 'idle';
    this.blockedMessage = '';
    this.saveMessage = `Copied the amounts from ${monthLabel(previous.month)}. Review them, then press Save month.`;
  }

  protected discardChanges(): void {
    this.load(this.currentKey);
  }

  private load(key: string): void {
    const snapshot = this.snapshots.get(key);
    this.currentKey = key;
    this.state = snapshot ? cloneMonth(snapshot) : this.freshMonth(key);
    this.dirty = false;
    this.editing = null;
    this.saveState = 'idle';
    this.saveMessage = '';
    this.blockedMessage = '';
  }

  /**
   * A month we hold nothing for. It still uses the layout of the latest month we do have, so the
   * lines sit in the accounts the user put them in; only the built-in default is left when there is
   * no month at all. Amounts are zero, and balances do not carry across the gap.
   */
  private freshMonth(key: string): MonthState {
    const fresh = createEmptyMonth(key);
    const latest = [...this.snapshots.values()].sort((x, y) => x.month.localeCompare(y.month)).pop();
    if (latest) applyLayout(fresh, latest);
    return fresh;
  }

  protected async saveMonth(): Promise<void> {
    const names = this.state.accounts.map((a) => a.name.trim().toLowerCase());
    if (names.some((n) => !n) || new Set(names).size !== names.length) {
      this.saveState = 'error';
      this.saveMessage = 'Give every account a different name before saving.';
      return;
    }

    const state = cloneMonth(this.state);
    state.revision += 1;
    this.saveState = 'saving';
    this.saveMessage = 'Saving…';

    let message = 'Saved locally. Sign in to keep it.';
    if (this.api.signedIn) {
      try {
        const result = await this.api.saveMonth(buildMonthPayload(state));
        if (result.status === 'failed') throw new Error(result.error ?? 'The server rejected this month');
        message =
          result.status === 'pending'
            ? 'Accepted. Still processing in the background.'
            : result.status === 'superseded'
              ? 'A newer save already exists for this month.'
              : 'Saved.';
      } catch (err) {
        this.saveState = 'error';
        this.saveMessage = err instanceof Error ? err.message : 'Could not save. Your changes are kept.';
        return;
      }
    }

    this.state = state;
    this.commitSaved(state);
    this.dirty = false;
    this.saveState = 'done';
    this.saveMessage = message;
  }

  /**
   * Next month starts from this month's totals, except where its start was typed by the user: a
   * typed start is the source of truth and is kept.
   */
  private carryBalances(
    target: MonthState,
    totals: MonthTotals,
    existing: MonthState | undefined,
  ): void {
    for (const b of target.balances) {
      const typed = existing?.balances.find((x) => x.key === b.key && x.baseManual);
      if (typed) {
        b.base = typed.base;
        b.baseManual = true;
      } else {
        b.base = (totals.balancesFinalPence[b.key] ?? 0) / 100;
        b.baseManual = false;
      }
    }
  }

  /** Freeze this month and prepare next month with the carried-forward balances (never overwrite a saved one). */
  private commitSaved(saved: MonthState): void {
    // Editing a month that was already saved changes what later months start from.
    const previous = this.snapshots.get(saved.month);
    if (previous && this.savedMonths.has(saved.month)) {
      const later = [...this.snapshots.values()].filter((m) => m.month > saved.month);
      shiftLaterMonths(later, previous, saved);
    }
    this.snapshots.set(saved.month, cloneMonth(saved));
    this.savedMonths.add(saved.month);

    const nextKey = shiftMonth(saved.month, 1);
    if (!this.savedMonths.has(nextKey)) {
      const totals = calculateMonth(saved);
      const next = cloneMonth(saved);
      next.month = nextKey;
      next.revision = 0;
      // Balances carry forward, and so does the income, but no expense amount does: each month's
      // spending is entered fresh. "Copy to next month" is the explicit way to carry figures over.
      this.carryBalances(next, totals, this.snapshots.get(nextKey));
      for (const e of next.entries) if (e.kind === 'expense') e.amount = 0;
      this.snapshots.set(nextKey, next);
    }

    // Where each line sits, and which lines there are, is user-level: every later month follows
    // this one, not only the next. Each month keeps its own amounts.
    applyLayoutToLaterMonths(
      [...this.snapshots.values()].filter((m) => m.month > saved.month),
      saved,
    );
  }

  private async syncFromServer(signedIn: boolean): Promise<void> {
    this.snapshots.clear();
    this.savedMonths.clear();
    if (!signedIn) {
      this.load(todayKey());
      return;
    }
    try {
      const months = await this.api.loadMonths();
      for (const m of months) this.snapshots.set(m.month, m);
      // Drafts (carried-forward months nobody saved yet) have revision 0.
      for (const m of months) if (m.revision > 0) this.savedMonths.add(m.month);
      // The app always opens on the calendar month we are in: its saved month or carried-forward
      // draft when the server has one, otherwise a fresh month. Other months are an arrow away.
      this.load(todayKey());
    } catch {
      this.load(todayKey());
      this.saveState = 'error';
      this.saveMessage = 'Could not load saved months from the server.';
    }
  }
}
