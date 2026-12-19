import { Component, DoCheck, HostListener, effect, inject, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ActionService } from '../core/services/action.service';
import { ConfirmDialogComponent } from './confirm-dialog.component';
import { InfoDialogComponent } from './info-dialog.component';
import { InfoHintComponent, InfoHintGroup } from './info-hint.component';
import { MobileNavComponent } from './mobile-nav.component';
import { MonthOption } from './month-picker-dropdown.component';
import { SaveStatusPopoverComponent } from './save-status-popover.component';
import {
  CurrencyTotals,
  MonthTotals,
  accountCurrencyFor,
  accountTotals,
  applyFxEdit,
  applyLayout,
  balanceDirection,
  calculateMonth,
  calculateMonthByCurrency,
  carriesToNextMonth,
  defaultExpenseLink,
  ensureAccountPot,
  formatMoney,
  fundingSources,
  fundingWouldLoop,
  isInterestBearing,
  clearAmounts,
  fillFromMonth,
  monthlyInterestPence,
  moveAccount,
  moveDeposit,
  moveExpense,
  rebaseFromPreviousMonths,
  shiftLaterMonths,
  syncCustomPotBalances,
  syncDepositBalances,
  syncExpensePotLinks,
  toPence,
  toSignedPence,
} from './month-calc';
import { buildMonthPayload } from './month-payload';
import { NgTemplateOutlet } from '@angular/common';
import {
  ACCOUNT_KINDS,
  Account,
  AccountKind,
  Balance,
  BalanceDirection,
  CURRENCIES,
  Currency,
  DEPOSIT_ACCOUNT_KINDS,
  Entry,
  EntryKind,
  MonthState,
  POT_ACCOUNT_KINDS,
  SPENDING_POT_KINDS,
  cloneMonth,
  createEmptyMonth,
  customKey,
  customPotKey,
  customPotOwner,
  depositBalanceKey,
  isCustomPotBalance,
  isDepositBalance,
  monthLabel,
  monthShortLabel,
  newId,
  shiftMonth,
  transferEntryKey,
} from './month.model';
import { OverviewColumn, OverviewDialogComponent, OverviewRow } from './overview-dialog.component';

type SaveState = 'idle' | 'saving' | 'done' | 'error';

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * One dragged item's state, shared by the three near-identical reorderings below it (accounts,
 * expenses, Deposit lines): which id is being dragged, which id it would land before, and — where
 * the draggable items are split into several lists, one per account — which list it would land
 * last in. `TId` is whatever identifies an item: an account id, or an entry's own key.
 */
class DragReorder<TId> {
  draggingId: TId | null = null;
  dropBeforeId: TId | null = null;
  dropListId: TId | null = null;

  /** The dragged item dims; the one it would land before gets a ring. */
  boxClass(id: TId): string {
    const dragging = this.draggingId === id ? ' opacity-40' : '';
    const landing = this.dropBeforeId === id ? ' ring-2 ring-indigo-400' : '';
    return dragging + landing;
  }

  start(event: DragEvent, id: TId, label: string, box: HTMLElement): void {
    this.draggingId = id;
    const data = event.dataTransfer;
    if (!data) return;
    data.effectAllowed = 'move';
    data.setData('text/plain', label);
    data.setDragImage(box, 16, box.offsetHeight / 2);
  }

  end(): void {
    this.draggingId = null;
    this.dropBeforeId = null;
    this.dropListId = null;
  }

