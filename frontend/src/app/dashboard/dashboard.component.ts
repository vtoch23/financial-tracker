import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';

interface AmountEntry {
  id: number;
  name: string;
  amount: number;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <main class="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <header class="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p class="mb-1 text-xs font-bold uppercase tracking-[0.22em] text-indigo-600">Monthly workspace</p>
          <h1 class="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">My budget</h1>
        </div>

        <label class="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm">
          <span class="text-xs font-semibold uppercase tracking-wider text-slate-400">Month</span>
          <select
            class="border-0 bg-transparent py-1 text-sm font-bold text-slate-800 outline-none"
            [(ngModel)]="selectedMonth"
          >
            <option>November 2026</option>
            <option>October 2026</option>
            <option>September 2026</option>
          </select>
        </label>
      </header>

      <section class="mb-8" aria-labelledby="income-heading">
        <div class="mb-3 flex items-center justify-between">
          <div>
            <p class="text-sm font-semibold text-slate-500">Monthly inflow</p>
            <h2 id="income-heading" class="text-xl font-bold text-slate-950">Income</h2>
          </div>
          <button
            type="button"
            class="flex h-11 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white shadow-lg shadow-indigo-200 transition hover:bg-indigo-700"
            (click)="addIncome()"
          >
            <span class="text-xl leading-none">+</span>
            <span class="hidden sm:inline">Additional income</span>
          </button>
        </div>

        <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <article class="income-card relative overflow-hidden rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm md:col-span-2 xl:col-span-2">
            <div class="absolute right-0 top-0 h-24 w-24 rounded-bl-full bg-indigo-50"></div>
            <div class="relative">
              <div class="mb-8 flex items-center justify-between">
                <div class="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-xl text-white">£</div>
                <span class="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">Primary</span>
              </div>
              <label class="block text-sm font-bold text-slate-700" for="primary-income">Main income</label>
              <div class="mt-2 flex items-baseline border-b-2 border-slate-200 pb-2 focus-within:border-indigo-600">
                <span class="mr-2 text-2xl font-bold text-slate-400">£</span>
                <input
                  id="primary-income"
                  class="min-w-0 flex-1 bg-transparent text-4xl font-black tracking-tight text-slate-950 outline-none"
                  type="number"
                  min="0"
                  [(ngModel)]="primaryIncome"
                  aria-label="Main income amount"
                />
              </div>
            </div>
          </article>

          <article
            *ngFor="let income of additionalIncome; let i = index"
            class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div class="mb-5 flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-wider text-slate-400">Extra {{ i + 1 }}</span>
              <button
                type="button"
                class="flex h-8 w-8 items-center justify-center rounded-lg text-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                (click)="removeIncome(income.id)"
                [attr.aria-label]="'Remove ' + income.name"
              >×</button>
            </div>
            <input
              class="mb-3 w-full border-0 border-b border-slate-200 pb-2 text-sm font-bold text-slate-700 outline-none focus:border-indigo-500"
              [(ngModel)]="income.name"
              [attr.aria-label]="'Additional income name ' + (i + 1)"
            />
            <div class="flex items-baseline">
              <span class="mr-1 text-xl font-bold text-slate-400">£</span>
              <input
                class="min-w-0 flex-1 border-0 bg-transparent text-3xl font-black text-slate-950 outline-none"
                type="number"
                min="0"
                [(ngModel)]="income.amount"
                [attr.aria-label]="income.name + ' amount'"
              />
            </div>
          </article>
        </div>
      </section>

      <section aria-labelledby="outgoing-heading">
        <div class="mb-3 flex items-end justify-between">
          <div>
            <p class="text-sm font-semibold text-slate-500">Monthly allocation</p>
            <h2 id="outgoing-heading" class="text-xl font-bold text-slate-950">Outgoings</h2>
          </div>
          <button
            type="button"
            class="flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 shadow-sm transition hover:border-indigo-300 hover:text-indigo-700"
            (click)="addCustomEntry()"
          >
            <span class="text-xl leading-none">+</span>
            <span>Custom entry</span>
          </button>
        </div>

        <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <article
            *ngFor="let entry of outgoingEntries"
            class="outgoing-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
          >
            <div class="mb-5 flex items-center justify-between">
              <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-lg">{{ entryIcon(entry.name) }}</div>
              <span class="h-2 w-2 rounded-full bg-indigo-400"></span>
            </div>
            <label class="text-sm font-bold text-slate-700">{{ entry.name }}</label>
            <div class="mt-2 flex items-baseline rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-100 focus-within:ring-2 focus-within:ring-indigo-500">
              <span class="mr-1 text-lg font-bold text-slate-400">£</span>
              <input
                class="min-w-0 flex-1 border-0 bg-transparent text-2xl font-black text-slate-950 outline-none"
                type="number"
                min="0"
                [(ngModel)]="entry.amount"
                [attr.aria-label]="entry.name + ' amount'"
              />
            </div>
          </article>

