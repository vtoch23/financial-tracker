import { Component, DoCheck, HostListener, effect, inject, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ActionService } from '../core/services/action.service';
import { InfoDialogComponent } from './info-dialog.component';
import {
  MonthTotals,
  accountTotals,
  applyLayout,
  balanceDirection,
  calculateMonth,
  carriesToNextMonth,
  formatMoney,
  fundingSources,
  INTEREST_BEARING,
  clearAmounts,
  fillFromMonth,
  monthlyInterestPence,
  moveAccount,
  moveExpense,
  rebaseFromPreviousMonths,
  shiftLaterMonths,
  syncCustomPotBalances,
  syncDepositBalances,
  syncTransferEntries,
  toPence,
  toSignedPence,
} from './month-calc';
import { buildMonthPayload } from './month-payload';
import {
  ACCOUNT_KINDS,
  Account,
  Balance,
  BalanceDirection,
  BuiltInBalanceKey,
  DEPOSIT_ACCOUNT_KINDS,
  Entry,
  EntryKind,
  MonthState,
  cloneMonth,
  createEmptyMonth,
  customKey,
  customPotKey,
  depositBalanceKey,
  isCustomPotBalance,
  isDepositBalance,
  monthLabel,
  monthShortLabel,
  newId,
  shiftMonth,
} from './month.model';
import { OverviewColumn, OverviewDialogComponent, OverviewRow } from './overview-dialog.component';

type SaveState = 'idle' | 'saving' | 'done' | 'error';

