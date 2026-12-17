import { Component } from '@angular/core';

/**
 * Below `lg` only — the left-hand half of row 1 of the mobile toolbar (see `app-mobile-nav`,
 * which mounts this beside its own hamburger button, puts the "Accounts" title above it, and
 * owns the sticky wrapper both rows sit in). At `lg` and up every section is already in view,
 * there is nothing to jump to, so this is never mounted there.
 */
@Component({
  selector: 'app-quick-nav',
  standalone: true,
  template: `
    <div class="flex min-w-0 flex-1 items-center gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm">
      <button type="button" class="flex-1 rounded-xl px-2 py-2 text-[11px] font-bold text-sky-700 hover:bg-sky-50" (click)="scrollTo('spending-heading')">
        Spending
      </button>
      <button type="button" class="flex-1 rounded-xl px-2 py-2 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50" (click)="scrollTo('savings-heading')">
        Savings
      </button>
      <button type="button" class="flex-1 rounded-xl px-2 py-2 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50" (click)="scrollTo('totals-heading')">
        Pots
      </button>
    </div>
  `,
})
export class QuickNavComponent {
  protected scrollTo(id: string): void {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