  /** Over a specific item: the dragged one would take its place, pushing it along.
   * `stopPropagation` keeps a wrapping "land last in this list" zone from also claiming the drop. */
  overItem(event: DragEvent, id: TId): void {
    if (!this.draggingId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropBeforeId = id;
    this.dropListId = null;
  }

  /** Over the wider drop zone (a whole list, or the grid): the dragged item would land last there. */
  overZone(event: DragEvent, zoneId?: TId): void {
    if (!this.draggingId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropListId = zoneId ?? null;
    this.dropBeforeId = null;
  }

  /** Guards a drop handler: true, having already called `preventDefault` (and `stopPropagation`
   * when asked), only when something of this reorder is actually being dragged. */
  drop(event: DragEvent, stopPropagation: boolean): boolean {
    if (!this.draggingId) return false;
    event.preventDefault();
    if (stopPropagation) event.stopPropagation();
    return true;
  }
}

@Component({
  selector: 'app-month-workspace',
  standalone: true,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    ConfirmDialogComponent,
    InfoDialogComponent,
    InfoHintComponent,
    OverviewDialogComponent,
    SaveStatusPopoverComponent,
    MobileNavComponent,
  ],
  template: `
    <main class="mx-auto max-w-[1920px] px-4 py-4 sm:px-6 lg:px-8">
      <header class="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <p class="text-[10px] font-bold uppercase tracking-[0.2em] text-indigo-600">Monthly budget</p>
          <h1 class="text-2xl font-black tracking-tight text-slate-950">My finances</h1>
        </div>
      </header>

      <!-- The toolbar itself (copy previous month, clear all, reset, overview, info, month picker,
           plus — below md — the quick-nav jump buttons it mounts in its own row 1) lives in
           app-mobile-nav — see that component's doc comment for the md+ fixed row vs. the sticky
           two-row mobile layout. -->
      <app-mobile-nav
        [label]="label"
        [currentKeyView]="currentKeyView"
        [savedMonthOptions]="savedMonthOptions"
        [canGoBack]="canGoBack"
        [canGoForward]="canGoForward"
        [hasAmounts]="hasAmounts"
        (copyPreviousMonth)="copyFromPreviousMonth()"
        (clearAll)="clearAll()"
        (requestReset)="requestReset()"
        (openOverview)="openOverview()"
        (openInfo)="infoOpen = true"
        (previousMonth)="previousMonth()"
        (nextMonth)="nextMonth()"
        (pickMonth)="pickMonth($event)"
      />

      <app-save-status-popover
        [dirty]="dirty"
        [status]="status"
        [blockedMessage]="blockedMessage"
        [saveMessage]="saveMessage"
        [saveState]="saveState"
        [localSaveNotice]="localSaveNotice"
        (discard)="discardChanges()"
        (save)="saveMonth()"
      />

      <div class="space-y-4">
          <!-- Income: its own section, not part of any account. The whole section hovers to show
               a desktop summary panel (see InfoHintComponent's desktopOpen/showDesktop/hideDesktop)
               so the "i" icon isn't the only way to get the summary when hover is available. -->
          <section class="rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm" aria-labelledby="income-heading" (mouseenter)="incomeHint.showDesktop($event)" (mouseleave)="incomeHint.hideDesktop()">
            <div class="mb-1.5 flex items-center justify-between">
              <h2 id="income-heading" class="text-sm font-black text-slate-900">Income</h2>
              <div class="flex items-center gap-1.5">
                <button type="button" class="flex h-7 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addIncome()" title="Adds an income box you can name yourself — a bonus, a refund, a second job. It counts toward Total income, and can be pointed at one of the totals on the right.">
                  <span class="text-base leading-none">+</span> Income
                </button>
                <app-info-hint #incomeHint [groups]="incomeBoxHints()" [inline]="true" />
              </div>
            </div>
            <div class="grid gap-1.5 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
              @for (entry of incomeEntries; track entry.key) {
                <div class="relative rounded-xl border px-2 py-1.5 focus-within:ring-2 focus-within:ring-indigo-100" [class]="entry.isCustom ? 'border-dashed border-indigo-300 bg-indigo-50/30' : 'border-emerald-200 bg-emerald-50/50'">
                  <div class="mb-1 flex items-center gap-2">
                    @if (entry.isCustom) {
                      <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-indigo-700 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Custom field name" />
                    } @else {
                      <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-emerald-800">{{ entry.label }}</span>
                    }
                    <button type="button" class="h-5 w-5 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label">×</button>
                  </div>
                  <div class="flex h-7 items-center gap-2">
                    <span class="shrink-0 text-sm font-bold text-slate-400">£</span>
                    <input class="w-20 min-w-0 border-0 bg-transparent text-right text-base font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                  </div>
                  @if (state.accounts.length > 1) {
                    <label class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Paid into
                      <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600" [(ngModel)]="entry.accountId" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' paid into account'">
                        @for (a of state.accounts; track a.id) { <option [ngValue]="a.id">{{ a.name }}</option> }
                      </select>
                    </label>
                  } @else if (state.accounts.length === 1) {
                    <p class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Paid into
                      <span class="text-[11px] font-semibold normal-case tracking-normal text-slate-600">{{ state.accounts[0].name }}</span>
                    </p>
                  }
                  <label class="mt-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Counts toward
                    <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600" [ngModel]="incomeTotalValue(entry)" (ngModelChange)="setIncomeTotal(entry, $event)" [attr.aria-label]="entry.label + ' counts toward'" title="This income always counts toward Total income. Pick a total here to also have it add to, or take off, one of the totals on the right — a refund can pay the credit card down.">
                      @for (o of incomeTotalOptions; track o.value) { <option [value]="o.value">{{ o.label }}</option> }
                    </select>
                  </label>
                </div>
              }
            </div>
          </section>

          <!-- Accounts: what goes in and what comes out of each -->
          <section aria-labelledby="accounts-heading">
            <h2 id="accounts-heading" class="mb-2 text-sm font-black text-slate-900">Accounts</h2>

            <!-- An explicit single-column base matters, not just cosmetically: Tailwind's
                 grid-cols-N utilities use a minmax(0, 1fr) track, but the bare "grid" utility with
                 no column count leaves the single implicit column sized to its content's
                 min-content width (no minmax(0, …) safety) — wide enough to overflow the
                 viewport on a narrow phone, since an account card's rows do not shrink that far. -->
            <!-- The pots aside is a flex sibling of the accounts grid, not a fourth grid column:
                 inside one grid, "sticky" only has room to move within its own grid row, which at
                 sm:grid-cols-2 pairs it with just the Credit column — a row no taller than the
                 shorter of the two, so it has nowhere to stick while Spending/Savings scroll past
                 in the row above. As a sibling of the whole accounts grid, its containing block is
                 the full-height flex row, so it stays pinned for as long as that is taller than it. -->
            <div class="flex flex-col items-start gap-4 sm:flex-row">
            <div class="grid min-w-0 flex-1 grid-cols-1 items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <div class="flex flex-col rounded-2xl bg-sky-50/70 p-2.5" aria-labelledby="spending-heading" (mouseenter)="spendingHint.showDesktop($event)" (mouseleave)="spendingHint.hideDesktop()">
                <div class="mb-2 flex flex-wrap items-center justify-between gap-y-1">
                  <h3 id="spending-heading" class="text-sm font-black uppercase tracking-wide text-sky-700">Spending accounts</h3>
                  <div class="flex items-center gap-1.5">
                    <button type="button" class="flex h-7 items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 text-[11px] font-bold text-sky-700 shadow-sm hover:bg-sky-100" (click)="addAccount('current')" title="Adds another spending account — a current or cash account, with its own starting balance.">
                      <span class="text-sm leading-none">+</span> Account
                    </button>
                    <app-info-hint #spendingHint [groups]="spendingBoxHints()" [inline]="true" />
                  </div>
                </div>
                <div class="flex flex-1 flex-col gap-2" (dragover)="overAccountsGrid($event)" (drop)="dropOnAccountsGrid($event)">
                  @for (account of spendingAccounts; track account.id) {
                    <ng-container *ngTemplateOutlet="accountCard; context: { $implicit: account }" />
                  } @empty {
                    <p class="text-[11px] text-sky-700/60">No spending accounts yet</p>
                  }
                </div>
              </div>

              <div class="flex flex-col rounded-2xl bg-emerald-50/70 p-2.5" aria-labelledby="savings-heading" (mouseenter)="savingsHint.showDesktop($event)" (mouseleave)="savingsHint.hideDesktop()">
                <div class="mb-2 flex flex-wrap items-center justify-between gap-y-1">
                  <h3 id="savings-heading" class="text-sm font-black uppercase tracking-wide text-emerald-700">Savings and Investments</h3>
                  <div class="flex items-center gap-1.5">
                    <button type="button" class="flex h-7 items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2 text-[11px] font-bold text-emerald-700 shadow-sm hover:bg-emerald-100" (click)="addAccount('savings')" title="Adds another savings account — a savings or investments account, with its own pot in Monthly total pots.">
                      <span class="text-sm leading-none">+</span> Account
                    </button>
                    <app-info-hint #savingsHint [groups]="savingsBoxHints()" [inline]="true" />
                  </div>
                </div>
                <div class="flex flex-1 flex-col gap-2" (dragover)="overAccountsGrid($event)" (drop)="dropOnAccountsGrid($event)">
                  @for (account of savingsAccounts; track account.id) {
                    <ng-container *ngTemplateOutlet="accountCard; context: { $implicit: account }" />
                  } @empty {
                    <p class="text-[11px] text-emerald-700/60">No savings accounts yet</p>
                  }
                </div>
              </div>

              <div class="flex flex-col rounded-2xl bg-rose-50/70 p-2.5" aria-labelledby="credit-heading" (mouseenter)="creditHint.showDesktop($event)" (mouseleave)="creditHint.hideDesktop()">
                <div class="mb-2 flex flex-wrap items-center justify-between gap-y-1">
                  <h3 id="credit-heading" class="text-sm font-black uppercase tracking-wide text-rose-700">Credit accounts</h3>
                  <div class="flex items-center gap-1.5">
                    <button type="button" class="flex h-7 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-[11px] font-bold text-rose-700 shadow-sm hover:bg-rose-100" (click)="addAccount('credit')" title="Adds another credit account — a credit card, loan or mortgage, with its own pot in Monthly total pots.">
                      <span class="text-sm leading-none">+</span> Account
                    </button>
                    <app-info-hint #creditHint [groups]="creditBoxHints()" [inline]="true" />
                  </div>
                </div>
                <div class="flex flex-1 flex-col gap-2" (dragover)="overAccountsGrid($event)" (drop)="dropOnAccountsGrid($event)">
                  @for (account of creditAccounts; track account.id) {
                    <ng-container *ngTemplateOutlet="accountCard; context: { $implicit: account, compact: true }" />
                  } @empty {
                    <p class="text-[11px] text-rose-700/60">No credit accounts yet</p>
                  }
                </div>
              </div>

            </div>

              <aside class="w-full sm:sticky sm:top-4 sm:w-72 sm:shrink-0">
                <!-- Not overflow-hidden: nothing inside relies on edge-to-edge clipping for the
                     rounded corners, and the desktop hover panel from app-info-hint (below) is now
                     fixed/viewport-positioned rather than absolutely anchored here, so it can't
                     be clipped by this box's bounds regardless. The "relative" class stays on this
                     section only because the mobile "i" icon (non-inline, unlike the other hint
                     boxes) still anchors to it with absolute positioning. -->
                <section id="totals-heading" class="relative rounded-2xl border border-indigo-200 bg-indigo-50/60 shadow-md" aria-label="Monthly total pots" (mouseenter)="potsHint.showDesktop($event)" (mouseleave)="potsHint.hideDesktop()">
                  <app-info-hint #potsHint [groups]="potsBoxHints()" />
                  <div class="border-b border-indigo-200 px-3 py-2"><p class="text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-500">Monthly total pots</p></div>
                  <dl class="px-3 pb-2.5">
                    <!-- One blended line each, same as always, for the ordinary month where every
                         account shares a currency; a genuinely multi-currency month (more than one
                         currency with activity — see calculateMonthByCurrency) gets one line per
                         currency instead, since nothing here converts between them to blend. -->
                    <div class="divide-y divide-slate-100">
                      @if (currencyTotals.length <= 1) {
                        <div class="flex items-center justify-between py-2" title="Every income box, across every account."><dt class="text-xs font-semibold text-slate-500">Total income</dt><dd class="text-base font-black text-slate-950">{{ money(totals.incomePence) }}</dd></div>
                        <div class="flex items-center justify-between py-2" title="Every expense line, across every account, plus any income earmarked for a total — that counts once in and once back out. Money moved between your own accounts with Deposit is never in this figure; see In, Out and Remaining on the accounts instead."><dt class="text-xs font-semibold text-slate-500">Total outgoing</dt><dd class="text-base font-black text-slate-950">{{ money(totals.outgoingPence) }}</dd></div>
                      } @else {
                        @for (ct of currencyTotals; track ct.currency) {
                          <div class="flex items-center justify-between py-2" title="Every income box on a {{ ct.currency }} account."><dt class="text-xs font-semibold text-slate-500">Total income ({{ ct.currency }})</dt><dd class="text-base font-black text-slate-950">{{ money(ct.incomePence, ct.currency) }}</dd></div>
                          <div class="flex items-center justify-between py-2" title="Every expense line on a {{ ct.currency }} account, plus any income earmarked for a total. Money moved between your own accounts with Deposit is never in this figure; see In, Out and Remaining on the accounts instead."><dt class="text-xs font-semibold text-slate-500">Total outgoing ({{ ct.currency }})</dt><dd class="text-base font-black text-slate-950">{{ money(ct.outgoingPence, ct.currency) }}</dd></div>
                        }
                      }
                    </div>

                    <div class="mt-2 space-y-1.5">
                    @for (b of orderedBalances; track b.key) {
                      <div class="relative rounded-xl p-2.5" [class]="potCategoryClass(b)">
                        <div class="flex items-center justify-between gap-1">
                          <dt class="text-xs font-semibold text-slate-500" [attr.title]="totalHint(b)">{{ totalLabel(b) }}</dt>
                          <div class="flex items-center gap-1">
                            @if (!isDepositTotal(b)) {
                              <button type="button" class="rounded-md px-2 py-1 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="beginEdit(b)" title="Type the amount this total starts the month at. It stays as you typed it.">Edit starting balance</button>
                            }
                            <button type="button" class="h-5 w-5 shrink-0 rounded-md text-sm leading-none text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeTotal(b)" [attr.aria-label]="'Remove ' + b.label + ' total'" [attr.title]="removeTotalHint(b)">×</button>
                          </div>
                        </div>
                        <dd class="mt-1 text-right text-base font-black" [class]="totalColour(b)">
                          @if (isDepositTotal(b) || !isEditing(b)) {
                            {{ money(finalOf(b), potCurrency(b)) }}
                          } @else {
                            <span class="mr-1 text-sm">£</span>
                            <input class="w-24 border-b border-slate-300 bg-transparent text-right text-base font-black outline-none" type="number" step="0.01" [(ngModel)]="draft" (keyup.enter)="saveEdit(b)" (keyup.escape)="cancelEdit()" [attr.aria-label]="'New starting ' + totalLabel(b)" />
                            <button type="button" class="ml-2 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-bold text-white" (click)="saveEdit(b)" title="Uses this as the amount the total starts the month at. Pressing Enter in the box does the same.">Save</button>
                            <button type="button" class="ml-1 h-6 w-6 rounded-md text-sm text-slate-400 hover:bg-slate-100" (click)="cancelEdit()" aria-label="Cancel edit" title="Leaves the starting amount as it was (Esc)">×</button>
                          }
                        </dd>
                        <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-400" data-testid="starts-at">
                          Previous month {{ money(startOf(b), potCurrency(b)) }}
                          @if (!isDepositTotal(b) && b.baseManual) {
                            · set by you
                            <button type="button" class="font-bold text-indigo-600 hover:underline" (click)="useCarriedForward(b)" title="Go back to starting from last month's total">use last month's total</button>
                          }
                        </p>

                        <!-- What this month's Deposit, or an accumulating expense, added to the total -->
                        @if (addedDisplayOf(b) !== 0) {
                          <p class="mt-0.5 text-right text-[10px] font-semibold text-emerald-700" data-testid="deposit-added">{{ money(addedDisplayOf(b), potCurrency(b)) }} in this month</p>
                        }

                        <!-- What a payment actually took off, once the month's interest is covered -->
                        @if (interestOf(b) > 0) {
                          <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-500" data-testid="interest-split">
                            <span class="text-amber-700">interest {{ money(interestOf(b), potCurrency(b)) }}</span>
                            ·
                            <span [class]="capitalOf(b) > 0 ? 'text-emerald-700' : 'text-rose-600'">{{ money(capitalOf(b), potCurrency(b)) }} off</span>
                            of {{ money(paidOf(b), potCurrency(b)) }} paid
                          </p>
                        }

                        @if (chargesInterest(b)) {
                          <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-400" [attr.title]="rateHint(b)">
                            @if (b.annualRate > 0) { {{ b.annualRate }}% a year } @else { no interest rate set }
                          </p>
                        }
                      </div>
                    }
                    </div>
                  </dl>
                </section>
              </aside>
            </div>
          </section>

        <ng-template #accountCard let-account let-compact="compact">
          <article #accountBox class="relative flex flex-col rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm" [class]="accountBoxClass(account) + (isCollapsed(account) ? '' : ' flex-1') + (compact && !isCollapsed(account) ? ' min-h-[152px]' : '')" [attr.aria-label]="account.name + ' account'" (dragover)="overAccountBox($event, account)" (drop)="dropOnAccountBox($event, account)">
                  <div class="mb-1.5 flex items-center gap-1.5">
                    @if (state.accounts.length > 1) {
                      <button type="button" draggable="true" class="h-6 w-4 shrink-0 cursor-grab text-sm leading-none text-slate-300 hover:text-slate-600 focus:text-slate-600 focus:outline-none" (dragstart)="startAccountDrag($event, account, accountBox)" (dragend)="endAccountDrag()" (keydown)="onAccountHandleKey($event, account)" [attr.aria-label]="'Move ' + account.name" [attr.title]="accountDragHint(account)">⠿</button>
                    }
                    <button type="button" class="flex h-8 w-8 shrink-0 items-center justify-center text-slate-500 hover:text-indigo-700" (click)="toggleCollapsed(account)" [attr.aria-expanded]="!isCollapsed(account)" [attr.aria-label]="(isCollapsed(account) ? 'Expand ' : 'Collapse ') + account.name" [attr.title]="(isCollapsed(account) ? 'Show' : 'Hide') + ' ' + account.name + '’s funding, money in and money out — In, Out and Remaining stay visible either way.'">
                      <span class="inline-block text-3xl font-black transition-transform" [class.-rotate-90]="isCollapsed(account)">▾</span>
                    </button>
                    <input class="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 text-sm font-black text-slate-900 outline-none hover:border-slate-200 focus:border-indigo-400" [(ngModel)]="account.name" (ngModelChange)="markChanged()" [attr.aria-label]="'Account name'" />
                    <select class="h-6 min-w-0 rounded-lg border border-slate-200 bg-white px-1 text-[11px] font-semibold text-slate-600" [(ngModel)]="account.kind" (ngModelChange)="onAccountKindChange(account)" aria-label="Account type" title="Which kind of account this is, within its own panel — to move an account to Spending, Savings/Investments or Credit, remove it and add a new one from that panel instead.">
                      @for (k of kindOptionsFor(account); track k.value) { <option [ngValue]="k.value">{{ k.label }}</option> }
                    </select>
                    <select class="h-6 min-w-0 rounded-lg border border-slate-200 bg-white px-1 text-[11px] font-semibold text-slate-600" [(ngModel)]="account.currency" (ngModelChange)="markChanged()" aria-label="Account currency" title="Which currency this account's own money is in. Every amount on it stays in this currency — nothing here converts between accounts of different currencies.">
                      @for (c of currencies; track c.value) { <option [ngValue]="c.value">{{ c.label }}</option> }
                    </select>
                    @if (state.accounts.length > 1) {
                      <button type="button" class="h-6 w-6 shrink-0 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeAccount(account.id)" [attr.aria-label]="'Remove ' + account.name" [attr.title]="removeAccountHint(account)">×</button>
                    }
                  </div>

                  @if (!isCollapsed(account)) {
                  @if (takesPot(account)) {
                    <div class="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <label class="flex min-w-0 items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Starting balance
                          <span class="shrink-0 text-xs font-bold text-slate-400">£</span>
                          <input class="w-20 min-w-0 rounded-md border border-slate-200 bg-white px-1 py-0 text-right text-[11px] font-semibold normal-case tracking-normal text-slate-700 outline-none" type="number" step="0.01" [ngModel]="potStartOf(account)" (ngModelChange)="setPotStart(account, $event)" [attr.aria-label]="account.name + ' starting balance'" title="What this account already holds, before anything this month moves. Builds up its pot in Monthly total pots from here — always what you last typed, never silently moved by editing an earlier month." />
                        </label>
                        @if (account.kind === 'mortgage') {
                          <label class="flex min-w-0 items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Rate
                            <input class="w-14 min-w-0 rounded-md border border-slate-200 bg-white px-1 py-0 text-right text-[11px] font-semibold normal-case tracking-normal text-slate-700 outline-none" type="number" min="0" max="100" step="0.01" [ngModel]="potRateOf(account)" (ngModelChange)="setPotRate(account, $event)" [attr.aria-label]="account.name + ' interest rate, percent a year'" title="The interest this mortgage charges a year. Each month's interest is the opening balance times a twelfth of it, and only what a Deposit leaves over comes off the debt." />%
                          </label>
                        }
                      </div>
                      <button type="button" class="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold" [class]="hasPot(account) ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'" [disabled]="hasPot(account)" (click)="createPot(account)" [attr.aria-label]="(hasPot(account) ? account.name + ' already has a pot' : 'Create a pot for ' + account.name) + ' in Monthly total pots'" [attr.title]="hasPot(account) ? account.name + ' already has its own pot in Monthly total pots, fed by every Deposit line into it.' : 'Gives ' + account.name + ' its own pot in Monthly total pots, and links every Deposit line into it to feed it.'">{{ hasPot(account) ? 'In a pot' : 'Create a pot' }}</button>
                    </div>
                  }

                  <div class="mb-1.5">
                    <div class="mb-1 flex items-center justify-between">
                      <p class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Money in</p>
                      <button type="button" class="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="addDepositLine(account)" [attr.title]="'Adds a Deposit line to ' + account.name + ', naming which account its money comes from.'">+ Deposit</button>
                    </div>
                    <div class="space-y-1" [class]="depositDropList === account.id ? 'outline-dashed outline-2 outline-offset-2 outline-indigo-300 rounded-xl' : ''" (dragover)="overDepositList($event, account.id)" (drop)="dropOnDepositList($event, account.id)">
                      @for (transfer of depositLinesFor(account); track transfer.key) {
                        <div class="relative flex h-8 items-stretch gap-1">
                          <div #depositBox class="flex min-w-0 flex-1 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 focus-within:ring-2 focus-within:ring-indigo-100" [class]="depositClass(transfer)" [attr.title]="moveToHereHint(account, transfer)" (dragover)="overDepositEntry($event, transfer)" (drop)="dropOnDepositEntry($event, account.id, transfer)">
                            @if (depositLinesFor(account).length > 1) {
                              <button type="button" draggable="true" class="h-6 w-4 shrink-0 cursor-grab text-sm leading-none text-indigo-300 hover:text-indigo-600 focus:text-indigo-600 focus:outline-none" (dragstart)="startDepositDrag($event, transfer, depositBox)" (dragend)="endDepositDrag()" (keydown)="onDepositHandleKey($event, transfer, account)" [attr.aria-label]="'Move this Deposit line'" [attr.title]="depositDragHint()">⠿</button>
                            }
                            <span class="shrink-0 text-[11px] font-bold uppercase tracking-wider text-indigo-700">Deposit</span>
                            <select class="min-w-0 flex-1 rounded-md border-0 bg-indigo-100/60 px-1 py-0 text-[11px] font-semibold normal-case tracking-normal text-indigo-800 outline-none" [ngModel]="transfer.sourceAccountId" (ngModelChange)="setDepositSource(transfer, $event)" [attr.aria-label]="'From account for the Deposit into ' + account.name" title="Which account this Deposit's money comes from. The only choice missing is one that would make a loop. This amount already comes off that account automatically — don't also add it as an expense there.">
                              <option [ngValue]="null">From account…</option>
                              @for (o of fundingOptions(account); track o.id) { <option [ngValue]="o.id">{{ o.name }}</option> }
                            </select>
                            @if (showFx(account, transfer)) {
                              <span class="shrink-0 text-sm font-bold text-indigo-400">{{ currencySymbol(fxSourceCurrency(transfer)) }}</span>
                              <input class="w-14 min-w-0 border-0 bg-transparent text-right text-sm font-black text-indigo-900 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [ngModel]="transfer.amount" (ngModelChange)="setTransferAmount(transfer, $event)" [attr.aria-label]="'Deposit into ' + account.name + ', in ' + fxSourceCurrency(transfer)" title="How much leaves the funding account, in its own currency." data-testid="transfer-in" />
                              <span class="shrink-0 text-[10px] font-semibold text-indigo-300" title="How much of the destination currency one unit of the source currency converts to — a convenience pre-fill/display only; both amounts you type here are what actually count, never this rate.">&#64;</span>
                              <input class="w-14 min-w-0 border-0 bg-transparent text-right text-[11px] font-bold text-indigo-700 outline-none" type="number" min="0" step="0.0001" inputmode="decimal" [ngModel]="fxRateOf(transfer)" (ngModelChange)="setFxRate(transfer, $event)" [attr.aria-label]="'Exchange rate for the Deposit into ' + account.name" title="How much of the destination currency one unit of the source currency converts to — a convenience pre-fill/display only; both amounts you type here are what actually count, never this rate." />
                              <span class="shrink-0 text-sm font-bold text-indigo-400">{{ currencySymbol(account.currency) }}</span>
                              <input class="w-14 min-w-0 border-0 bg-transparent text-right text-sm font-black text-indigo-900 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [ngModel]="transfer.destAmount" (ngModelChange)="setDestAmount(transfer, $event)" [attr.aria-label]="'Deposit into ' + account.name + ', in ' + account.currency" title="How much lands in this account, in its own currency." data-testid="transfer-dest" />
                            } @else {
                              <span class="shrink-0 text-sm font-bold text-indigo-400">£</span>
                              <input class="w-16 min-w-0 border-0 bg-transparent text-right text-sm font-black text-indigo-900 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="transfer.amount" (ngModelChange)="markChanged()" [attr.aria-label]="'Deposit into ' + account.name" data-testid="transfer-in" />
                            }
                            <button type="button" class="h-5 w-5 shrink-0 rounded-md text-indigo-400 hover:bg-white hover:text-rose-600" (click)="removeDepositLine(transfer.key)" aria-label="Remove this Deposit line">×</button>
                          </div>
                        </div>
                      }
                      <!-- No new line can be added any more (see takesDeposits), but one already
                           here stays fully visible and editable — including its × — so real,
                           already-typed money is never hidden or stranded. -->
                      @for (entry of entriesFor(account.id, 'deposit'); track entry.key) {
                        <div class="relative flex h-8 items-center gap-1 rounded-lg border border-dashed border-emerald-300 bg-emerald-50/50 px-1.5 focus-within:ring-2 focus-within:ring-emerald-100" [attr.title]="legacyDepositHint(account)">
                          <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-emerald-800 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Money in field name" />
                          <span class="shrink-0 text-sm font-bold text-slate-400">£</span>
                          <input class="w-20 min-w-0 border-0 bg-transparent text-right text-sm font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                          <button type="button" class="h-5 w-5 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label">×</button>
                        </div>
                      }
                    </div>
                  </div>

                  <div class="mb-1.5">
                    <div class="mb-1 flex items-center justify-between">
                      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Money out</p>
                      <button type="button" class="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="addEntry(account.id, 'expense')" [attr.title]="'Adds an expense line to ' + account.name + ' that you can name yourself. It can also be given its own pot in Monthly total pots with Create a pot.'">+ Expense</button>
                    </div>
                    <div class="space-y-1 rounded-xl" [class]="dropList === account.id ? 'outline-dashed outline-2 outline-offset-2 outline-indigo-300' : ''" (dragover)="overAccount($event, account.id)" (drop)="dropOnAccount($event, account.id)">
                      @for (entry of entriesFor(account.id, 'expense'); track entry.key) {
                        <div class="relative flex h-8 items-stretch gap-1">
                          <div #box class="flex min-w-0 flex-1 items-center gap-1 rounded-lg border px-1.5 focus-within:ring-2 focus-within:ring-indigo-100" [class]="expenseClass(entry)" (dragover)="overEntry($event, entry)" (drop)="dropOnEntry($event, account.id, entry)">
                            <button type="button" draggable="true" class="h-6 w-4 shrink-0 cursor-grab text-sm leading-none text-slate-300 hover:text-slate-600 focus:text-slate-600 focus:outline-none" (dragstart)="startDrag($event, entry, box)" (dragend)="endDrag()" (keydown)="onHandleKey($event, entry, account)" [attr.aria-label]="'Move ' + entry.label" [attr.title]="dragHint(entry)">⠿</button>
                            <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-indigo-700 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Custom field name" />
                            <span class="shrink-0 text-sm font-bold text-slate-400">£</span>
                            <input class="w-16 min-w-0 border-0 bg-transparent text-right text-sm font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                            <button type="button" class="h-5 w-5 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label">×</button>
                          </div>
                          @if (isSpendingAccount(account)) {
                          <button type="button" class="w-20 shrink-0 rounded-lg px-1 text-[9px] leading-tight font-bold" [class]="isAccumulating(entry) ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'" [disabled]="isAccumulating(entry)" (click)="accumulate(entry)" [attr.aria-label]="(isAccumulating(entry) ? entry.label + ' already has a pot' : 'Create a pot for ' + entry.label) + ' in Monthly total pots'" [attr.title]="isAccumulating(entry) ? entry.label + ' already has its own pot in Monthly total pots, carrying forward each month. Remove it there to stop.' : 'Gives ' + entry.label + ' its own pot in Monthly total pots, which this expense adds to every month, carrying forward like Savings does.'">{{ isAccumulating(entry) ? 'In a pot' : 'Create a pot' }}</button>
                          }
                        </div>
                      } @empty {
                        <p class="px-1 text-[11px] text-slate-400">Nothing yet</p>
                      }
                    </div>
                  </div>
                  }

                  @if (isSpendingAccount(account)) {
                  <!-- Stays a single row of 4 at every width — the user explicitly wants In/
                       Expenses/Total out/Remaining horizontal, not 2x2. The only pinch point is
                       the sm→lg band (roughly 640-1023px viewport): that's where the pots aside
                       sits beside the accounts grid (sm:flex-row) while the accounts grid is still
                       only sm:grid-cols-2 (xl:grid-cols-3 doesn't kick in until 1280), so each card
                       is at its narrowest relative to its content even though the page itself isn't
                       narrow — as little as ~146px wide at a 700px viewport, once the 288px aside
                       and a second column are both taken out of it. Below sm the panels stack to one
                       column (card is nearly full-width, plenty of room) and from lg up the card
                       widens again, so only this band needs smaller text/tracking/gaps.
                       Even shrunk, "Expenses"/"Remaining" can still be wider than that ~29-44px
                       column at the narrow end of the band, so min-w-0 plus truncation is a hard
                       backstop: a column that's genuinely too narrow clips to an ellipsis instead of
                       wrapping onto a second line (which staggers its value below the others) or
                       bleeding into its neighbour (the actual overlap this is meant to prevent). -->
                  <dl class="mt-auto grid grid-cols-4 gap-x-1 gap-y-1 sm:gap-x-0.5 lg:gap-x-2 border-t border-slate-100 pt-1.5 text-center">
                    <div class="min-w-0" [attr.title]="inOfHint(account)"><dt class="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] sm:text-[8px] lg:text-[10px] font-bold uppercase tracking-normal sm:tracking-tighter lg:tracking-normal text-slate-400">In</dt><dd class="overflow-hidden text-ellipsis whitespace-nowrap text-xs sm:text-[9px] lg:text-xs font-black text-emerald-700" data-testid="account-in">{{ money(inOf(account.id), account.currency) }}</dd></div>
                    <div class="min-w-0" title="This account's own expense lines this month, plus anything moved on via Deposit to a savings, investments, credit or mortgage account — not including a Deposit to another current or cash account, which is just money moved."><dt class="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] sm:text-[8px] lg:text-[10px] font-bold uppercase tracking-normal sm:tracking-tighter lg:tracking-normal text-slate-400">Expenses</dt><dd class="overflow-hidden text-ellipsis whitespace-nowrap text-xs sm:text-[9px] lg:text-xs font-black text-slate-900" data-testid="account-expenses">{{ money(expensesOf(account.id), account.currency) }}</dd></div>
                    <div class="min-w-0" [attr.title]="outOfHint(account)"><dt class="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] sm:text-[8px] lg:text-[10px] font-bold uppercase tracking-normal sm:tracking-tighter lg:tracking-normal text-slate-400">Total out</dt><dd class="overflow-hidden text-ellipsis whitespace-nowrap text-xs sm:text-[9px] lg:text-xs font-black text-slate-900" data-testid="account-out">{{ money(accountTotals(account.id).outgoingPence, account.currency) }}</dd></div>
                    <div class="min-w-0" [attr.title]="remainingOfHint(account)"><dt class="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] sm:text-[8px] lg:text-[10px] font-bold uppercase tracking-normal sm:tracking-tighter lg:tracking-normal text-slate-400">Remaining</dt><dd class="overflow-hidden text-ellipsis whitespace-nowrap text-xs sm:text-[9px] lg:text-xs font-black" [class]="remainingOf(account.id) < 0 ? 'text-rose-600' : 'text-slate-900'" data-testid="account-remaining">{{ money(remainingOf(account.id), account.currency) }}</dd></div>
                  </dl>
                  }

                  @if (!isSpendingAccount(account)) {
                  <div class="mt-auto flex items-center justify-between border-t border-slate-100 pt-1.5" [attr.title]="'How much this month’s Deposit lines moved into ' + account.name + ' — its starting balance isn’t counted here.'">
                    <dt class="text-[10px] font-bold uppercase text-slate-400">Total in this month</dt>
                    <dd class="text-xs font-black text-emerald-700" data-testid="account-deposit-total">{{ money(accountTotals(account.id).transferInPence, account.currency) }}</dd>
                  </div>
                  }
          </article>
        </ng-template>
      </div>

      <span class="fixed bottom-4 right-4 z-50 inline-flex items-center gap-1 md:hidden">
        <app-info-hint [groups]="[{ label: 'Back to top', items: ['Back to top'] }]" />
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white/70 px-3 py-2 text-xs font-bold text-slate-600 opacity-60 shadow-md backdrop-blur-sm hover:opacity-100"
          (click)="scrollToTop()"
          aria-label="Back to top"
          title="Back to top"
        >
          <span aria-hidden="true">↑</span> Back to top
        </button>
      </span>

      @if (overviewOpen) {
        <app-overview-dialog
          [columns]="overviewColumns"
          [rows]="overviewRows"
          [canGoBack]="canOverviewBack"
          [canGoForward]="canOverviewForward"
          (shift)="shiftOverview($event)"
          (close)="overviewOpen = false"
        />
      }

      @if (infoOpen) {
        <app-info-dialog (close)="infoOpen = false" />
      }

      @if (resetOpen) {
        <app-confirm-dialog
          heading="Reset month"
          [message]="'Wipes ' + label + ' back to a brand-new month — every account, income and expense box gone — and saves that straight away. This deletes what this month holds in the database and cannot be undone.'"
          confirmLabel="Reset month"
          (confirm)="confirmReset()"
          (cancel)="resetOpen = false"
        />
      }
    </main>
  `,
})
export class MonthWorkspaceComponent implements DoCheck {
  private readonly api = inject(ActionService);