/** The two figures on a total the user may type in: what it starts the month at, and its rate. */
type EditField = 'base' | 'rate';

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@Component({
  selector: 'app-month-workspace',
  standalone: true,
  imports: [FormsModule, InfoDialogComponent, OverviewDialogComponent],
  template: `
    <main class="mx-auto max-w-[1920px] px-4 py-4 sm:px-6 lg:px-8">
      <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p class="text-[10px] font-bold uppercase tracking-[0.2em] text-indigo-600">Monthly budget</p>
          <h1 class="text-2xl font-black tracking-tight text-slate-950">My finances</h1>
        </div>

        <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="flex h-11 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 shadow-sm hover:bg-indigo-100 disabled:opacity-40 disabled:hover:bg-indigo-50" [disabled]="!canGoBack" (click)="copyFromPreviousMonth()" title="Fills this month in with every amount from the month before it, replacing what is there. Nothing is saved until you press Save month.">
          <span aria-hidden="true">←</span> Copy from previous month
        </button>
        <button type="button" class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white" [disabled]="!hasAmounts" (click)="clearAll()" title="Empties every income and expense amount on this month. The totals go back to what the month started at — what this month put into them comes off again, and they keep last month's figure. Nothing is saved until you press Save month.">
          Clear all
        </button>
        <button type="button" class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100" (click)="openOverview()" title="Opens six months of totals side by side, with arrows to scroll a month at a time.">
          6 months overview
        </button>
        <button type="button" class="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-base font-black italic text-indigo-700 shadow-sm hover:bg-slate-100" (click)="infoOpen = true" title="How this works: saving, months, accounts, expenses and totals" aria-label="How this works">
          i
        </button>
        <div class="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" [disabled]="!canGoBack" (click)="previousMonth()" title="Go to the month before this one (left arrow key). Save or discard your changes first." aria-label="Previous month">←</button>
          <div class="min-w-[138px] text-center">
            <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Viewing</p>
            <p class="text-sm font-black text-slate-800">{{ label }}</p>
          </div>
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" [disabled]="!canGoForward" (click)="nextMonth()" title="Go to the month after this one (right arrow key). Save or discard your changes first." aria-label="Next month">→</button>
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
            <button type="button" class="rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100" (click)="discardChanges()" title="Throws away the changes you have made to this month and puts back the last saved version.">Discard</button>
            <button type="button" class="rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50" [disabled]="saveState === 'saving'" (click)="saveMonth()" title="Saves this month and carries its totals into the next one. Pressing Enter does the same.">Save month</button>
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
              <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addIncome()" title="Adds an income box you can name yourself — a bonus, a refund, a second job. It counts toward Total income, and can be pointed at one of the totals on the right.">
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
                      <button type="button" class="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label" [attr.title]="'Removes the ' + entry.label + ' income box from this month'">×</button>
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
              <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addAccount()" title="Adds another account — a joint account, a credit card, cash. You can then rename it, pick its type, and drag expenses into it.">
                <span class="text-base leading-none">+</span> Account
              </button>
            </div>

            <div class="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(300px,1fr))]" (dragover)="overAccountsGrid($event)" (drop)="dropOnAccountsGrid($event)">
              @for (account of state.accounts; track account.id) {
                <article #accountBox class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" [class]="accountBoxClass(account)" [attr.aria-label]="account.name + ' account'" (dragover)="overAccountBox($event, account)" (drop)="dropOnAccountBox($event, account)">
                  <div class="mb-2 flex items-center gap-2">
                    @if (state.accounts.length > 1) {
                      <button type="button" draggable="true" class="h-7 w-4 shrink-0 cursor-grab text-sm leading-none text-slate-300 hover:text-slate-600 focus:text-slate-600 focus:outline-none" (dragstart)="startAccountDrag($event, account, accountBox)" (dragend)="endAccountDrag()" (keydown)="onAccountHandleKey($event, account)" [attr.aria-label]="'Move ' + account.name" [attr.title]="accountDragHint(account)">⠿</button>
                    }
                    <input class="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 text-sm font-black text-slate-900 outline-none hover:border-slate-200 focus:border-indigo-400" [(ngModel)]="account.name" (ngModelChange)="markChanged()" [attr.aria-label]="'Account name'" />
                    <select class="h-7 rounded-lg border border-slate-200 bg-white px-1 text-[11px] font-semibold text-slate-600" [(ngModel)]="account.kind" (ngModelChange)="markChanged()" aria-label="Account type">
                      @for (k of kinds; track k.value) { <option [ngValue]="k.value">{{ k.label }}</option> }
                    </select>
                    @if (state.accounts.length > 1) {
                      <button type="button" class="h-7 w-7 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeAccount(account.id)" [attr.aria-label]="'Remove ' + account.name" [attr.title]="removeAccountHint(account)">×</button>
                    }
                  </div>

                  @if (state.accounts.length > 1) {
                    <label class="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Funded from
                      <select class="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-slate-600" [ngModel]="account.fundedBy" (ngModelChange)="setFunding(account, $event)" title="Pick any other account to fund this one from. Its Money in then shows Deposit, where you type how much moves across each month; that figure counts as an expense of the account funding it. The only choice missing is one that would make a loop." aria-label="Funded from">
                        <option [ngValue]="null">Its own income</option>
                        @for (o of fundingOptions(account); track o.id) { <option [ngValue]="o.id">{{ o.name }}</option> }
                      </select>
                    </label>
                  }

                  @if (showsMoneyIn(account)) {
                    <div class="mb-2">
                      <p class="mb-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">Money in</p>
                      <div class="space-y-1.5">
                        @if (transferEntryFor(account); as transfer) {
                          <div class="flex h-10 items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 focus-within:ring-2 focus-within:ring-indigo-100" [attr.title]="moveToHereHint(account)">
                            <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-indigo-700">Deposit</span>
                            <span class="text-sm font-bold text-indigo-400">£</span>
                            <input class="w-20 border-0 bg-transparent text-right text-base font-black text-indigo-900 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="transfer.amount" (ngModelChange)="markChanged()" [attr.aria-label]="'Deposit into ' + account.name" data-testid="transfer-in" />
                          </div>
                        }
                        <!-- No new line can be added any more (see takesDeposits), but one already
                             here stays fully visible and editable — including its × — so real,
                             already-typed money is never hidden or stranded. -->
                        @for (entry of entriesFor(account.id, 'deposit'); track entry.key) {
                          <div class="flex h-10 items-center gap-1.5 rounded-xl border border-dashed border-emerald-300 bg-emerald-50/50 px-2 focus-within:ring-2 focus-within:ring-emerald-100" [attr.title]="legacyDepositHint(account)">
                            <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-emerald-800 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Money in field name" />
                            <span class="text-sm font-bold text-slate-400">£</span>
                            <input class="w-20 border-0 bg-transparent text-right text-base font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                            <button type="button" class="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label" [attr.title]="'Removes the ' + entry.label + ' money-in line from this month'">×</button>
                          </div>
                        }
                      </div>
                    </div>
                  }

                  <div class="mb-2">
                    <div class="mb-1 flex items-center justify-between">
                      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Money out</p>
                      <button type="button" class="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="addEntry(account.id, 'expense')" [attr.title]="'Adds an expense line to ' + account.name + ' that you can name yourself. It can also be given its own pot in Monthly total pots with Create a pot.'">+ Expense</button>
                    </div>
                    <div class="space-y-1.5 rounded-xl" [class]="dropList === account.id ? 'outline-dashed outline-2 outline-offset-2 outline-indigo-300' : ''" (dragover)="overAccount($event, account.id)" (drop)="dropOnAccount($event, account.id)">
                      @for (entry of entriesFor(account.id, 'expense'); track entry.key) {
                        <div #box class="flex h-10 items-center gap-1.5 rounded-xl border px-2 focus-within:ring-2 focus-within:ring-indigo-100" [class]="expenseClass(entry)" (dragover)="overEntry($event, entry)" (drop)="dropOnEntry($event, account.id, entry)">
                          <button type="button" draggable="true" class="h-7 w-4 shrink-0 cursor-grab text-sm leading-none text-slate-300 hover:text-slate-600 focus:text-slate-600 focus:outline-none" (dragstart)="startDrag($event, entry, box)" (dragend)="endDrag()" (keydown)="onHandleKey($event, entry, account)" [attr.aria-label]="'Move ' + entry.label" [attr.title]="dragHint(entry)">⠿</button>
                          @if (entry.isCustom) {
                            <input class="min-w-0 flex-1 border-0 bg-transparent text-[11px] font-bold uppercase tracking-wider text-indigo-700 outline-none" [(ngModel)]="entry.label" (ngModelChange)="markChanged()" aria-label="Custom field name" />
                          } @else {
                            <span class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider" [class]="expenseLabelClass(entry)">{{ entry.label }}</span>
                          }
                          <span class="text-sm font-bold text-slate-400">£</span>
                          <input class="w-20 border-0 bg-transparent text-right text-base font-black text-slate-950 outline-none" type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="entry.amount" (ngModelChange)="markChanged()" [attr.aria-label]="entry.label + ' amount'" />
                          @if (entry.isCustom) {
                            <button type="button" class="h-6 shrink-0 rounded-md px-1.5 text-[10px] font-bold" [class]="isAccumulating(entry) ? 'bg-indigo-600 text-white' : 'text-indigo-700 hover:bg-indigo-50'" [disabled]="isAccumulating(entry)" (click)="accumulate(entry)" [attr.aria-label]="(isAccumulating(entry) ? entry.label + ' already has a pot' : 'Create a pot for ' + entry.label) + ' in Monthly total pots'" [attr.title]="isAccumulating(entry) ? entry.label + ' already has its own pot in Monthly total pots, carrying forward each month. Remove it there to stop.' : 'Gives ' + entry.label + ' its own pot in Monthly total pots, which this expense adds to every month, carrying forward like Savings does.'">{{ isAccumulating(entry) ? 'In a pot' : 'Create a pot' }}</button>
                          }
                          <button type="button" class="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeEntry(entry.key, entry.kind)" [attr.aria-label]="'Remove ' + entry.label" [attr.title]="'Removes the ' + entry.label + ' line from this month'">×</button>
                        </div>
                      } @empty {
                        <p class="px-1 text-[11px] text-slate-400">Nothing yet</p>
                      }
                    </div>
                  </div>

                  <dl class="mt-2 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2 text-center">
                    <div [attr.title]="inOfHint(account)"><dt class="text-[10px] font-bold uppercase text-slate-400">In</dt><dd class="text-sm font-black text-emerald-700" data-testid="account-in">{{ money(inOf(account.id)) }}</dd></div>
                    <div [attr.title]="outOfHint(account)"><dt class="text-[10px] font-bold uppercase text-slate-400">Out</dt><dd class="text-sm font-black text-slate-900" data-testid="account-out">{{ money(accountTotals(account.id).outgoingPence) }}</dd></div>
                    <div title="In minus Out."><dt class="text-[10px] font-bold uppercase text-slate-400">Remaining</dt><dd class="text-sm font-black" [class]="remainingOf(account.id) < 0 ? 'text-rose-600' : 'text-slate-900'" data-testid="account-remaining">{{ money(remainingOf(account.id)) }}</dd></div>
                  </dl>
                </article>
              }
            </div>
          </section>
        </div>

        <aside class="lg:sticky lg:top-4">
          <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="Monthly total pots">
            <div class="border-b border-slate-200 px-4 py-3"><p class="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Monthly total pots</p></div>
            <dl class="divide-y divide-slate-100 px-4">
              <div class="flex items-center justify-between py-3" title="Every income box, across every account."><dt class="text-xs font-semibold text-slate-500">Total income</dt><dd class="text-lg font-black text-slate-950">{{ money(totals.incomePence) }}</dd></div>
              <div class="flex items-center justify-between py-3" title="Every expense line, across every account, plus any income earmarked for a total — that counts once in and once back out. Money moved between your own accounts with Deposit is never in this figure; see In, Out and Remaining on the accounts above."><dt class="text-xs font-semibold text-slate-500">Total outgoing</dt><dd class="text-lg font-black text-slate-950">{{ money(totals.outgoingPence) }}</dd></div>

              @for (b of state.balances; track b.key) {
                <div class="py-3" [class]="isCustomPot(b) ? 'border-l-2 border-indigo-200 pl-2 -ml-2' : ''">
                  <div class="flex items-center justify-between gap-1">
                    <dt class="text-xs font-semibold text-slate-500" [attr.title]="totalHint(b)">{{ totalLabel(b) }}</dt>
                    <div class="flex items-center gap-1">
                      <button type="button" class="rounded-md px-2 py-1 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="beginEdit(b, 'base')" title="Type the amount this total starts the month at. It stays as you typed it.">Edit start</button>
                      @if (isCustomPot(b)) {
                        <button type="button" class="h-5 w-5 shrink-0 rounded-md text-sm leading-none text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeTotal(b)" [attr.aria-label]="'Remove ' + b.label + ' total'" [attr.title]="'Deletes ' + b.label + ' from Monthly total pots for good, and stops the expense feeding it from accumulating. The expense itself stays.'">×</button>
                      }
                    </div>
                  </div>
                  <dd class="mt-1 text-right text-lg font-black" [class]="totalColour(b)">
                    @if (!isEditing(b, 'base')) {
                      {{ money(finalOf(b)) }}
                    } @else {
                      <span class="mr-1 text-sm">£</span>
                      <input class="w-24 border-b border-slate-300 bg-transparent text-right text-lg font-black outline-none" type="number" step="0.01" [(ngModel)]="draft" (keyup.enter)="saveEdit(b)" (keyup.escape)="cancelEdit()" [attr.aria-label]="'New starting ' + totalLabel(b)" />
                      <button type="button" class="ml-2 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-bold text-white" (click)="saveEdit(b)" title="Uses this as the amount the total starts the month at. Pressing Enter in the box does the same.">Save</button>
                      <button type="button" class="ml-1 h-6 w-6 rounded-md text-sm text-slate-400 hover:bg-slate-100" (click)="cancelEdit()" aria-label="Cancel edit" title="Leaves the starting amount as it was (Esc)">×</button>
                    }
                  </dd>
                  <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-400" data-testid="starts-at">
                    Previous month {{ money(startOf(b)) }}
                    @if (b.baseManual) {
                      · set by you
                      <button type="button" class="font-bold text-indigo-600 hover:underline" (click)="useCarriedForward(b)" title="Go back to starting from last month's total">use last month's total</button>
                    }
                  </p>

                  <!-- What this month's money-in lines, or an accumulating expense, added to the total -->
                  @if ((isDepositTotal(b) || isCustomPot(b)) && addedOf(b) !== 0) {
                    <p class="mt-0.5 text-right text-[10px] font-semibold text-emerald-700" data-testid="deposit-added">{{ money(addedOf(b)) }} in this month</p>
                  }

                  <!-- What a payment actually took off, once the month's interest is covered -->
                  @if (interestOf(b) > 0) {
                    <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-500" data-testid="interest-split">
                      <span class="text-amber-700">interest {{ money(interestOf(b)) }}</span>
                      ·
                      <span [class]="capitalOf(b) > 0 ? 'text-emerald-700' : 'text-rose-600'">{{ money(capitalOf(b)) }} off</span>
                      of {{ money(paidOf(b)) }} paid
                    </p>
                  }

                  @if (chargesInterest(b)) {
                  <p class="mt-0.5 text-right text-[10px] font-semibold text-slate-400">
                    @if (!isEditing(b, 'rate')) {
                      <button type="button" class="hover:underline" [class]="b.annualRate > 0 ? 'text-indigo-600' : 'text-slate-400'" (click)="beginEdit(b, 'rate')" [attr.title]="rateHint(b)">
                        @if (b.annualRate > 0) { {{ b.annualRate }}% a year } @else { add an interest rate }
                      </button>
                    } @else {
                      <input class="w-16 border-b border-slate-300 bg-transparent text-right font-black outline-none" type="number" min="0" max="100" step="0.01" [(ngModel)]="draft" (keyup.enter)="saveEdit(b)" (keyup.escape)="cancelEdit()" [attr.aria-label]="totalLabel(b) + ' interest rate, percent a year'" />% a year
                      <button type="button" class="ml-1 rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white" (click)="saveEdit(b)" title="Use this rate. Each month's interest is the amount owed times a twelfth of it, and only what a payment leaves over comes off the debt.">Save</button>
                      <button type="button" class="ml-1 text-sm text-slate-400 hover:text-slate-700" (click)="cancelEdit()" aria-label="Cancel rate edit" title="Leave the rate as it was (Esc)">×</button>
                    }
                  </p>
                  }
                </div>
              }
            </dl>

            <div class="px-4 py-4 text-white" [class]="totals.remainingPence < 0 ? 'bg-rose-700' : 'bg-emerald-600'" aria-label="Pocket money remaining">
              <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-white/70">Pocket money remaining</p>
              <p class="mt-1 text-3xl font-black tracking-tight">{{ money(totals.remainingPence) }}</p>
              <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-black/20"><div class="h-full rounded-full bg-white" [style.width.%]="remainingPercentage"></div></div>
            </div>
          </section>
        </aside>
      </div>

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
  /** The total being typed into, and whether it is its starting amount or its interest rate. */
  protected editing: { key: Balance['key']; field: EditField } | null = null;
  protected draft = 0;

  protected infoOpen = false;
  protected overviewOpen = false;
  protected overviewColumns: OverviewColumn[] = [];
  protected overviewRows: OverviewRow[] = [];
  /** First of the six months on show in the overview. */
  private overviewStart = '';

  /** The expense being dragged, and where it would land: before a line, or last in an account. */
  private draggingKey: string | null = null;
  private dropBefore: string | null = null;
  protected dropList: string | null = null;

  /** The account being dragged, and which other account it would land before (null: last). */
  private draggingAccountId: string | null = null;
  protected accountDropBefore: string | null = null;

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
    // An account's own total appears and goes with its money-in lines, and is named after
    // the account, so it is brought into step here: every path that can add a line, remove an
    // account or rename one passes through a change-detection pass before the page is read again.
    // An account's "Deposit" line (a transfer in, not a real expense) is kept in step the same way.
    syncDepositBalances(this.state);
    syncTransferEntries(this.state);
    syncCustomPotBalances(this.state);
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

  /** Every amount on the page goes through here, so they all read the same way. */
  protected money(pence: number): string {
    return formatMoney(pence);
  }

  /** What reached the account: what was paid into it, plus any top-up it was sent. */
  protected inOf(id: string): number {
    const t = this.accountTotals(id);
    return t.incomePence + t.transferInPence;
  }

  /** What is left in the account once its own expenses are out: In minus Out. */
  protected remainingOf(id: string): number {
    return this.inOf(id) - this.accountTotals(id).outgoingPence;
  }

  /** The accounts funded directly from this one (not grandchildren): who its Out is shared with. */
  private fundedAccounts(account: Account): Account[] {
    return this.state.accounts.filter((a) => a.fundedBy === account.id);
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
    if (!account.fundedBy) return `Every income box paid into ${account.name} this month.`;
    const moved = `the ${this.money(t.transferInPence)} typed into Deposit, from ${this.accountName(account.fundedBy)}`;
    return t.incomePence === 0
      ? `In is just ${moved}.`
      : `${this.money(t.incomePence)} paid straight into ${account.name}, plus ${moved}.`;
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
    const children = this.fundedAccounts(account).filter((c) => !DEPOSIT_ACCOUNT_KINDS.has(c.kind));
    const sentOut = children.reduce((sum, c) => sum + this.accountTotals(c.id).transferInPence, 0);
    if (sentOut === 0) return `Every expense line on ${account.name} this month.`;
    const names = MonthWorkspaceComponent.listNames(children.map((c) => c.name));
    return `${this.money(t.outgoingPence - sentOut)} of ${account.name}'s own expenses, plus the ${this.money(sentOut)} moved to ${names} via Deposit.`;
  }

  /**
   * A savings or investments account's own total is now fed by its Deposit line instead (see
   * `linkedBalance` in month-calc.ts) — no new money-in line can be added to one any more, which is
   * the only thing this still decides; an older line it already held keeps working regardless.
   */
  protected takesDeposits(account: Account): boolean {
    return DEPOSIT_ACCOUNT_KINDS.has(account.kind);
  }

  /** Lines already here are shown whatever the account's type now is, so none can go missing. */
  protected hasDeposits(account: Account): boolean {
    return this.state.entries.some((e) => e.kind === 'deposit' && e.accountId === account.id);
  }

  /** There is a Deposit line to show, or a money-in line this account already holds. */
  protected showsMoneyIn(account: Account): boolean {
    return account.fundedBy !== null || this.hasDeposits(account);
  }

  /**
   * An older money-in line, from before this account could no longer add one. It still feeds the
   * account's total exactly as it always did — but if the account also has a Deposit line now,
   * both add to the very same total, so leaving both non-zero adds the two together.
   */
  protected legacyDepositHint(account: Account): string {
    const base = `An older money-in line; it still adds to ${account.name} total on the right.`;
    return account.fundedBy !== null
      ? `${base} ${account.name} also has a Deposit line now — if both carry an amount this month, both are added in, so clear whichever one you do not mean to use.`
      : base;
  }

  /**
   * The one "Deposit" line a funded account has — kept in step by `syncTransferEntries`, so
   * this always finds one while `account.fundedBy` is set, which is the only time it is rendered.
   */
  protected transferEntryFor(account: Account): Entry | undefined {
    return this.state.entries.find((e) => e.kind === 'transfer' && e.accountId === account.id);
  }

  protected accountName(id: string): string {
    return this.state.accounts.find((a) => a.id === id)?.name ?? '';
  }

  protected moveToHereHint(account: Account): string {
    const funder = this.accountName(account.fundedBy ?? '');
    const base = `How much moves into ${account.name} from ${funder} this month — typed here, not worked out for you. It arrives here as In.`;
    // On a savings or investments account this is a split of money the funder has already spent
    // once, as a real expense line (Savings, say) — so it is not counted as a second expense of
    // the funder, the same reason a money-in line never was.
    return this.takesDeposits(account)
      ? `${base} It is not also counted as an expense of ${funder}: that money left ${funder} once already, as whichever expense line paid it out, so counting it again here would take it off twice.`
      : `${base} It counts as an expense of ${funder} too, so the two stay in step with whatever figure you choose.`;
  }

  /**
   * Every other account may fund this one, chains included — the transfer each link needs is its
   * own outgoings plus whatever it passes on. Only a choice that would make a loop is left out,
   * because then no account's transfer could be worked out at all.
   */
  protected fundingOptions(account: Account): Account[] {
    return fundingSources(this.state.accounts, account);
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

  private static readonly TOTALS: Record<BuiltInBalanceKey, { long: string; short: string; colour: string }> = {
    savings: { long: 'Savings total', short: 'Savings', colour: 'text-emerald-700' },
    tax_saved: { long: 'Tax saved total', short: 'Tax saved', colour: 'text-amber-700' },
    holidays: { long: 'Holidays total', short: 'Holidays', colour: 'text-violet-700' },
    credit_card: { long: 'Credit card remaining', short: 'Credit card', colour: 'text-rose-600' },
    mortgage: { long: 'Mortgage remaining', short: 'Mortgage', colour: 'text-sky-700' },
  };

  /** A total one account's money-in lines build up, rather than one of the built-ins. */
  protected isDepositTotal(b: Balance): boolean {
    return isDepositBalance(b.key);
  }

  /** A total one expense built for itself with "Create a pot". */
  protected isCustomPot(b: Balance): boolean {
    return isCustomPotBalance(b.key);
  }

  /**
   * How a total is presented. The built-ins are fixed; an account's own total, or a pot an
   * expense made for itself, is named after whatever the user called that account or expense.
   */
  private names(b: Balance): { long: string; short: string; colour: string } {
    if (this.isDepositTotal(b)) return { long: `${b.label} total`, short: b.label, colour: 'text-emerald-700' };
    if (this.isCustomPot(b)) return { long: `${b.label} total`, short: b.label, colour: 'text-indigo-700' };
    return MonthWorkspaceComponent.TOTALS[b.key as BuiltInBalanceKey];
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

  protected totalHint(b: Balance): string {
    if (this.isCustomPot(b)) {
      return `Everything ${b.label} has added, this month's on top of what it carried in. Started with "Create a pot" on an expense; remove it with the × above to stop and delete this total.`;
    }
    if (!this.isDepositTotal(b)) return '';
    const account = this.depositAccount(b);
    const running = `Everything that has gone into ${b.label}, this month's on top of what it carried in.`;
    if (!account || !this.takesDeposits(account)) {
      // A legacy case: the account no longer takes a Deposit line (its kind changed since, or it
      // holds this total only because it still carries a figure), so whatever feeds it is an
      // older money-in line it held onto. That money was counted once, elsewhere, when it left
      // wherever it came from; the line only records where it then went.
      return `${running} An older money-in line on ${b.label} records where money already counted elsewhere then went; it takes nothing off the month a second time.`;
    }
    return account.fundedBy
      ? `${running} It is fed by the Deposit figure on ${b.label}, moved in from ${this.accountName(account.fundedBy)}.`
      : `${running} Nothing feeds it this month: fund ${b.label} from another account to give it a Deposit line, or type a new starting figure with Edit start.`;
  }

  /** What this month added to an account's own total — its Deposit figure, or an older line. */
  protected addedOf(b: Balance): number {
    return this.totals.balancesDeltaPence[b.key] ?? 0;
  }

  /**
   * The built-in totals a line may be pointed at. An account's own total is left out: it is fed
   * by the money-in lines paid into that account and nothing else, and an expense or income box
   * pointed at it would be real money moving, not a split of what was already saved. A pot an
   * expense made for itself is left out too: it belongs to that one expense, not to pick from a
   * dropdown on another line.
   */
  protected get builtInBalances(): Balance[] {
    return this.state.balances.filter((b) => !this.isDepositTotal(b) && !this.isCustomPot(b));
  }

  /** Whether this expense already has a pot of its own in Monthly total pots. */
  protected isAccumulating(entry: Entry): boolean {
    return entry.countsToward === customPotKey(entry.key);
  }

  /**
   * Gives a custom expense its own pot in Monthly total pots, named after it and carrying forward
   * each month like Savings does. Its key is tied to the expense for good, so if the expense's pot
   * was deleted from Monthly total pots and the button clicked again, a fresh one starts at zero.
   */
  protected accumulate(entry: Entry): void {
    if (this.isAccumulating(entry)) return;
    const key = customPotKey(entry.key);
    if (!this.state.balances.some((b) => b.key === key)) {
      this.state.balances.push({ key, label: entry.label, base: 0, baseManual: false, annualRate: 0 });
    }
    entry.countsToward = key;
    entry.countsTowardDirection = null;
    this.markChanged();
  }

  /** Deletes a pot an expense made for itself, for good. The expense itself is left alone. */
  protected removeTotal(b: Balance): void {
    if (!this.isCustomPot(b)) return;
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
      ...this.builtInBalances.flatMap((b) => [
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
    entry.countsToward = (key || null) as BuiltInBalanceKey | null;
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
    // Custom expenses and money-in lines die with their account; so does its own "Deposit"
    // line, which has no meaning anywhere else. Income and built-in lines move to the first
    // account instead.
    this.state.entries = this.state.entries.filter(
      (e) => !(e.accountId === id && ((e.isCustom && e.kind !== 'income') || e.kind === 'transfer')),
    );
    for (const e of this.state.entries) if (e.accountId === id) e.accountId = fallback;
    for (const a of remaining) if (a.fundedBy === id) a.fundedBy = null;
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
    const dragging = this.draggingAccountId === account.id ? ' opacity-40' : '';
    const landing = this.accountDropBefore === account.id ? ' ring-2 ring-indigo-400' : '';
    return dragging + landing;
  }

  protected accountDragHint(account: Account): string {
    return `Drag ${account.name} by this handle to reorder it among the other accounts. With the keyboard: Alt + ← or → moves it left or right.`;
  }

  /** Only the handle is draggable, so the name box still selects text as usual. */
  protected startAccountDrag(event: DragEvent, account: Account, box: HTMLElement): void {
    this.draggingAccountId = account.id;
    const data = event.dataTransfer;
    if (!data) return;
    data.effectAllowed = 'move';
    data.setData('text/plain', account.name);
    data.setDragImage(box, 16, box.offsetHeight / 2);
  }

  protected endAccountDrag(): void {
    this.draggingAccountId = null;
    this.accountDropBefore = null;
  }

  /** Over an account box: the dragged one would take its place, pushing it along. */
  protected overAccountBox(event: DragEvent, account: Account): void {
    if (!this.draggingAccountId) return;
    event.preventDefault();
    event.stopPropagation(); // the grid below would otherwise claim the drop as "last"
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.accountDropBefore = account.id;
  }

  protected dropOnAccountBox(event: DragEvent, account: Account): void {
    if (!this.draggingAccountId) return;
    event.preventDefault();
    event.stopPropagation();
    this.moveAccountTo(this.draggingAccountId, account.id);
  }

  /** Anywhere else in the accounts grid: the dragged account goes last. */
  protected overAccountsGrid(event: DragEvent): void {
    if (!this.draggingAccountId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.accountDropBefore = null;
  }

  protected dropOnAccountsGrid(event: DragEvent): void {
    if (!this.draggingAccountId) return;
    event.preventDefault();
    this.moveAccountTo(this.draggingAccountId, null);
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
  // 'transfer' is system-managed by `syncTransferEntries`, one per funded account; 'deposit' can
  // no longer be added at all (an older line survives, but nothing creates a new one any more).
  // Both stay here so this record can still be exhaustive over EntryKind.
  private static readonly NEW_LABELS: Record<EntryKind, string> = {
    income: 'Extra income',
    expense: 'Custom expense',
    deposit: 'Money in',
    transfer: 'Deposit',
  };

  protected addEntry(accountId: string, kind: EntryKind): void {
    this.state.entries.push({
      kind,
      key: customKey(),
      label: MonthWorkspaceComponent.NEW_LABELS[kind],
      amount: 0,
      accountId,
      isCustom: true,
      // A money-in line names no total: the Savings expense already moved this money, and
      // pointing the split at a pot as well would count the same money twice.
      countsToward: null,
      countsTowardDirection: null,
    });
    this.markChanged();
  }

  protected removeEntry(key: string, kind: EntryKind): void {
    this.state.entries = this.state.entries.filter((e) => !(e.key === key && e.kind === kind));
    this.markChanged();
  }

  // ---- expense boxes: colours and dragging ---------------------------------------------------
  /** Savings is pale green and the credit card pale red, matching the totals they feed. */
  protected expenseClass(entry: Entry): string {
    const tint = entry.isCustom
      ? 'border-dashed border-indigo-300 bg-indigo-50/30'
      : entry.key === 'savings'
        ? 'border-emerald-200 bg-emerald-50'
        : entry.key === 'credit_card'
          ? 'border-rose-200 bg-rose-50'
          : 'border-slate-200';
    const dragging = this.draggingKey === entry.key ? ' opacity-40' : '';
    const landing = this.dropBefore === entry.key ? ' ring-2 ring-indigo-400' : '';
    return tint + dragging + landing;
  }

  protected expenseLabelClass(entry: Entry): string {
    if (entry.key === 'savings') return 'text-emerald-700';
    if (entry.key === 'credit_card') return 'text-rose-700';
    return 'text-slate-500';
  }

  protected dragHint(entry: Entry): string {
    return `Drag ${entry.label} by this handle to reorder it or drop it into another account. With the keyboard: Alt + ↑ or ↓ reorders it, Alt + ← or → moves it to the account beside this one.`;
  }

  /**
   * Only the handle is draggable, so the amount and name boxes still select text as usual. The drag
   * image is the whole line rather than the handle alone.
   */
  protected startDrag(event: DragEvent, entry: Entry, box: HTMLElement): void {
    this.draggingKey = entry.key;
    const data = event.dataTransfer;
    if (!data) return;
    data.effectAllowed = 'move';
    data.setData('text/plain', entry.label);
    data.setDragImage(box, 16, box.offsetHeight / 2);
  }

  protected endDrag(): void {
    this.draggingKey = null;
    this.dropBefore = null;
    this.dropList = null;
  }

  /** Over a line: the dragged one would take its place, pushing it down. */
  protected overEntry(event: DragEvent, entry: Entry): void {
    if (!this.draggingKey) return;
    event.preventDefault();
    event.stopPropagation(); // the account below would otherwise claim the drop as "last"
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropBefore = entry.key;
    this.dropList = null;
  }

  protected dropOnEntry(event: DragEvent, accountId: string, entry: Entry): void {
    if (!this.draggingKey) return;
    event.preventDefault();
    event.stopPropagation();
    this.moveTo(this.draggingKey, accountId, entry.key);
  }

  /** Anywhere else in an account's "Money out" list: the dragged line goes last. */
  protected overAccount(event: DragEvent, accountId: string): void {
    if (!this.draggingKey) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropList = accountId;
    this.dropBefore = null;
  }

  protected dropOnAccount(event: DragEvent, accountId: string): void {
    if (!this.draggingKey) return;
    event.preventDefault();
    this.moveTo(this.draggingKey, accountId, null);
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

  /**
   * Empties every amount on the month, income and expenses alike. The totals are left where the
   * month started — what this month had added to them comes off again, and they keep the figure
   * carried in from last month rather than being wiped.
   */
  protected clearAll(): void {
    clearAmounts(this.state);
    this.editing = null;
    this.markChanged();
    this.saveMessage =
      'Cleared every income and expense amount. The totals are back to what this month started at. Press Save month to keep it, or Discard to undo.';
  }

  protected startOf(b: Balance): number {
    return toSignedPence(b.base);
  }

  /** Both figures on a total are typed into the same box, one at a time: which one is open. */
  protected isEditing(b: Balance, field: EditField): boolean {
    return this.editing?.key === b.key && this.editing.field === field;
  }

  protected beginEdit(b: Balance, field: EditField): void {
    this.draft = field === 'base' ? b.base : b.annualRate;
    this.editing = { key: b.key, field };
  }

  /**
   * What you type is kept as typed. A starting amount is this month's source of truth: the expenses
   * entered this month then move it (card payments reduce it, Tax and Savings add to theirs). A
   * rate is held to a sane 0–100% a year.
   */
  protected saveEdit(b: Balance): void {
    if (this.editing?.field === 'rate') {
      const rate = Number(this.draft);
      b.annualRate = Number.isFinite(rate) && rate > 0 ? Math.min(rate, 100) : 0;
    } else {
      b.base = toSignedPence(this.draft) / 100;
      b.baseManual = true;
    }
    this.editing = null;
    this.markChanged();
  }

  protected cancelEdit(): void {
    this.editing = null;
  }

  // ---- interest ------------------------------------------------------------------------------
  /** Only a mortgage splits a payment into interest and capital; the rest take one in full. */
  protected chargesInterest(b: Balance): boolean {
    return INTEREST_BEARING.has(b.key);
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
    const monthly = this.money(monthlyInterestPence(b));
    return b.annualRate > 0
      ? `${b.annualRate}% a year on ${this.totalLabel(b)}, which is ${monthly} of interest this month on what it starts at. A payment covers that first, and only the rest comes off the debt. Click to change it.`
      : `Give ${this.totalLabel(b)} the interest rate it charges, and a payment will come off it by what is left once the month's interest is covered — the capital. Leave it at 0 and the whole payment comes off.`;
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

  /** Left and right step through the months — unless a dialog is open, or Alt is moving an expense. */
  @HostListener('window:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (this.dialogOpen || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.target as HTMLElement | null)?.matches('input, select, textarea, [contenteditable="true"]')) return;
    if (event.key === 'ArrowLeft') this.previousMonth();
    if (event.key === 'ArrowRight') this.nextMonth();
  }

  protected get dialogOpen(): boolean {
    return this.overviewOpen || this.infoOpen;
  }

  // ---- six months overview -------------------------------------------------------------------
  /** Opens on the five months before the one on screen, with it last. */
  protected openOverview(): void {
    this.overviewStart = shiftMonth(this.currentKey, -5);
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
    this.editing = null;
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

    let message = 'Saved locally. Sign in to keep it.';
    if (this.api.signedIn) {
      try {
        const result = await this.api.saveMonth(buildMonthPayload(state));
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
      // Balances carry forward, and so does plain income, but no amount that moved a total does:
      // an expense, or an income box pointed at a pot, is this month's own. Its movement is
      // already inside the balance carried across, so bringing the amount over would apply it
      // twice. "Copy from previous month" is the explicit way to carry figures over.
      this.carryBalances(next, totals, this.snapshots.get(nextKey));
      for (const e of next.entries) if (!carriesToNextMonth(e)) e.amount = 0;
      this.snapshots.set(nextKey, next);
    }

    // Nothing else is touched. A month that already exists is its own: the lines it holds, and the
    // ones the user has added to it, are not replaced by the month being saved here. Only a month
    // that does not exist yet is built from this one, just above, and "Copy from previous month"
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
