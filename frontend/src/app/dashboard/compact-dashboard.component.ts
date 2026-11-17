import { CommonModule } from '@angular/common';
import { Component, HostListener } from '@angular/core';
import { FormsModule } from '@angular/forms';

interface AmountEntry {
  id: number;
  name: string;
  amount: number;
}

interface MonthSnapshot {
  primaryIncome: number;
  additionalIncome: AmountEntry[];
  outgoingEntries: AmountEntry[];
  customEntries: AmountEntry[];
  cardBalance: number;
  currentCardPayment: number;
  savingsAmount: number;
  savingsTotal: number;
  cardRemainingTotal: number;
}

@Component({
  selector: 'app-compact-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <main class="mx-auto max-w-[1380px] px-4 py-4 sm:px-6 lg:px-8">
      <header class="mb-4 flex items-center justify-between">
        <div>
          <p class="text-[10px] font-bold uppercase tracking-[0.2em] text-indigo-600">Monthly budget</p>
          <h1 class="text-2xl font-black tracking-tight text-slate-950">My finances</h1>
        </div>

        <div class="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100" (click)="previousMonth()" aria-label="Previous month">←</button>
          <div class="min-w-[138px] text-center">
            <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Viewing</p>
            <p class="text-sm font-black text-slate-800">{{ monthLabel }}</p>
          </div>
          <button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100" (click)="nextMonth()" aria-label="Next month">→</button>
        </div>
      </header>

      <section class="mb-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" aria-labelledby="income-heading">
        <div class="mb-2 flex items-center justify-between">
          <h2 id="income-heading" class="text-sm font-black text-slate-900">Income</h2>
          <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-700" (click)="addIncome()">
            <span class="text-base leading-none">+</span> Income source
          </button>
        </div>

        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label class="flex min-h-[58px] items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50/60 px-3">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-sm font-black text-white">£</span>
            <span class="min-w-0 flex-1">
              <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500">Main income</span>
              <span class="flex items-baseline">
                <span class="mr-1 text-sm font-bold text-slate-400">£</span>
                <input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="primaryIncome" />
              </span>
            </span>
          </label>

          <label *ngFor="let income of additionalIncome; let i = index" class="flex min-h-[58px] items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3">
            <span class="min-w-0 flex-1">
              <input (ngModelChange)="markChanged()" class="mb-0.5 w-full border-0 bg-transparent text-[10px] font-bold uppercase tracking-wider text-slate-500 outline-none" [(ngModel)]="income.name" [attr.aria-label]="'Income name ' + (i + 1)" />
              <span class="flex items-baseline">
                <span class="mr-1 text-sm font-bold text-slate-400">£</span>
                <input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="income.amount" [attr.aria-label]="income.name + ' amount'" />
              </span>
            </span>
            <button type="button" class="h-7 w-7 shrink-0 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" (click)="removeIncome(income.id)" [attr.aria-label]="'Remove ' + income.name">×</button>
          </label>
        </div>
      </section>

      <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <section class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" aria-labelledby="outgoing-heading">
          <div class="mb-2 flex items-center justify-between">
            <h2 id="outgoing-heading" class="text-sm font-black text-slate-900">Expenses</h2>
            <button type="button" class="flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-bold text-slate-600 hover:border-indigo-300 hover:text-indigo-700" (click)="addCustomEntry()">
              <span class="text-base leading-none">+</span> Custom
            </button>
          </div>

          <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <label *ngFor="let entry of outgoingEntries" class="flex h-[58px] items-center rounded-xl border border-slate-200 px-3 transition focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100">
              <span class="min-w-0 flex-1">
                <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{{ entry.name }}</span>
                <span class="flex items-baseline">
                  <span class="mr-1 text-sm font-bold text-slate-400">£</span>
                  <input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="entry.amount" [attr.aria-label]="entry.name + ' amount'" />
                </span>
              </span>
            </label>

            <label *ngFor="let entry of customEntries; let i = index" class="flex h-[58px] items-center rounded-xl border border-dashed border-indigo-300 bg-indigo-50/30 px-3">
              <span class="min-w-0 flex-1">
                <input (ngModelChange)="markChanged()" class="mb-0.5 w-full border-0 bg-transparent text-[10px] font-bold uppercase tracking-wider text-indigo-600 outline-none" [(ngModel)]="entry.name" [attr.aria-label]="'Custom expense name ' + (i + 1)" />
                <span class="flex items-baseline">
                  <span class="mr-1 text-sm font-bold text-slate-400">£</span>
                  <input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="entry.amount" [attr.aria-label]="entry.name + ' amount'" />
                </span>
              </span>
              <button type="button" class="h-7 w-7 shrink-0 rounded-lg text-slate-400 hover:bg-white hover:text-rose-600" (click)="removeCustomEntry(entry.id)" [attr.aria-label]="'Remove ' + entry.name">×</button>
            </label>

            <label class="flex h-[58px] items-center rounded-xl border border-emerald-200 bg-emerald-50/60 px-3">
              <span class="min-w-0 flex-1">
                <span class="block text-[10px] font-bold uppercase tracking-wider text-emerald-700">Savings</span>
                <span class="flex items-baseline"><span class="mr-1 text-sm font-bold text-slate-400">£</span><input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="savingsAmountValue" /></span>
              </span>
            </label>

            <label class="flex h-[58px] items-center rounded-xl border border-slate-200 px-3 transition focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100">
              <span class="min-w-0 flex-1">
                <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500">Credit Card</span>
                <span class="flex items-baseline">
                  <span class="mr-1 text-sm font-bold text-slate-400">£</span>
                  <input (ngModelChange)="markChanged()" class="w-full border-0 bg-transparent text-lg font-black text-slate-950 outline-none" type="number" min="0" [(ngModel)]="cardPaymentValue" aria-label="Credit card payment this month" />
                </span>
              </span>
            </label>
          </div>
        </section>

        <aside class="space-y-3">
          <section class="rounded-2xl bg-slate-950 p-4 text-white shadow-lg">
            <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">Remaining to spend</p>
            <p class="mt-1 text-3xl font-black tracking-tight">{{ pocketRemaining | currency:'GBP':'symbol':'1.0-0' }}</p>
            <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"><div class="h-full rounded-full bg-indigo-400" [style.width.%]="remainingPercentage"></div></div>
          </section>

          <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div class="border-b border-slate-200 px-4 py-3"><p class="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Month totals</p></div>
            <dl class="divide-y divide-slate-100 px-4">
              <div class="flex items-center justify-between py-3"><dt class="text-xs font-semibold text-slate-500">Total income</dt><dd class="text-lg font-black text-slate-950">{{ totalIncome | currency:'GBP':'symbol':'1.0-0' }}</dd></div>
              <div class="flex items-center justify-between py-3"><dt class="text-xs font-semibold text-slate-500">Total outgoing</dt><dd class="text-lg font-black text-slate-950">{{ totalOutgoing | currency:'GBP':'symbol':'1.0-0' }}</dd></div>
              <div class="py-3">
                <div class="flex items-center justify-between">
                  <dt class="text-xs font-semibold text-slate-500">Savings</dt>
                  <button type="button" class="rounded-md px-2 py-1 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50" (click)="beginSavingsEdit()">Edit amount</button>
                </div>
                <dd class="mt-1 text-right text-lg font-black text-emerald-700">
                  <ng-container *ngIf="!editingSavings">
                    {{ savingsCurrent | currency:'GBP':'symbol':'1.0-0' }}
                  </ng-container>
                  <ng-container *ngIf="editingSavings">
                    <span class="mr-1 text-sm">£</span>
                    <input class="w-24 border-b border-emerald-300 bg-transparent text-right text-lg font-black text-emerald-700 outline-none" type="number" min="0" [(ngModel)]="savingsDraft" (keyup.enter)="saveSavingsTotal()" aria-label="New savings total" />
                    <button type="button" class="ml-2 rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white" (click)="saveSavingsTotal()">Save</button>
                    <button type="button" class="ml-1 h-6 w-6 rounded-md text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-700" (click)="cancelSavingsEdit()" aria-label="Cancel savings edit">×</button>
                  </ng-container>
                </dd>
              </div>
              <div class="py-3">
                <div class="flex items-center justify-between">
                  <dt class="text-xs font-semibold text-slate-500">Card remaining</dt>
                  <button type="button" class="rounded-md px-2 py-1 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="beginCardEdit()">Edit amount</button>
                </div>
                <dd class="mt-1 text-right text-lg font-black text-indigo-700">
                  <ng-container *ngIf="!editingCard">
                    {{ cardCurrentRemaining | currency:'GBP':'symbol':'1.0-0' }}
                  </ng-container>
                  <ng-container *ngIf="editingCard">
                    <span class="mr-1 text-sm">£</span>
                    <input class="w-24 border-b border-indigo-300 bg-transparent text-right text-lg font-black text-indigo-700 outline-none" type="number" min="0" [(ngModel)]="cardDraft" (keyup.enter)="saveCardTotal()" aria-label="New card remaining total" />
                    <button type="button" class="ml-2 rounded-md bg-indigo-600 px-2 py-1 text-[10px] font-bold text-white" (click)="saveCardTotal()">Save</button>
                    <button type="button" class="ml-1 h-6 w-6 rounded-md text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-700" (click)="cancelCardEdit()" aria-label="Cancel card remaining edit">×</button>
                  </ng-container>
                </dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>

      <footer class="mt-4 flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div *ngIf="showMonthSaveStatus">
          <p class="text-xs font-bold text-slate-700">{{ monthSaveStatus }}</p>
          <p class="text-[10px] text-slate-400">Next month becomes available after this month is saved.</p>
        </div>
        <button *ngIf="showSaveMonthButton" type="button" class="rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700" (click)="saveMonth()">
          Save month
        </button>
      </footer>
    </main>
  `,
})
export class CompactDashboardComponent {
  private viewDate = new Date(2026, 10, 1);
  private snapshots = new Map<string, MonthSnapshot>();
  private savedMonths = new Set<string>();

  primaryIncome = 0;
  additionalIncome: AmountEntry[] = [];
  outgoingEntries: AmountEntry[] = [
    { id: 11, name: 'Transport', amount: 0 },
    { id: 12, name: 'Rent', amount: 0 },
    { id: 14, name: 'Gym', amount: 0 },
    { id: 15, name: 'Groceries', amount: 0 },
    { id: 17, name: 'Netflix', amount: 0 },
  ];
  customEntries: AmountEntry[] = [];
  currentCardPayment = 0;
  savingsAmount = 0;
  cardBalance = 0;
  savingsTotal = 0;
  cardRemainingTotal = 0;
  editingSavings = false;
  editingCard = false;
  savingsDraft = 0;
  cardDraft = 0;

  private priorSavingsAmount = 0;
  private priorCardPayment = 0;

  private nextIncomeId = 2;
  private nextCustomId = 22;

  private hasUnsavedChanges = false;

  constructor() {}

  get monthLabel(): string {
    return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(this.viewDate);
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyboard(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, select, textarea, [contenteditable="true"]')) return;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.previousMonth();
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.nextMonth();
    }
  }

  get monthSaveStatus(): string {
    return this.hasUnsavedChanges
      ? 'This month has unsaved changes'
      : this.savedMonths.has(this.monthKey())
        ? 'This month is saved'
        : '';
  }

  get showMonthSaveStatus(): boolean {
    return this.hasUnsavedChanges || this.savedMonths.has(this.monthKey());
  }

  get showSaveMonthButton(): boolean {
    return this.hasUnsavedChanges;
  }

  previousMonth(): void {
    const previous = new Date(this.viewDate.getFullYear(), this.viewDate.getMonth() - 1, 1);
    const previousKey = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;

    if (!this.savedMonths.has(previousKey)) return;

    this.viewDate = previous;
    const snapshot = this.snapshots.get(previousKey);
    if (snapshot) this.applySnapshot(snapshot);
  }

  nextMonth(): void {
    const next = new Date(this.viewDate.getFullYear(), this.viewDate.getMonth() + 1, 1);
    const nextKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
    const snapshot = this.snapshots.get(nextKey);

    if (!snapshot) return;

    this.viewDate = next;
    this.applySnapshot(snapshot);
  }

  addIncome(): void {
    this.additionalIncome.push({ id: this.nextIncomeId++, name: 'Additional income', amount: 0 });
    this.markChanged();
  }

  removeIncome(id: number): void {
    this.additionalIncome = this.additionalIncome.filter((entry) => entry.id !== id);
    this.markChanged();
  }

  addCustomEntry(): void {
    this.customEntries.push({ id: this.nextCustomId++, name: 'Custom expense', amount: 0 });
    this.markChanged();
  }

  removeCustomEntry(id: number): void {
    this.customEntries = this.customEntries.filter((entry) => entry.id !== id);
    this.markChanged();
  }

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
    return (
      this.defaultOutgoing
      + this.customOutgoing
      + this.savings
      + this.safeAmount(this.currentCardPayment)
    );
  }

  get pocketRemaining(): number {
    return this.totalIncome - this.totalOutgoing;
  }

  get remainingPercentage(): number {
    if (this.totalIncome <= 0) return 0;
    return Math.max(0, Math.min(100, (this.pocketRemaining / this.totalIncome) * 100));
  }

  get creditCardRemaining(): number {
    return this.safeAmount(this.cardRemainingTotal) - this.safeAmount(this.currentCardPayment);
  }

  get creditCardRemainingAbs(): number {
    return Math.abs(this.creditCardRemaining);
  }

  get savingsAmountValue(): number {
    return this.savingsAmount;
  }

  set savingsAmountValue(value: number) {
    this.savingsAmount = this.safeAmount(value);
  }

  get cardPaymentValue(): number {
    return this.currentCardPayment;
  }

  set cardPaymentValue(value: number) {
    this.currentCardPayment = this.safeAmount(value);
  }

  get savingsCurrent(): number {
    return this.safeAmount(this.savingsTotal) + this.safeAmount(this.savingsAmount);
  }

  get cardCurrentRemaining(): number {
    return this.safeAmount(this.cardRemainingTotal) - this.safeAmount(this.currentCardPayment);
  }

  private monthKey(): string {
    return `${this.viewDate.getFullYear()}-${String(this.viewDate.getMonth() + 1).padStart(2, '0')}`;
  }

  private captureSnapshot(): MonthSnapshot {
    return {
      primaryIncome: this.primaryIncome,
      additionalIncome: this.additionalIncome.map((entry) => ({ ...entry })),
      outgoingEntries: this.outgoingEntries.map((entry) => ({ ...entry })),
      customEntries: this.customEntries.map((entry) => ({ ...entry })),
      cardBalance: this.cardBalance,
      currentCardPayment: this.currentCardPayment,
      savingsAmount: this.savingsAmount,
      savingsTotal: this.savingsTotal,
      cardRemainingTotal: this.cardRemainingTotal,
    };
  }

  private saveCurrent(): void {
    this.snapshots.set(this.monthKey(), this.captureSnapshot());
  }

  private applySnapshot(snapshot: MonthSnapshot): void {
    this.primaryIncome = snapshot.primaryIncome;
    this.additionalIncome = snapshot.additionalIncome.map((entry) => ({ ...entry }));
    this.outgoingEntries = snapshot.outgoingEntries.map((entry) => ({ ...entry }));
    this.customEntries = snapshot.customEntries.map((entry) => ({ ...entry }));
    this.cardBalance = snapshot.cardBalance;
    this.currentCardPayment = snapshot.currentCardPayment;
    this.savingsAmount = snapshot.savingsAmount;
    this.savingsTotal = snapshot.savingsTotal;
    this.cardRemainingTotal = snapshot.cardRemainingTotal;
    this.savingsDraft = snapshot.savingsTotal;
    this.cardDraft = snapshot.cardRemainingTotal;
    this.editingSavings = false;
    this.editingCard = false;
    this.priorSavingsAmount = snapshot.savingsAmount;
    this.hasUnsavedChanges = false;
  }

  private safeAmount(value: number | null | undefined): number {
    return Math.max(0, Number(value) || 0);
  }

  beginSavingsEdit(): void {
    this.savingsDraft = this.savingsTotal;
    this.editingSavings = true;
    this.markChanged();
  }

  saveSavingsTotal(): void {
    this.savingsTotal = this.safeAmount(this.savingsDraft);
    this.editingSavings = false;
    this.markChanged();
  }

  cancelSavingsEdit(): void {
    this.editingSavings = false;
    this.savingsDraft = this.savingsTotal;
  }

  beginCardEdit(): void {
    this.cardDraft = this.cardRemainingTotal;
    this.editingCard = true;
    this.markChanged();
  }

  saveCardTotal(): void {
    this.cardRemainingTotal = this.safeAmount(this.cardDraft);
    this.cardBalance = this.cardRemainingTotal;
    this.editingCard = false;
    this.markChanged();
  }

  cancelCardEdit(): void {
    this.editingCard = false;
    this.cardDraft = this.cardRemainingTotal;
  }

  markChanged(): void {
    this.hasUnsavedChanges = true;
  }

  saveMonth(): void {
    this.hasUnsavedChanges = false;
    const currentKey = this.monthKey();
    this.snapshots.set(currentKey, this.captureSnapshot());
    this.savedMonths.add(currentKey);

    const next = new Date(this.viewDate.getFullYear(), this.viewDate.getMonth() + 1, 1);
    const nextKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;

    if (this.savedMonths.has(nextKey)) return;

    const cloned = this.captureSnapshot();
    cloned.savingsTotal = this.savingsCurrent;
    cloned.savingsAmount = 0;
    cloned.cardRemainingTotal = this.cardCurrentRemaining;
    cloned.cardBalance = this.cardCurrentRemaining;
    cloned.currentCardPayment = 0;
    this.snapshots.set(nextKey, cloned);
  }
}