  /** The currencies offered on an account's own currency dropdown — the fixed list, unfiltered. */
  protected readonly currencies = CURRENCIES;

  /**
   * The kinds offered on an account's own type dropdown — only the ones sharing its panel, so
   * switching kind here never silently moves an account out of the column it's in (Spending ⇄
   * Savings/Investments ⇄ Credit/Mortgage is a remove-and-re-add, from the panel it's moving to).
   */
  protected kindOptionsFor(account: Account): { value: AccountKind; label: string }[] {
    if (MonthWorkspaceComponent.SAVINGS_KINDS.has(account.kind)) {
      return ACCOUNT_KINDS.filter((k) => MonthWorkspaceComponent.SAVINGS_KINDS.has(k.value));
    }
    if (MonthWorkspaceComponent.CREDIT_KINDS.has(account.kind)) {
      return ACCOUNT_KINDS.filter((k) => MonthWorkspaceComponent.CREDIT_KINDS.has(k.value));
    }
    return ACCOUNT_KINDS.filter((k) => SPENDING_POT_KINDS.has(k.value));
  }

  private currentKey = todayKey();
  private readonly snapshots = new Map<string, MonthState>();
  private readonly savedMonths = new Set<string>();

  protected state: MonthState = createEmptyMonth(this.currentKey);
  protected dirty = false;
  protected saveState: SaveState = 'idle';
  protected saveMessage = '';
  protected blockedMessage = '';
  protected localSaveNotice = false;
  private localSaveNoticeTimer?: ReturnType<typeof setTimeout>;
  /** Bumped at the start of every `saveMonth()` call, so one started while an earlier one is
   *  still awaiting its server confirmation can tell, once it resolves, that it is no longer the
   *  latest — and skip touching `state`/`saveState` rather than clobbering a newer save in flight. */
  private saveSeq = 0;
  /** The total being typed into, and whether it is its starting amount or its interest rate. */
  protected editingKey: Balance['key'] | null = null;
  protected draft = 0;