          <article
            *ngFor="let entry of customEntries; let i = index"
            class="outgoing-card rounded-2xl border border-dashed border-indigo-300 bg-indigo-50/40 p-5 shadow-sm"
          >
            <div class="mb-5 flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-wider text-indigo-500">Custom {{ i + 1 }}</span>
              <button
                type="button"
                class="flex h-8 w-8 items-center justify-center rounded-lg text-lg text-slate-400 transition hover:bg-white hover:text-rose-600"
                (click)="removeCustomEntry(entry.id)"
                [attr.aria-label]="'Remove ' + entry.name"
              >×</button>
            </div>
            <input
              class="mb-3 w-full border-0 border-b border-indigo-200 bg-transparent pb-2 text-sm font-bold text-slate-700 outline-none focus:border-indigo-500"
              [(ngModel)]="entry.name"
              [attr.aria-label]="'Custom entry name ' + (i + 1)"
            />
            <div class="flex items-baseline">
              <span class="mr-1 text-lg font-bold text-indigo-400">£</span>
              <input
                class="min-w-0 flex-1 border-0 bg-transparent text-2xl font-black text-slate-950 outline-none"
                type="number"
                min="0"
                [(ngModel)]="entry.amount"
                [attr.aria-label]="entry.name + ' amount'"
              />
            </div>
          </article>

          <article class="credit-card-card rounded-2xl bg-slate-950 p-5 text-white shadow-xl sm:col-span-2">
            <div class="mb-5 flex items-start justify-between">
              <div>
                <p class="text-xs font-bold uppercase tracking-[0.18em] text-slate-400">Credit card</p>
                <p class="mt-1 text-lg font-bold">Card balance</p>
              </div>
              <span class="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-slate-200">Monthly</span>
            </div>

            <div class="grid gap-3 sm:grid-cols-3">
              <label class="rounded-xl bg-white/5 p-3">
                <span class="text-xs text-slate-400">Previous balance</span>
                <div class="mt-2 flex items-baseline">
                  <span class="text-sm text-slate-400">£</span>
                  <input
                    class="min-w-0 flex-1 bg-transparent text-xl font-bold text-white outline-none"
                    type="number"
                    min="0"
                    [(ngModel)]="previousCardBalance"
                  />
                </div>
              </label>

              <label class="rounded-xl bg-white/5 p-3">
                <span class="text-xs text-slate-400">Paid this month</span>
                <div class="mt-2 flex items-baseline">
                  <span class="text-sm text-slate-400">£</span>
                  <input
                    class="min-w-0 flex-1 bg-transparent text-xl font-bold text-white outline-none"
                    type="number"
                    min="0"
                    [(ngModel)]="currentCardPayment"
                  />
                </div>
              </label>

              <div class="rounded-xl p-3" [ngClass]="creditCardRemaining >= 0 ? 'bg-indigo-500' : 'bg-rose-500'">
                <span class="text-xs text-white/75">Remaining</span>
                <p class="mt-2 text-xl font-black">{{ creditCardRemaining < 0 ? 'Overpaid ' : '' }}{{ creditCardRemainingAbs | currency:'GBP':'symbol':'1.0-0' }}</p>
              </div>
            </div>
          </article>

          <article class="outgoing-card rounded-2xl border border-emerald-200 bg-emerald-50 p-5 shadow-sm">
            <div class="mb-5 flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-lg text-white">◎</div>
            <label class="text-sm font-bold text-slate-700" for="savings">Savings</label>
            <div class="mt-2 flex items-baseline rounded-xl bg-white/80 px-3 py-2 ring-1 ring-emerald-100">
              <span class="mr-1 text-lg font-bold text-emerald-500">£</span>
              <input
                id="savings"
                class="min-w-0 flex-1 border-0 bg-transparent text-2xl font-black text-slate-950 outline-none"
                type="number"
                min="0"
                [(ngModel)]="savingsAmount"
              />
            </div>
          </article>
        </div>
      </section>

      <section class="mt-8 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <article class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div class="mb-5 flex items-center justify-between">
            <div>
              <p class="text-sm font-semibold text-slate-500">This month</p>
              <h2 class="text-xl font-black text-slate-950">Budget summary</h2>
            </div>
            <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">Live preview</span>
          </div>

