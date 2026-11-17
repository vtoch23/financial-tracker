import { Component } from '@angular/core';
import { StatCardComponent } from '../shared/stat-card/stat-card.component';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [StatCardComponent],
  template: `
    <div class="container">
      <header class="mb-8 flex items-center justify-between">
        <div>
          <p class="text-sm uppercase tracking-[0.2em] text-slate-500">Overview</p>
          <h1 class="text-3xl font-bold">Monthly dashboard</h1>
        </div>
        <button class="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
          This month
        </button>
      </header>

      <section class="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <app-stat-card title="Outgoing" value="£1,420" detail="vs target" tone="rose"></app-stat-card>
        <app-stat-card title="Remaining" value="£620" detail="pocket money" tone="emerald"></app-stat-card>
        <app-stat-card title="Savings" value="£840" detail="current balance" tone="sky"></app-stat-card>
        <app-stat-card title="Credit card" value="£220" detail="remaining" tone="amber"></app-stat-card>
        <app-stat-card title="Tax saved" value="£180" detail="this month" tone="violet"></app-stat-card>
      </section>

      <section class="mt-8 grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <div class="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <h2 class="mb-4 text-lg font-semibold">Spending by category</h2>
          <div class="flex h-52 items-end gap-3">
            <div class="flex-1 rounded-t-xl bg-rose-400" style="height: 55%"></div>
            <div class="flex-1 rounded-t-xl bg-sky-400" style="height: 72%"></div>
            <div class="flex-1 rounded-t-xl bg-emerald-400" style="height: 48%"></div>
            <div class="flex-1 rounded-t-xl bg-violet-400" style="height: 80%"></div>
            <div class="flex-1 rounded-t-xl bg-amber-400" style="height: 62%"></div>
          </div>
          <div class="mt-4 flex justify-between text-sm text-slate-500">
            <span>Rent</span>
            <span>Food</span>
            <span>Travel</span>
            <span>Save</span>
            <span>Tax</span>
          </div>
        </div>

        <div class="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <h2 class="mb-4 text-lg font-semibold">Quick actions</h2>
          <div class="space-y-3">
            <button class="w-full rounded-xl bg-slate-900 px-4 py-3 text-left text-sm text-white">Add bill</button>
            <button class="w-full rounded-xl bg-slate-100 px-4 py-3 text-left text-sm text-slate-800">Add savings</button>
            <button class="w-full rounded-xl bg-slate-100 px-4 py-3 text-left text-sm text-slate-800">Record credit card payment</button>
          </div>
        </div>
      </section>
    </div>
  `,
})
export class DashboardComponent {}
