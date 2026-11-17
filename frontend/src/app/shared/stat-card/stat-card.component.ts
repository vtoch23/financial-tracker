import { NgClass } from '@angular/common';
import { Component, Input } from '@angular/core';

@Component({
  selector: 'app-stat-card',
  standalone: true,
  imports: [NgClass],
  template: `
    <div class="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
      <div class="flex items-start justify-between">
        <div>
          <p class="text-sm text-slate-500">{{ title }}</p>
          <p class="mt-3 text-2xl font-bold text-slate-900">{{ value }}</p>
        </div>
        <span class="rounded-full px-2 py-1 text-xs font-semibold" [ngClass]="toneClasses">
          {{ detail }}
        </span>
      </div>
    </div>
  `,
})
export class StatCardComponent {
  @Input() title = 'Title';
  @Input() value = '£0';
  @Input() detail = 'detail';
  @Input() tone: 'rose' | 'emerald' | 'sky' | 'amber' | 'violet' = 'sky';

  get toneClasses(): string {
    const map = {
      rose: 'bg-rose-100 text-rose-700',
      emerald: 'bg-emerald-100 text-emerald-700',
      sky: 'bg-sky-100 text-sky-700',
      amber: 'bg-amber-100 text-amber-700',
      violet: 'bg-violet-100 text-violet-700',
    };

    return map[this.tone];
  }
}