          <div class="grid gap-px overflow-hidden rounded-xl bg-slate-200 sm:grid-cols-2">
            <div class="bg-slate-50 p-4">
              <p class="text-xs font-bold uppercase tracking-wider text-slate-400">Total income</p>
              <p class="mt-2 text-2xl font-black text-slate-950">{{ totalIncome | currency:'GBP':'symbol':'1.0-0' }}</p>
            </div>
            <div class="bg-slate-50 p-4">
              <p class="text-xs font-bold uppercase tracking-wider text-slate-400">Total outgoing</p>
              <p class="mt-2 text-2xl font-black text-slate-950">{{ totalOutgoing | currency:'GBP':'symbol':'1.0-0' }}</p>
            </div>
          </div>
        </article>

        <article class="rounded-2xl bg-indigo-600 p-5 text-white shadow-xl shadow-indigo-100">
          <p class="text-sm font-semibold text-indigo-100">Pocket money remaining</p>
          <p class="mt-3 text-4xl font-black tracking-tight">{{ pocketRemaining | currency:'GBP':'symbol':'1.0-0' }}</p>
          <div class="mt-5 h-2 overflow-hidden rounded-full bg-indigo-900/30">
            <div class="h-full rounded-full bg-white" [style.width.%]="remainingPercentage"></div>
          </div>
          <p class="mt-3 text-xs text-indigo-100">After all monthly outgoing allocations</p>
        </article>
      </section>
    </main>
  `,
})
export class DashboardComponent {
  selectedMonth = 'November 2026';
  primaryIncome = 3500;
  additionalIncome: AmountEntry[] = [
    { id: 1, name: 'Side income', amount: 250 },
  ];

  outgoingEntries: AmountEntry[] = [
    { id: 11, name: 'Transport', amount: 180 },
    { id: 12, name: 'Rent', amount: 820 },
    { id: 14, name: 'Gym', amount: 32 },
    { id: 15, name: 'Groceries', amount: 260 },
    { id: 17, name: 'Netflix', amount: 18 },
  ];

  customEntries: AmountEntry[] = [
    { id: 21, name: 'Phone', amount: 38 },
  ];

  previousCardBalance = 1200;
  currentCardPayment = 300;
  savingsAmount = 350;
  private nextIncomeId = 2;
  private nextCustomId = 22;

  get additionalIncomeTotal(): number {
    return this.additionalIncome.reduce((total, entry) => total + this.safeAmount(entry.amount), 0);
  }

  get totalIncome(): number {
    return this.safeAmount(this.primaryIncome) + this.additionalIncomeTotal;
  }

  get savings(): number {
    return this.safeAmount(this.savingsAmount);
  }

  get customOutgoing(): number {
    return this.customEntries.reduce((total, entry) => total + this.safeAmount(entry.amount), 0);
  }

  get defaultOutgoing(): number {
    return this.outgoingEntries.reduce((total, entry) => total + this.safeAmount(entry.amount), 0);
  }

  get totalOutgoing(): number {
    return this.defaultOutgoing + this.customOutgoing + this.savings;
  }

  get pocketRemaining(): number {
    return this.totalIncome - this.totalOutgoing;
  }

  get remainingPercentage(): number {
    if (this.totalIncome <= 0) return 0;
    return Math.max(0, Math.min(100, (this.pocketRemaining / this.totalIncome) * 100));
  }

  get creditCardRemaining(): number {
    return this.safeAmount(this.previousCardBalance) - this.safeAmount(this.currentCardPayment);
  }

  get creditCardRemainingAbs(): number {
    return Math.abs(this.creditCardRemaining);
  }

  addIncome(): void {
    this.additionalIncome.push({
      id: this.nextIncomeId++,
      name: 'Additional income',
      amount: 0,
    });
  }

  removeIncome(id: number): void {
    this.additionalIncome = this.additionalIncome.filter((entry) => entry.id !== id);
  }

  addCustomEntry(): void {
    this.customEntries.push({
      id: this.nextCustomId++,
      name: 'Custom expense',
      amount: 0,
    });
  }

  removeCustomEntry(id: number): void {
    this.customEntries = this.customEntries.filter((entry) => entry.id !== id);
  }

  entryIcon(name: string): string {
    const icons: Record<string, string> = {
      Transport: '◈',
      Rent: '⌂',
      Gym: '↗',
      Groceries: '▤',
      Netflix: 'N',
    };
    return icons[name] ?? '•';
  }

  private safeAmount(value: number | null | undefined): number {
    return Math.max(0, Number(value) || 0);
  }
}
