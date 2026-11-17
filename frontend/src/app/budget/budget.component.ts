import { Component } from '@angular/core';

@Component({
  selector: 'app-budget',
  standalone: true,
  template: `
    <div class="container">
      <header class="mb-6 flex items-center justify-between">
        <div>
          <p class="text-sm uppercase tracking-[0.2em] text-slate-500">Budget</p>
          <h1 class="text-3xl font-bold">Monthly budget</h1>
        </div>
        <button class="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Add category</button>
      </header>

      <div class="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        <table class="min-w-full text-left text-sm">
          <thead class="bg-slate-50 text-slate-600">
            <tr>
              <th class="px-4 py-3">Category</th>
              <th class="px-4 py-3">Planned</th>
              <th class="px-4 py-3">Actual</th>
              <th class="px-4 py-3">Difference</th>
            </tr>
          </thead>
          <tbody>
            <tr class="border-t border-slate-200">
              <td class="px-4 py-3">Rent</td>
              <td class="px-4 py-3">£950</td>
              <td class="px-4 py-3">£950</td>
              <td class="px-4 py-3 text-emerald-600">£0</td>
            </tr>
            <tr class="border-t border-slate-200">
              <td class="px-4 py-3">Groceries</td>
              <td class="px-4 py-3">£260</td>
              <td class="px-4 py-3">£240</td>
              <td class="px-4 py-3 text-emerald-600">£20</td>
            </tr>
            <tr class="border-t border-slate-200">
              <td class="px-4 py-3">Transport</td>
              <td class="px-4 py-3">£180</td>
              <td class="px-4 py-3">£210</td>
              <td class="px-4 py-3 text-rose-600">-£30</td>
            </tr>
            <tr class="border-t border-slate-200">
              <td class="px-4 py-3">Savings</td>
              <td class="px-4 py-3">£350</td>
              <td class="px-4 py-3">£320</td>
              <td class="px-4 py-3 text-rose-600">-£30</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `,
})
export class BudgetComponent {}