  protected infoOpen = false;
  protected overviewOpen = false;
  protected resetOpen = false;
  protected overviewColumns: OverviewColumn[] = [];
  protected overviewRows: OverviewRow[] = [];
  /** First of the six months on show in the overview. */
  private overviewStart = '';

  /** Backs the three drag-and-drop reorderings below: expenses, Deposit lines, accounts. */
  private readonly expenseDrag = new DragReorder<string>();
  private readonly depositDrag = new DragReorder<string>();
  private readonly accountDrag = new DragReorder<string>();

  /** The two below are bound directly in the template, so they keep their own property names
   * rather than being folded into a method like `accountBoxClass`/`expenseClass`. */
  protected get dropList(): string | null {
    return this.expenseDrag.dropListId;
  }
  protected get depositDropList(): string | null {
    return this.depositDrag.dropListId;
  }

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
  /** The same income/outgoing/remaining, split by currency — see `calculateMonthByCurrency`. Has
   *  exactly one entry, matching `totals` itself, for the ordinary single-currency month. */
  protected currencyTotals: CurrencyTotals[] = calculateMonthByCurrency(this.state);

  ngDoCheck(): void {
    // An account's own total appears and goes with its money-in lines, and is named after
    // the account, so it is brought into step here: every path that can add a line, remove an
    // account or rename one passes through a change-detection pass before the page is read again.
    syncDepositBalances(this.state);
    syncCustomPotBalances(this.state);
    syncExpensePotLinks(this.state);
    this.syncFxRatePrefills();
    this.totals = calculateMonth(this.state);
    this.currencyTotals = calculateMonthByCurrency(this.state);
  }

  protected get label(): string {
    return monthLabel(this.currentKey);
  }

  /** Exposed read-only for the month picker, which only needs to know which option to highlight. */
  protected get currentKeyView(): string {
    return this.currentKey;
  }

  /** Every month there is something saved for, earliest first — what the month picker lists. */
  protected get savedMonthOptions(): MonthOption[] {
    return [...this.savedMonths].sort().map((key) => ({ key, label: monthLabel(key) }));
  }

  /** The month picker's own way into `goTo`: it only ever lists months that exist, so always allowed. */
  protected pickMonth(key: string): void {
    this.goTo(key, true);
  }

  protected get status(): string {
    if (this.dirty) return 'This month has unsaved changes';
    return this.savedMonths.has(this.currentKey) ? 'This month is saved' : '';
  }

  /** What we hold for the month before this one — what "back" and "copy from previous" need. */
  private get previousSnapshot(): MonthState | undefined {
    return this.snapshots.get(shiftMonth(this.currentKey, -1));
  }

  protected get canGoBack(): boolean {
    return this.previousSnapshot !== undefined;
  }

  protected get canGoForward(): boolean {
    return this.snapshots.has(shiftMonth(this.currentKey, 1));
  }

  /** There is something for "Clear all" to clear. */
  protected get hasAmounts(): boolean {
    return this.state.entries.some((e) => toPence(e.amount) > 0);
  }

  /** Every amount on the page goes through here, so they all read the same way. `currency`
   *  defaults to GBP, for a figure with no specific account behind it (e.g. a blended total). */
  protected money(pence: number, currency: Currency = 'GBP'): string {
    return formatMoney(pence, currency);
  }

  /** An account's own total's currency, for `money()` — see `accountCurrencyFor`. */
  protected potCurrency(b: Balance): Currency {
    return accountCurrencyFor(b.key, this.state.accounts);
  }

  /** What reached the account: what was paid into it, plus any top-up it was sent. */
  protected inOf(id: string): number {
    const t = this.accountTotals(id);
    return t.incomePence + t.transferInPence;
  }

  /**
   * What is left in the account once its own expenses are out: In minus Out, minus any income
   * paid into it that is already earmarked for a pot (a refund that counts toward paying a card
   * down was never free to spend here, even though it arrived as real money paid in).
   */
  protected remainingOf(id: string): number {
    return this.accountTotals(id).availablePence;
  }

  /**
   * This account's own expense lines this month, plus any Deposit it sends on to a savings,
   * investments, credit or mortgage account (`POT_ACCOUNT_KINDS`) — that money has left for good,
   * same as a real expense. A Deposit to another spending account (current or cash) is excluded:
   * that money is still sitting somewhere spendable, just moved. "Total out"
   * (`accountTotals(id).outgoingPence`) folds in both kinds of transfer regardless of destination,
   * so it is unaffected by this split. Display-only: there is nothing here `month-calc.ts` needs
   * to carry, since it is a sum already sitting in `state.entries`, not a chaining or saved-total
   * concern.
   */
  protected expensesOf(accountId: string): number {
    return this.state.entries
      .filter((e) => {
        if (e.kind === 'expense') return e.accountId === accountId;
        if (e.kind === 'transfer' && e.sourceAccountId === accountId) {
          const destination = this.state.accounts.find((a) => a.id === e.accountId);
          return !!destination && POT_ACCOUNT_KINDS.has(destination.kind);
        }
        return false;
      })
      .reduce((sum, e) => sum + toPence(e.amount), 0);
  }

  /** The accounts this one feeds a Deposit line into: who its Out is shared with. */
  private fundedAccounts(account: Account): Account[] {
    const fundedIds = new Set(
      this.state.entries
        .filter((e) => e.kind === 'transfer' && e.sourceAccountId === account.id)
        .map((e) => e.accountId),
    );
    return this.state.accounts.filter((a) => fundedIds.has(a.id));
  }

  /** "A", "A and B", or "A, B and C" — for naming more than one account in a sentence. */
  private static listNames(names: string[]): string {
    return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  /**
   * What In is made of: real income paid straight into the account, the Deposit figure, or
   * both at once — spelled out with the actual amounts, since the two easily get taken for the
   * same thing when an account is funded and also has income of its own.
   */
  protected inOfHint(account: Account): string {
    const t = this.accountTotals(account.id);
    if (!this.depositLinesFor(account).length) return `Every income box paid into ${account.name} this month.`;
    const moved = `the ${this.money(t.transferInPence, account.currency)} typed into Deposit`;
    return t.incomePence === 0
      ? `In is just ${moved}.`
      : `${this.money(t.incomePence, account.currency)} paid straight into ${account.name}, plus ${moved}.`;
  }

  /**
   * What Out is made of: the account's own expense lines, and — when it funds another account that
   * is not itself savings or investments — whatever was typed into that account's Deposit box,
   * which counts as this one's outgoing even though it never shows up as an expense line here. A
   * savings or investments account's Deposit is left out of this: it is a split of money this
   * account has already spent once, as a real expense line, not a further amount leaving it.
   */
  protected outOfHint(account: Account): string {
    const t = this.accountTotals(account.id);
    const sentLines = this.state.entries.filter((e) => e.kind === 'transfer' && e.sourceAccountId === account.id);
    const sentOut = sentLines.reduce((sum, e) => sum + toPence(e.amount), 0);
    if (sentOut === 0) return `Every expense line on ${account.name} this month.`;
    const names = MonthWorkspaceComponent.listNames(this.fundedAccounts(account).map((c) => c.name));
    return `${this.money(t.outgoingPence - sentOut, account.currency)} of ${account.name}'s own expenses, plus the ${this.money(sentOut, account.currency)} moved to ${names} via Deposit.`;
  }

  /**
   * In minus Out — and, when some of what reached the account was income already earmarked for
   * a pot (a refund that counts toward paying a card down), that too, since it was never free to
   * spend here even though it arrived as real money paid in.
   */
  protected remainingOfHint(account: Account): string {
    const t = this.accountTotals(account.id);
    const earmarked = t.incomePence + t.transferInPence - t.outgoingPence - t.availablePence;
    if (earmarked === 0) return 'In minus Out.';
    return `In minus Out, minus the ${this.money(earmarked, account.currency)} paid in here that already counts toward a total elsewhere.`;
  }

  /**
   * A savings or investments account's own total is fed by its Deposit line instead — no new
   * money-in line can be added to one any more, which is the only thing this still decides; an
   * older line it already held keeps working regardless.
   */
  protected takesDeposits(account: Account): boolean {
    return DEPOSIT_ACCOUNT_KINDS.has(account.kind);
  }

  /** Whether this account gets a pot of its own in Monthly total pots — see `ensureAccountPot`. */
  protected takesPot(account: Account): boolean {
    return POT_ACCOUNT_KINDS.has(account.kind) || SPENDING_POT_KINDS.has(account.kind);
  }

  /** Lines already here are shown whatever the account's type now is, so none can go missing. */
  protected hasDeposits(account: Account): boolean {
    return this.state.entries.some((e) => e.kind === 'deposit' && e.accountId === account.id);
  }

  /**
   * An older money-in line, from before this account could no longer add one. It still feeds the
   * account's total exactly as it always did — but if the account also has a Deposit line now,
   * both add to the very same total, so leaving both non-zero adds the two together.
   */
  protected legacyDepositHint(account: Account): string {
    const base = `An older money-in line; it still adds to ${account.name} total on the right.`;
    return this.depositLinesFor(account).length
      ? `${base} ${account.name} also has a Deposit line now — if both carry an amount this month, both are added in, so clear whichever one you do not mean to use.`
      : base;
  }

  /** Every "Deposit" line this account has — there may be several, each naming its own source. */
  protected depositLinesFor(account: Account): Entry[] {
    return this.state.entries.filter((e) => e.kind === 'transfer' && e.accountId === account.id);
  }

  protected accountName(id: string): string {
    return this.state.accounts.find((a) => a.id === id)?.name ?? '';
  }

  protected moveToHereHint(account: Account, transfer: Entry): string {
    if (!transfer.sourceAccountId) {
      return `How much moves into ${account.name} this month — typed here, not worked out for you. Pick which account it comes from on the left.`;
    }
    const funder = this.accountName(transfer.sourceAccountId);
    return `How much moves into ${account.name} from ${funder} this month — typed here, not worked out for you. It arrives here as In, and counts as an expense of ${funder} too, so the two stay in step with whatever figure you choose.`;
  }

  /**
   * Every other account may fund this one, chains included — the transfer each line needs is its
   * own outgoings plus whatever it passes on. Only a choice that would make a loop is left out,
   * because then no account's transfer could be worked out at all.
   */
  protected fundingOptions(account: Account): Account[] {
    return fundingSources(this.state.accounts, this.state.entries, account.id);
  }

  protected setDepositSource(transfer: Entry, sourceId: string | null): void {
    transfer.sourceAccountId = sourceId;
    this.markChanged();
  }

  /**
   * Whether a Deposit line's own account and its named source end up in different currencies — the
   * one case that types a destination-currency amount of its own alongside the usual one (see
   * `Entry.destAmount`'s own doc comment). A same-currency Deposit, today's only case before this,
   * renders exactly as it always has: no source picked yet reads as "not different" too, so a fresh
   * line stays plain until a source is actually chosen.
   */
  protected showFx(account: Account, transfer: Entry): boolean {
    const source = this.state.accounts.find((a) => a.id === transfer.sourceAccountId);
    return !!source && source.currency !== account.currency;
  }

  /** The currency a Deposit line's own typed `amount` is in — its named source's, not its own account's. */
  protected fxSourceCurrency(transfer: Entry): Currency {
    return this.state.accounts.find((a) => a.id === transfer.sourceAccountId)?.currency ?? 'GBP';
  }

  protected currencySymbol(currency: Currency): string {
    return CURRENCIES.find((c) => c.value === currency)?.symbol ?? '£';
  }

  /** The rate as a plain decimal for the input (e.g. `1.1667`) — `fxRateMicros` ÷ 1,000,000, or null while unset. */
  protected fxRateOf(transfer: Entry): number | null {
    return transfer.fxRateMicros != null ? transfer.fxRateMicros / 1_000_000 : null;
  }

  protected setFxRate(transfer: Entry, rate: number | null): void {
    transfer.fxRateMicros = rate != null && Number.isFinite(rate) && rate > 0 ? Math.round(rate * 1_000_000) : null;
    this.onFxEdit(transfer, 'fxRateMicros');
  }

  protected setTransferAmount(transfer: Entry, amount: number): void {
    transfer.amount = amount;
    this.onFxEdit(transfer, 'amount');
  }

  protected setDestAmount(transfer: Entry, destAmount: string | null): void {
    transfer.destAmount = destAmount;
    this.onFxEdit(transfer, 'destAmount');
  }

  /**
   * After any direct edit to a cross-currency Deposit's `amount`, `destAmount` or `fxRateMicros`,
   * recompute the one figure the user did not just type — see `applyFxEdit` in month-calc.ts for
   * the interaction model this follows (never fighting the field the user is actively editing).
   */
  private onFxEdit(transfer: Entry, edited: 'amount' | 'destAmount' | 'fxRateMicros'): void {
    const next = applyFxEdit(transfer, edited);
    transfer.amount = next.amount;
    transfer.destAmount = next.destAmount;
    this.markChanged();
  }

  /** Every Deposit line a rate pre-fill has already been tried for, successfully or not — tried
   *  only once each (see `syncFxRatePrefills`), the same "deleted stays deleted" caution
   *  `ensureAccountPot` takes with a pot a user has removed. Keyed by the line's own `key`. */
  private readonly fxPrefillAttempted = new Set<string>();

  /**
   * The first time a Deposit line's own account and its named source end up in different
   * currencies with no rate of its own yet, fetch one reference rate from frankfurter.dev to
   * pre-fill `fxRateMicros` and an initial `destAmount` — a convenience only, never authoritative
   * (see `Entry.destAmount`'s own doc comment): on any failure the fields are simply left blank for
   * the user to type by hand, and the line is not retried. Runs every change-detection pass, the
   * same as `syncDepositBalances` below, so it catches every way a mismatch can appear: picking a
   * source, changing either account's currency, or a month freshly loaded from the server that
   * already has one with no rate fetched yet.
   */
  private syncFxRatePrefills(): void {
    for (const transfer of this.state.entries) {
      if (transfer.kind !== 'transfer' || !transfer.sourceAccountId || transfer.fxRateMicros != null) continue;
      if (this.fxPrefillAttempted.has(transfer.key)) continue;
      const dest = this.state.accounts.find((a) => a.id === transfer.accountId);
      const source = this.state.accounts.find((a) => a.id === transfer.sourceAccountId);
      if (!dest || !source || dest.currency === source.currency) continue;
      this.fxPrefillAttempted.add(transfer.key);
      void this.fetchFxRate(transfer, source.currency, dest.currency);
    }
  }

  /** Keyless, free, CORS-friendly — called directly from the browser, no backend involvement. */
  private async fetchFxRate(transfer: Entry, source: Currency, dest: Currency): Promise<void> {
    try {
      const response = await fetch(`https://api.frankfurter.dev/v2/rate/${source.toLowerCase()}/${dest.toLowerCase()}`);
      if (!response.ok) return;
      const body: { rate?: number } = await response.json();
      const rate = Number(body?.rate);
      if (!Number.isFinite(rate) || rate <= 0) return;
      transfer.fxRateMicros = Math.round(rate * 1_000_000);
      this.onFxEdit(transfer, 'fxRateMicros');
    } catch {
      // Best-effort only — see this method's own doc comment: any network failure just leaves the
      // rate/destAmount fields blank for manual entry, same as if frankfurter.dev were never asked.
    }
  }

  /**
   * Adds a new, independent Deposit line to this account, defaulting to the first valid source.
   * Links it to the account's own pot straight away — an account may carry several Deposit lines
   * at once, and every one of them has to count toward the same pot, not just the first ever added
   * (see `ensureAccountPot`, which only ever links the first).
   */
  protected addDepositLine(account: Account): void {
    const source = this.fundingOptions(account)[0]?.id ?? null;
    this.state.entries.push({
      kind: 'transfer',
      key: customKey(),
      label: 'Deposit',
      amount: 0,
      accountId: account.id,
      isCustom: false,
      countsToward: depositBalanceKey(account.id),
      countsTowardDirection: null,
      sourceAccountId: source,
      destAmount: null,
      fxRateMicros: null,
    });
    ensureAccountPot(this.state, account); // unforced: see ensureAccountPot's doc comment
    this.markChanged();
  }

  protected removeDepositLine(key: string): void {
    this.state.entries = this.state.entries.filter((e) => !(e.kind === 'transfer' && e.key === key));
    this.markChanged();
  }

  /**
   * Changing an account's kind gives it a pot of its own straight away, same as its own creation
   * does — not a standing rule, so it does nothing if the account already has one (or had one and
   * the user deleted it, only to change the kind again afterwards — that re-triggers the default,
   * which is the one way back in). Forced for the same reason `addAccount` is: adopting a kind is
   * as deliberate a signal as creating the account with it in the first place, so there is no
   * Deposit line to wait for here either.
   */
  protected onAccountKindChange(account: Account): void {
    ensureAccountPot(this.state, account, true);
    this.markChanged();
  }

  /** An account's own pot, found by its id — undefined while it has none. */
  private accountPot(account: Account): Balance | undefined {
    const key = depositBalanceKey(account.id);
    return this.state.balances.find((b) => b.key === key);
  }

  /** Whether this account already has its own pot in Monthly total pots — see `ensureAccountPot`. */
  protected hasPot(account: Account): boolean {
    return this.accountPot(account) !== undefined;
  }

  /** What the account's pot starts the month at — always the source of truth, typed here. */
  protected potStartOf(account: Account): number {
    return this.accountPot(account)?.base ?? 0;
  }

  /**
   * Sets the account's pot starting balance, creating the pot if it does not yet exist (the
   * account's kind changed into a money-holding one, or its pot was deleted and this is the first
   * figure typed back in). Always manual: this field is the source of truth, never silently moved
   * by editing an earlier month.
   */
  protected setPotStart(account: Account, pounds: number): void {
    // Forced: typing a starting balance is a deliberate request for a pot to exist, even on an
    // account with no Deposit line yet to link it to (see `ensureAccountPot`).
    ensureAccountPot(this.state, account, true);
    const pot = this.accountPot(account);
    if (pot) {
      pot.base = pounds;
      pot.baseManual = true;
    }
    this.markChanged();
  }

  /** A mortgage-kind account's own interest rate, percent a year — 0 charges none. */
  protected potRateOf(account: Account): number {
    return this.accountPot(account)?.annualRate ?? 0;
  }

  protected setPotRate(account: Account, percent: number): void {
    // Forced: same reasoning as `setPotStart` — typing a rate is a deliberate request for the pot.
    ensureAccountPot(this.state, account, true);
    const pot = this.accountPot(account);
    if (pot) {
      const rate = Number(percent);
      pot.annualRate = Number.isFinite(rate) && rate > 0 ? Math.min(rate, 100) : 0;
    }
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

  /** Every hint the Income section's "+ Income" button and every income entry carry, grouped by which income box each belongs to, for the section's one corner icon. */
  protected incomeBoxHints(): InfoHintGroup[] {
    return [
      {
        label: 'Income',
        items: [
          '+ Income adds a box you can rename or remove with × — a bonus, a refund, a second job.',
          'Each one counts toward Total income by default. Point it at one of the totals on the right instead to have it add to, or take off, that total — a refund can pay a credit card down this way.',
        ],
      },
    ];
  }

  /** Which column an account's card lands in, by kind: spending, savings, or credit/debt. */
  private static readonly SAVINGS_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(['savings', 'investments']);
  private static readonly CREDIT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(['credit', 'mortgage']);

  protected get spendingAccounts(): Account[] {
    return this.state.accounts.filter((a) => SPENDING_POT_KINDS.has(a.kind));
  }

  /** Spending accounts still show In/Out/Remaining per month; savings/credit pots make those stats
   * always inaccurate, since those accounts' totals accumulate in their pot, not per month. */
  protected isSpendingAccount(account: Account): boolean {
    return SPENDING_POT_KINDS.has(account.kind);
  }

  protected get savingsAccounts(): Account[] {
    return this.state.accounts.filter((a) => MonthWorkspaceComponent.SAVINGS_KINDS.has(a.kind));
  }

  protected get creditAccounts(): Account[] {
    return this.state.accounts.filter((a) => MonthWorkspaceComponent.CREDIT_KINDS.has(a.kind));
  }

  /** What the Spending panel as a whole does, for its one corner icon — one description, not one per account. */
  protected spendingBoxHints(): InfoHintGroup[] {
    return [
      {
        label: 'Spending accounts',
        items: [
          '+ Account adds another current or cash account; rename it inline, remove it with ×, or drag the ⠿ handle to reorder it.',
          "Each one shows what's paid into it, any Deposit lines bringing money in from another account, and its own expense lines you add with + Expense.",
          "In, Total out and Remaining at the foot update live — Total out is every expense line on this account, plus whatever it funds for a savings, investments, credit or mortgage account's Deposit: everything this account needs to cover its outgoings. Any balance remaining could be moved to another current or cash account, or stay unspent and carry forward as next month's starting balance for this account.",
        ],
      },
    ];
  }

  /** What the Savings panel as a whole does, for its one corner icon — one description, not one per account. */
  protected savingsBoxHints(): InfoHintGroup[] {
    return [
      {
        label: 'Savings accounts',
        items: [
          '+ Account adds another savings or investments account; rename it inline, remove it with ×, or drag the ⠿ handle to reorder it.',
          "Each one uses Deposit instead of a money-in line — pick which account funds it, and that amount already comes off the funding account automatically, so don't also enter it as an expense there.",
          'Builds up its own total in Monthly total pots, carried forward every month.',
        ],
      },
    ];
  }

  /** What the Credit panel as a whole does, for its one corner icon — one description, not one per account. */
  protected creditBoxHints(): InfoHintGroup[] {
    return [
      {
        label: 'Credit accounts',
        items: [
          '+ Account adds another credit card, loan or mortgage; rename it inline, remove it with ×, or drag the ⠿ handle to reorder it.',
          "Each one uses Deposit instead of a money-in line — pick which account funds the payment, and that amount already comes off the funding account automatically, so don't also enter it as an expense there.",
          'Builds up its own total in Monthly total pots, carried forward every month. Give it an interest rate and each payment splits automatically between interest and what comes off the debt.',
        ],
      },
    ];
  }

  // ---- account cards: collapse / expand ---------------------------------------------------------
  /** Below this, Spending accounts start out collapsed — there is no room to show them all open. */
  private static readonly COLLAPSE_SPENDING_BELOW = 1024;

  /** Whether the viewport is narrow enough (tablet or mobile) to collapse Spending by default. */
  protected narrowViewport = typeof window !== 'undefined' && window.innerWidth < MonthWorkspaceComponent.COLLAPSE_SPENDING_BELOW;

  /** Only holds an account once the user has clicked its chevron — overrides the automatic default. */
  private readonly manualCollapse = new Map<string, boolean>();

  @HostListener('window:resize')
  protected onViewportResize(): void {
    this.narrowViewport = window.innerWidth < MonthWorkspaceComponent.COLLAPSE_SPENDING_BELOW;
  }

  /**
   * Collapsed once the user has said so either way; otherwise a Spending account on a narrow
   * screen starts collapsed and everything else starts open.
   */
  protected isCollapsed(account: Account): boolean {
    const chosen = this.manualCollapse.get(account.id);
    if (chosen !== undefined) return chosen;
    return this.narrowViewport && SPENDING_POT_KINDS.has(account.kind);
  }

  protected toggleCollapsed(account: Account): void {
    this.manualCollapse.set(account.id, !this.isCollapsed(account));
  }

  protected addIncome(): void {
    this.addEntry(this.state.accounts[0].id, 'income');
  }

  protected entriesFor(accountId: string, kind: EntryKind): Entry[] {
    return this.state.entries.filter((e) => e.accountId === accountId && e.kind === kind);
  }

  /** A total one account's own Deposit builds up, rather than one an expense made for itself. */
  protected isDepositTotal(b: Balance): boolean {
    return isDepositBalance(b.key);
  }

  /** A total one expense built for itself with "Create a pot". */
  protected isCustomPot(b: Balance): boolean {
    return isCustomPotBalance(b.key);
  }

  /**
   * How a total is presented. There are no fixed built-ins any more: an account's own total, or a
   * pot an expense made for itself, is named after whatever the user called that account or
   * expense — the two are told apart only by colour, so two pots sharing a name never collide.
   *
   * A spending account's pot reads as "<name> remaining" rather than "<name> total": it is the
   * account's own running balance, not a figure something else builds up — see `isSpendingPot`.
   */
  private names(b: Balance): { long: string; short: string; colour: string } {
    if (this.isDepositTotal(b)) {
      const account = this.potOwnerAccount(b);
      const suffix =
        account?.kind === 'investments'
          ? 'invested'
          : account && (MonthWorkspaceComponent.CREDIT_KINDS.has(account.kind) || SPENDING_POT_KINDS.has(account.kind))
            ? 'remaining'
            : 'total';
      return { long: `${b.label} ${suffix}`, short: b.label, colour: 'text-emerald-700' };
    }
    return { long: `${b.label} total`, short: b.label, colour: 'text-indigo-700' };
  }

  protected totalLabel(b: Balance): string {
    return this.names(b).long;
  }

  /** The name used in the small "counts toward" dropdowns, where there is no room for the long one. */
  protected shortLabel(b: Balance): string {
    return this.names(b).short;
  }

  protected totalColour(b: Balance): string {
    return this.names(b).colour;
  }

  /** The account a per-account total belongs to: what names it, and what explains it. */
  private depositAccount(b: Balance): Account | undefined {
    return this.state.accounts.find((a) => depositBalanceKey(a.id) === b.key);
  }

  /** The account behind a pot, whichever kind it is: its own deposit, or the expense that made it. */
  private potOwnerAccount(b: Balance): Account | undefined {
    if (this.isCustomPot(b)) {
      const entry = this.state.entries.find((e) => e.key === customPotOwner(b.key as `pot_${string}`));
      return entry ? this.state.accounts.find((a) => a.id === entry.accountId) : undefined;
    }
    return this.depositAccount(b);
  }

  /** A spending account's own pot — its remaining pocket money, not a total something builds up. */
  protected isSpendingPot(b: Balance): boolean {
    if (!this.isDepositTotal(b)) return false;
    const account = this.potOwnerAccount(b);
    return !!account && SPENDING_POT_KINDS.has(account.kind);
  }

  /**
   * The same background used for a pot's owning account column — savings/spending (green) or
   * credit (red) — so a pot in Monthly total pots reads as the same category at a glance. A
   * spending account's pot reads green too: it is the "remaining pocket money" figure. Falls back
   * to a neutral background once its account is gone.
   */
  protected potCategoryClass(b: Balance): string {
    const account = this.potOwnerAccount(b);
    if (this.isSpendingPot(b)) return 'bg-emerald-200/80';
    if (!account) return 'bg-slate-50';
    if (SPENDING_POT_KINDS.has(account.kind)) return 'bg-sky-50/70';
    if (MonthWorkspaceComponent.SAVINGS_KINDS.has(account.kind)) return 'bg-emerald-50/70';
    if (MonthWorkspaceComponent.CREDIT_KINDS.has(account.kind)) return 'bg-rose-50/70';
    return 'bg-slate-50';
  }

  /**
   * `state.balances` renders in whatever order pots happened to get pushed in, which varies month
   * to month — this is purely a display order, so it never mutates `state.balances` itself (other
   * code keys off that array by `key`, not position). Spending pots come first, since they are
   * each account's own "remaining" figure and the most-checked; everything else follows, both
   * groups alphabetical by their displayed label.
   */
  protected get orderedBalances(): Balance[] {
    const spending: Balance[] = [];
    const rest: Balance[] = [];
    for (const b of this.state.balances) (this.isSpendingPot(b) ? spending : rest).push(b);
    const byLabel = (a: Balance, b: Balance) => a.label.localeCompare(b.label);
    return [...spending.sort(byLabel), ...rest.sort(byLabel)];
  }

  protected totalHint(b: Balance): string {
    if (this.isCustomPot(b)) {
      return `Everything ${b.label} has added, this month's on top of what it carried in. Started with "Create a pot" on an expense; remove it with the × above to stop and delete this total.`;
    }
    const account = this.depositAccount(b);
    const running = `Everything that has gone into ${b.label}, this month's on top of what it carried in.`;
    if (!account) return running; // the account is gone; syncDepositBalances drops this next pass
    return this.depositLinesFor(account).length
      ? `${running} It is fed by the Deposit figure on ${b.label}. Its starting balance and${this.chargesInterest(b) ? ' rate are' : ' is'} edited on the account card.`
      : `${running} Nothing feeds it this month: add a Deposit line to ${b.label} with + Deposit. Its starting balance is edited on the account card.`;
  }

  protected removeTotalHint(b: Balance): string {
    return this.isDepositTotal(b)
      ? `Deletes ${b.label} from Monthly total pots for good. Its Deposit stops accumulating, but still counts as the funding account's Out; "Create a pot" there starts a fresh one.`
      : `Deletes ${b.label} from Monthly total pots for good, and stops the expense feeding it from accumulating. The expense itself stays.`;
  }

  /** What the Monthly total pots section as a whole does, for its one corner icon — one description, not one per pot. */
  protected potsBoxHints(): InfoHintGroup[] {
    return [
      {
        label: 'Monthly totals',
        items: [
          'Total income is every income box, across every account. Total outgoing is every expense line, plus any income earmarked for a total — money moved between your own accounts with Deposit is never in these figures; see In, Out and Remaining on the accounts instead.',
        ],
      },
      {
        label: 'Pots',
        items: [
          "A pot is a running total that carries forward every month — an account's own (fed by its Deposit line) or one a custom expense built for itself with \"Create a pot\". Its starting balance can be typed by hand, and a debt's pot can also be given an interest rate, splitting each payment between interest and what comes off the debt. Remove one with × without touching the line that feeds it.",
        ],
      },
    ];
  }

  /** What this month added to an account's own total — its Deposit figure, or an older line. */
  protected addedOf(b: Balance): number {
    return this.totals.balancesDeltaPence[b.key] ?? 0;
  }

  /**
   * What to show on "£X in this month" for a pot. For a spending account's own pot,
   * `addedOf`/`balancesDeltaPence` is a net change (in minus out — it drives the running balance,
   * see the comment above `names`), which reads as misleadingly small or negative next to the
   * account's real Deposit figure; show the gross money that reached the account instead. Every
   * other pot already gets a gross figure from `addedOf`, so it is left alone.
   */
  protected addedDisplayOf(b: Balance): number {
    if (this.isSpendingPot(b)) {
      const account = this.potOwnerAccount(b);
      return account ? this.inOf(account.id) : this.addedOf(b);
    }
    return this.addedOf(b);
  }

  /**
   * Every pot currently in Monthly total pots — the candidates an income box may add to or take
   * off, account pots included: a refund can pay a mortgage-kind account's pot down, or a bonus
   * can top up a savings account's, exactly as it would if paid straight into that account.
   */
  protected get linkableBalances(): Balance[] {
    return this.state.balances;
  }

  /** The pot this line would make for itself with "Create a pot" — an expense's own, or its account's. */
  private potKeyFor(entry: Entry): Balance['key'] {
    return entry.kind === 'transfer' ? depositBalanceKey(entry.accountId) : customPotKey(entry.key);
  }

  /** Whether this line already has a pot of its own in Monthly total pots. */
  protected isAccumulating(entry: Entry): boolean {
    return entry.countsToward === this.potKeyFor(entry);
  }

  /**
   * Gives a custom expense, or an account's Deposit, a pot of its own in Monthly total pots,
   * carrying forward each month like any other pot. A pot's key is tied to its expense or account
   * for good, so if it was deleted from Monthly total pots and this is clicked again, a fresh one
   * starts at zero.
   */
  protected accumulate(entry: Entry): void {
    if (this.isAccumulating(entry)) return;
    if (entry.kind === 'transfer') {
      const account = this.state.accounts.find((a) => a.id === entry.accountId);
      if (account) {
        ensureAccountPot(this.state, account); // creates the pot if it does not exist yet
        entry.countsToward = depositBalanceKey(account.id); // a click here always means "link it"
      }
    } else {
      const key = customPotKey(entry.key);
      if (!this.state.balances.some((b) => b.key === key)) {
        this.state.balances.push({ key, label: entry.label, base: 0, baseManual: false, annualRate: 0 });
      }
      entry.countsToward = key;
      entry.countsTowardDirection = null;
    }
    this.markChanged();
  }

  /**
   * The account card's own "Create a pot", next to its Starting balance field — for every account
   * kind alike, spending included, now that every account gets a pot the moment it is created
   * (see `ensureAccountPot`). Gives the account its pot if it does not already have one, and links
   * every one of its Deposit lines to it, since the pot belongs to the whole account rather than
   * to any single line.
   */
  protected createPot(account: Account): void {
    // Forced: this button is only enabled when `hasPot(account)` is false, so it must always
    // succeed — including on an account with no Deposit line yet (see `ensureAccountPot`).
    ensureAccountPot(this.state, account, true);
    const key = depositBalanceKey(account.id);
    for (const transfer of this.depositLinesFor(account)) transfer.countsToward = key;
    this.markChanged();
  }

  /** Deletes any pot, for good — an account's own, or one an expense made for itself. */
  protected removeTotal(b: Balance): void {
    for (const entry of this.state.entries) {
      if (entry.countsToward === b.key) {
        entry.countsToward = null;
        entry.countsTowardDirection = null;
      }
    }
    this.state.balances = this.state.balances.filter((x) => x.key !== b.key);
    this.markChanged();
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
      ...this.linkableBalances.flatMap((b) => [
        { value: `${b.key}:add`, label: `Add to ${this.shortLabel(b)}` },
        { value: `${b.key}:subtract`, label: `Take off ${this.shortLabel(b)}` },
      ]),
    ];
  }

  protected incomeTotalValue(entry: Entry): string {
    if (!entry.countsToward) return '';
    return `${entry.countsToward}:${balanceDirection(entry, entry.countsToward, this.state.accounts) === -1 ? 'subtract' : 'add'}`;
  }

  protected setIncomeTotal(entry: Entry, value: string): void {
    const [key, direction] = value.split(':');
    entry.countsToward = (key || null) as Entry['countsToward'];
    entry.countsTowardDirection = entry.countsToward ? (direction as BalanceDirection) : null;
    this.markChanged();
  }

  // ---- editing -------------------------------------------------------------------------------
  protected markChanged(): void {
    this.dirty = true;
    this.clearMessages();
  }

  /** Back to a clean slate: no save in flight, nothing reported and nothing refused. */
  private clearMessages(): void {
    this.saveState = 'idle';
    this.saveMessage = '';
    this.blockedMessage = '';
    this.localSaveNotice = false;
    clearTimeout(this.localSaveNoticeTimer);
  }

  protected addAccount(kind: AccountKind = 'current'): void {
    let n = this.state.accounts.length + 1;
    while (this.state.accounts.some((a) => a.name.toLowerCase() === `account ${n}`)) n++;
    const account: Account = { id: newId(), name: `Account ${n}`, kind, currency: 'GBP' };
    this.state.accounts.push(account);
    // A new Savings or Credit account starts with one Deposit line already shown, so Money in
    // appears straight away instead of needing + Deposit clicked by hand first — but with no
    // source picked yet, since guessing the first Spending account was easy to miss and silently
    // wrong. A new Spending account starts from its own income instead.
    if (!SPENDING_POT_KINDS.has(kind)) {
      this.state.entries.push({
        kind: 'transfer',
        key: transferEntryKey(account.id),
        label: 'Deposit',
        amount: 0,
        accountId: account.id,
        isCustom: false,
        countsToward: null,
        countsTowardDirection: null,
        sourceAccountId: null,
        destAmount: null,
        fxRateMicros: null,
      });
    }
    // Forced: every account gets a pot the moment it exists, regardless of kind or whether a
    // Deposit line is sitting on it yet — see ensureAccountPot's doc comment.
    ensureAccountPot(this.state, account, true);
    this.markChanged();
  }

  protected removeAccount(id: string): void {
    if (this.state.accounts.length < 2) return;
    const remaining = this.state.accounts.filter((a) => a.id !== id);
    const fallback = remaining[0].id;
    // Custom expenses and money-in lines die with their account; so does every Deposit line into
    // it, which has no meaning anywhere else. Income and built-in lines move to the first account
    // instead.
    this.state.entries = this.state.entries.filter(
      (e) => !(e.accountId === id && ((e.isCustom && e.kind !== 'income') || e.kind === 'transfer')),
    );
    for (const e of this.state.entries) if (e.accountId === id) e.accountId = fallback;
    // A Deposit line elsewhere that named this account as its source has nothing left to point at.
    for (const e of this.state.entries) if (e.kind === 'transfer' && e.sourceAccountId === id) e.sourceAccountId = null;
    this.state.accounts = remaining;
    this.markChanged();
  }

  protected removeAccountHint(account: Account): string {
    const fallback = this.state.accounts.find((a) => a.id !== account.id);
    return `Removes ${account.name}. Its own custom expenses, money-in lines and Deposit figure go with it, and so does its total on the right; the built-in lines and any income move to ${fallback?.name ?? 'the first account'}.`;
  }

  // ---- accounts: reordering by drag -----------------------------------------------------------
  /** The dragged account dims; the one it would land before gets a ring, as the expense drag does. */
  protected accountBoxClass(account: Account): string {
    return this.accountDrag.boxClass(account.id);
  }

  protected accountDragHint(account: Account): string {
    return `Drag ${account.name} by this handle to reorder it among the other accounts. With the keyboard: Alt + ← or → moves it left or right.`;
  }

  /** Only the handle is draggable, so the name box still selects text as usual. */
  protected startAccountDrag(event: DragEvent, account: Account, box: HTMLElement): void {
    this.accountDrag.start(event, account.id, account.name, box);
  }

  protected endAccountDrag(): void {
    this.accountDrag.end();
  }

  /** Over an account box: the dragged one would take its place, pushing it along. */
  protected overAccountBox(event: DragEvent, account: Account): void {
    this.accountDrag.overItem(event, account.id); // the grid below would otherwise claim the drop as "last"
  }

  protected dropOnAccountBox(event: DragEvent, account: Account): void {
    if (!this.accountDrag.drop(event, true)) return;
    this.moveAccountTo(this.accountDrag.draggingId!, account.id);
  }

  /** Anywhere else in the accounts grid: the dragged account goes last. */
  protected overAccountsGrid(event: DragEvent): void {
    this.accountDrag.overZone(event);
  }

  protected dropOnAccountsGrid(event: DragEvent): void {
    if (!this.accountDrag.drop(event, false)) return;
    this.moveAccountTo(this.accountDrag.draggingId!, null);
  }

  /** Alt and the left/right arrow keys do the same move without a mouse, from the handle. */
  protected onAccountHandleKey(event: KeyboardEvent, account: Account): void {
    if (!event.altKey) return;
    const accounts = this.state.accounts;
    const here = accounts.findIndex((a) => a.id === account.id);
    switch (event.key) {
      case 'ArrowLeft':
        if (here > 0) this.moveAccountTo(account.id, accounts[here - 1].id);
        break;
      case 'ArrowRight':
        // Past the one after it, which means before the one after that, or last.
        if (here < accounts.length - 1) this.moveAccountTo(account.id, accounts[here + 2]?.id ?? null);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private moveAccountTo(accountId: string, beforeId: string | null): void {
    this.endAccountDrag();
    if (moveAccount(this.state, accountId, beforeId)) this.markChanged();
  }

  // Only 'income' and 'expense' are ever added through the generic "+" buttons this labels.
  // 'transfer' is added through `addDepositLine` instead, one call per "+ Deposit" click; 'deposit'
  // can no longer be added at all (an older line survives, but nothing creates a new one any more).
  // Both stay here so this record can still be exhaustive over EntryKind.
  private static readonly NEW_LABELS: Record<EntryKind, string> = {
    income: 'Extra income',
    expense: 'Custom expense',
    deposit: 'Money in',
    transfer: 'Deposit',
  };

  protected addEntry(accountId: string, kind: EntryKind): void {
    // An expense on a savings, investments, credit or mortgage account is, by default, that
    // account's own pot moving — the opposite way from a Deposit on it (see `defaultExpenseLink`).
    // Every other line names no total of its own: a money-in line's split already moved this money
    // once, and an expense on a spending account is just spending, unless "Create a pot" says
    // otherwise.
    const account = this.state.accounts.find((a) => a.id === accountId);
    const link = kind === 'expense' && account ? defaultExpenseLink(account) : { countsToward: null, countsTowardDirection: null };
    this.state.entries.push({
      kind,
      key: customKey(),
      label: MonthWorkspaceComponent.NEW_LABELS[kind],
      amount: 0,
      accountId,
      isCustom: true,
      countsToward: link.countsToward,
      countsTowardDirection: link.countsTowardDirection,
      sourceAccountId: null,
      destAmount: null,
      fxRateMicros: null,
    });
    this.markChanged();
  }

  protected removeEntry(key: string, kind: EntryKind): void {
    this.state.entries = this.state.entries.filter((e) => !(e.key === key && e.kind === kind));
    this.markChanged();
  }

  // ---- expense boxes: colours and dragging ---------------------------------------------------
  protected expenseClass(entry: Entry): string {
    return 'border-dashed border-indigo-300 bg-indigo-50/30' + this.expenseDrag.boxClass(entry.key);
  }

  protected dragHint(entry: Entry): string {
    return `Drag ${entry.label} by this handle to reorder it or drop it into another account. With the keyboard: Alt + ↑ or ↓ reorders it, Alt + ← or → moves it to the account beside this one.`;
  }

  /**
   * Only the handle is draggable, so the amount and name boxes still select text as usual. The drag
   * image is the whole line rather than the handle alone.
   */
  protected startDrag(event: DragEvent, entry: Entry, box: HTMLElement): void {
    this.expenseDrag.start(event, entry.key, entry.label, box);
  }

  protected endDrag(): void {
    this.expenseDrag.end();
  }

  /** Over a line: the dragged one would take its place, pushing it down. */
  protected overEntry(event: DragEvent, entry: Entry): void {
    this.expenseDrag.overItem(event, entry.key); // the account below would otherwise claim the drop as "last"
  }

  protected dropOnEntry(event: DragEvent, accountId: string, entry: Entry): void {
    if (!this.expenseDrag.drop(event, true)) return;
    this.moveTo(this.expenseDrag.draggingId!, accountId, entry.key);
  }

  /** Anywhere else in an account's "Money out" list: the dragged line goes last. */
  protected overAccount(event: DragEvent, accountId: string): void {
    this.expenseDrag.overZone(event, accountId);
  }

  protected dropOnAccount(event: DragEvent, accountId: string): void {
    if (!this.expenseDrag.drop(event, false)) return;
    this.moveTo(this.expenseDrag.draggingId!, accountId, null);
  }

  /** Alt and the arrow keys do the same move without a mouse, from the handle. */
  protected onHandleKey(event: KeyboardEvent, entry: Entry, account: Account): void {
    if (!event.altKey) return;
    const siblings = this.entriesFor(account.id, 'expense');
    const here = siblings.findIndex((e) => e.key === entry.key);
    const accounts = this.state.accounts;
    const account_ = accounts.findIndex((a) => a.id === account.id);

    switch (event.key) {
      case 'ArrowUp':
        if (here > 0) this.moveTo(entry.key, account.id, siblings[here - 1].key);
        break;
      case 'ArrowDown':
        // Past the line below, which means before the one after it, or last.
        if (here < siblings.length - 1) this.moveTo(entry.key, account.id, siblings[here + 2]?.key ?? null);
        break;
      case 'ArrowLeft':
        if (account_ > 0) this.moveTo(entry.key, accounts[account_ - 1].id, null);
        break;
      case 'ArrowRight':
        if (account_ < accounts.length - 1) this.moveTo(entry.key, accounts[account_ + 1].id, null);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private moveTo(key: string, accountId: string, beforeKey: string | null): void {
    this.endDrag();
    if (moveExpense(this.state, key, accountId, beforeKey)) this.markChanged();
  }

  // ---- Deposit lines: colours and dragging ---------------------------------------------------
  protected depositClass(entry: Entry): string {
    return this.depositDrag.boxClass(entry.key);
  }

  protected depositDragHint(): string {
    return 'Drag by this handle to reorder this Deposit line among the others on this account. With the keyboard: Alt + ↑ or ↓ reorders it.';
  }

  /** Mirrors `startDrag`, for a Deposit line. */
  protected startDepositDrag(event: DragEvent, entry: Entry, box: HTMLElement): void {
    this.depositDrag.start(event, entry.key, entry.label, box);
  }

  protected endDepositDrag(): void {
    this.depositDrag.end();
  }

  /** Over a Deposit line: the dragged one would take its place, pushing it down. */
  protected overDepositEntry(event: DragEvent, entry: Entry): void {
    this.depositDrag.overItem(event, entry.key); // the list below would otherwise claim the drop as "last"
  }

  protected dropOnDepositEntry(event: DragEvent, accountId: string, entry: Entry): void {
    if (!this.depositDrag.drop(event, true)) return;
    this.moveDepositTo(this.depositDrag.draggingId!, accountId, entry.key);
  }

  /** Anywhere else in an account's Deposit list: the dragged line goes last. */
  protected overDepositList(event: DragEvent, accountId: string): void {
    this.depositDrag.overZone(event, accountId);
  }

  protected dropOnDepositList(event: DragEvent, accountId: string): void {
    if (!this.depositDrag.drop(event, false)) return;
    this.moveDepositTo(this.depositDrag.draggingId!, accountId, null);
  }

  /**
   * Alt + ↑/↓ reorders a Deposit line the same way `onHandleKey` does for an expense. There is no
   * Alt + ←/→: a Deposit line is scoped to the account it funds, not freely movable to another one
   * the way an expense is, so only reordering within the account applies here.
   */
  protected onDepositHandleKey(event: KeyboardEvent, entry: Entry, account: Account): void {
    if (!event.altKey) return;
    const siblings = this.depositLinesFor(account);
    const here = siblings.findIndex((e) => e.key === entry.key);

    switch (event.key) {
      case 'ArrowUp':
        if (here > 0) this.moveDepositTo(entry.key, account.id, siblings[here - 1].key);
        break;
      case 'ArrowDown':
        // Past the line below, which means before the one after it, or last.
        if (here < siblings.length - 1) this.moveDepositTo(entry.key, account.id, siblings[here + 2]?.key ?? null);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private moveDepositTo(key: string, accountId: string, beforeKey: string | null): void {
    this.endDepositDrag();
    if (moveDeposit(this.state, key, accountId, beforeKey)) this.markChanged();
  }

  /**
   * Empties every amount on the month, income and expenses alike. The totals are left where the
   * month started — what this month had added to them comes off again, and they keep the figure
   * carried in from last month rather than being wiped.
   */
  protected clearAll(): void {
    clearAmounts(this.state);
    this.editingKey = null;
    this.markChanged();
    this.saveMessage =
      'Cleared every income and expense amount. The totals are back to what this month started at. Press Save month to keep it, or Discard to undo.';
  }

  protected requestReset(): void {
    this.resetOpen = true;
  }

  protected confirmReset(): void {
    this.resetOpen = false;
    void this.resetMonth();
  }

  /**
   * Wipes this month back to exactly what a brand-new one looks like — every account, income and
   * expense box gone, the default income boxes in their place — and saves it immediately, the same
   * way any other save does: by replacing this month's entries, balances and accounts in the
   * database rather than merely resetting what is shown here. Unlike Clear all, this is not
   * something Discard can undo once it is done.
   */
  private async resetMonth(): Promise<void> {
    this.state = createEmptyMonth(this.currentKey);
    this.editingKey = null;
    this.markChanged();
    await this.saveMonth();
  }

  protected startOf(b: Balance): number {
    return toSignedPence(b.base);
  }

  /**
   * A custom pot's starting figure is typed inline here, one at a time. An account's own pot has
   * no inline edit any more — its Starting balance (and, for a mortgage, its rate) are edited on
   * the account card instead (see `potStartOf`/`setPotStart`/`setPotRate`), always as the source
   * of truth.
   */
  protected isEditing(b: Balance): boolean {
    return this.editingKey === b.key;
  }

  protected beginEdit(b: Balance): void {
    this.draft = b.base;
    this.editingKey = b.key;
  }

  /** What you type is kept as typed: it is this month's source of truth, not derived. */
  protected saveEdit(b: Balance): void {
    b.base = toSignedPence(this.draft) / 100;
    b.baseManual = true;
    this.editingKey = null;
    this.markChanged();
  }

  protected cancelEdit(): void {
    this.editingKey = null;
  }

  // ---- interest ------------------------------------------------------------------------------
  /** Only a mortgage-kind account's pot splits a payment into interest and capital. */
  protected chargesInterest(b: Balance): boolean {
    return isInterestBearing(b.key, this.state.accounts);
  }

  /** This month's interest on the total, charged only in a month that pays something against it. */
  protected interestOf(b: Balance): number {
    return this.totals.balancesInterestPence[b.key] ?? 0;
  }

  /** What the month's lines put against the total before interest took its share. */
  protected paidOf(b: Balance): number {
    return -(this.totals.balancesDeltaPence[b.key] ?? 0) + this.interestOf(b);
  }

  /** What actually came off the debt: the payment less the interest it had to cover first. */
  protected capitalOf(b: Balance): number {
    return this.paidOf(b) - this.interestOf(b);
  }

  protected rateHint(b: Balance): string {
    const monthly = this.money(monthlyInterestPence(b, this.state.accounts, this.state.month), this.potCurrency(b));
    return b.annualRate > 0
      ? `${b.annualRate}% a year on ${this.totalLabel(b)}, which is ${monthly} of interest this month on what it starts at. A payment covers that first, and only the rest comes off the debt. Change it on the account card.`
      : `${this.totalLabel(b)} has no interest rate yet, so the whole payment comes off it. Give it one on the account card, and a payment will come off it by what is left once the month's interest is covered — the capital.`;
  }

  /** Drop a typed start and follow last month's total again (when last month is known). */
  protected useCarriedForward(b: Balance): void {
    const previous = this.previousSnapshot;
    if (previous) b.base = (calculateMonth(previous).balancesFinalPence[b.key] ?? 0) / 100;
    b.baseManual = false;
    this.markChanged();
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
    if (this.dialogOpen) return;
    if (!this.dirty || this.saveState === 'saving' || this.editingKey !== null || e.isComposing) return;
    if (target?.closest('form, button, select, textarea, a')) return;
    e.preventDefault();
    void this.saveMonth();
  }

  /** Back, refresh or closing the tab with unsaved edits asks for confirmation first. */
  @HostListener('window:beforeunload', ['$event'])
  protected warnBeforeLeaving(event: BeforeUnloadEvent): void {
    if (this.dirty) event.preventDefault();
  }

  /** Left and right step through the months — unless a dialog is open, or Alt is moving an expense. */
  @HostListener('window:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (this.dialogOpen || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.target as HTMLElement | null)?.matches('input, select, textarea, [contenteditable="true"]')) return;
    if (event.key === 'ArrowLeft') this.previousMonth();
    if (event.key === 'ArrowRight') this.nextMonth();
  }

  protected get dialogOpen(): boolean {
    return this.overviewOpen || this.infoOpen || this.resetOpen;
  }

  // ---- six months overview -------------------------------------------------------------------
  /** Opens on the month on screen, with the five after it following. */
  protected openOverview(): void {
    this.overviewStart = this.currentKey;
    this.buildOverview();
    this.overviewOpen = true;
  }

  /** One month on or back: a month joins one side and the far column drops off. */
  protected shiftOverview(by: number): void {
    const next = shiftMonth(this.overviewStart, by);
    const { first, last } = this.overviewBounds;
    if (next < first || next > last) return;
    this.overviewStart = next;
    this.buildOverview();
  }

  protected get canOverviewBack(): boolean {
    return this.overviewStart > this.overviewBounds.first;
  }

  protected get canOverviewForward(): boolean {
    return this.overviewStart < this.overviewBounds.last;
  }

  /**
   * How far the window may scroll: back until the earliest month we hold is the last column, on
   * until the latest is the first. There is nothing to see beyond that in either direction.
   */
  private get overviewBounds(): { first: string; last: string } {
    const keys = [...this.snapshots.keys(), this.currentKey];
    return {
      first: shiftMonth(keys.reduce((a, b) => (b < a ? b : a)), -5),
      last: keys.reduce((a, b) => (b > a ? b : a)),
    };
  }

  /**
   * The month on screen is read live, unsaved changes included; the rest come from what was loaded.
   * A month we hold nothing for shows dashes rather than zeros, which would read as a real figure.
   */
  private buildOverview(): void {
    const keys = Array.from({ length: 6 }, (_, i) => shiftMonth(this.overviewStart, i));
    const totals = keys.map((key) => {
      const source = key === this.currentKey ? this.state : this.snapshots.get(key);
      return source ? calculateMonth(source) : null;
    });

    this.overviewColumns = keys.map((key) => ({
      key,
      label: monthShortLabel(key),
      status: key === this.currentKey && this.dirty ? 'Editing' : this.savedMonths.has(key) ? 'Saved' : this.snapshots.has(key) || key === this.currentKey ? 'Draft' : '',
      current: key === this.currentKey,
    }));

    this.overviewRows = [
      { label: 'Total income', colour: 'text-slate-900', values: totals.map((t) => t?.incomePence ?? null) },
      { label: 'Total outgoing', colour: 'text-slate-900', values: totals.map((t) => t?.outgoingPence ?? null) },
      { label: 'Pocket money', colour: '', emphasis: true, signed: true, values: totals.map((t) => t?.remainingPence ?? null) },
      ...this.state.balances.map((b) => ({
        label: this.totalLabel(b),
        colour: this.totalColour(b),
        values: totals.map((t) => (t ? (t.balancesFinalPence[b.key] ?? 0) : null)),
      })),
    ];
  }

  protected previousMonth(): void {
    this.goTo(shiftMonth(this.currentKey, -1), this.canGoBack);
  }

  protected nextMonth(): void {
    this.goTo(shiftMonth(this.currentKey, 1), this.canGoForward);
  }

  protected scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
    const previous = this.previousSnapshot;
    if (!previous) return;
    fillFromMonth(this.state, previous);

    this.markChanged();
    this.editingKey = null;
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
    this.editingKey = null;
    this.clearMessages();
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
    const mySeq = ++this.saveSeq;

    let message = 'Saved locally. Sign in to keep it.';
    if (this.api.signedIn) {
      try {
        const result = await this.api.saveMonth(buildMonthPayload(state));
        // A newer saveMonth() call has started since this one was sent: that call owns the UI's
        // save state now, so whatever this one heard back from the server must be ignored rather
        // than applied on top of it.
        if (mySeq !== this.saveSeq) return;
        if (result.status === 'failed') throw new Error(result.error ?? 'The server rejected this month');
        // Still pending once the polling is over means the server took the month but never
        // confirmed it. It is not saved, and saying otherwise would leave the month looking
        // stored while later months go on carrying forward a figure the server never wrote.
        if (result.status === 'pending') {
          throw new Error(
            'The server took this month but has not confirmed it. Nothing has been saved — your changes are still here, so try again in a moment.',
          );
        }
        message = result.status === 'superseded' ? 'A newer save already exists for this month.' : 'Saved.';
      } catch (err) {
        if (mySeq !== this.saveSeq) return;
        this.saveState = 'error';
        this.saveMessage = err instanceof Error ? err.message : 'Could not save. Your changes are kept.';
        return;
      }
    }

    if (mySeq !== this.saveSeq) return;
    this.state = state;
    this.commitSaved(state);
    this.dirty = false;
    this.saveState = 'done';
    this.saveMessage = message;
    if (!this.api.signedIn) {
      clearTimeout(this.localSaveNoticeTimer);
      this.localSaveNotice = true;
      this.localSaveNoticeTimer = setTimeout(() => (this.localSaveNotice = false), 5000);
    }
  }

  /**
   * Next month starts from this month's totals, except where its start was typed by the user: a
   * typed start is the source of truth and is kept. This applies equally to a spending account's
   * own pot — it carries forward from what the account finished this month at, like any other pot.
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
        continue;
      }
      b.base = (totals.balancesFinalPence[b.key] ?? 0) / 100;
      b.baseManual = false;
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
      // Balances carry forward, and so does plain income, but no amount that moved a total does:
      // an expense, or an income box pointed at a pot, is this month's own. Its movement is
      // already inside the balance carried across, so bringing the amount over would apply it
      // twice. "Copy previous month" is the explicit way to carry figures over.
      this.carryBalances(next, totals, this.snapshots.get(nextKey));
      for (const e of next.entries) if (!carriesToNextMonth(e)) e.amount = 0;
      this.snapshots.set(nextKey, next);
    }

    // Nothing else is touched. A month that already exists is its own: the lines it holds, and the
    // ones the user has added to it, are not replaced by the month being saved here. Only a month
    // that does not exist yet is built from this one, just above, and "Copy previous month"
    // is how figures are brought across on purpose.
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
      // Before the months are chained together: an account's own total has to exist on each of
      // them for the chaining below to carry it, and a month saved before accounts had totals of
      // their own comes back without one.
      for (const m of months) syncDepositBalances(m);
      // Each month starts where the one before it finished, so that is worked out here rather
      // than taken on trust: a figure stored before a total learned to follow a line, or while
      // this month was not loaded, would otherwise keep every month after it out by the same
      // amount. A start typed by hand is left alone. It is only put back on the server when the
      // month is next saved.
      rebaseFromPreviousMonths(months);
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
