import { Component, EventEmitter, Input, Output } from '@angular/core';

import { formatMoney } from './month-calc';

import { DialogComponent } from './dialog.component';
import { InfoHintComponent } from './info-hint.component';

/** One month in the overview: a column of its own. */
export interface OverviewColumn {
  key: string;
  label: string; // "Nov 26"
  /** "Saved", "Draft", "Editing", or empty for a month there is nothing for. */
  status: string;
  current: boolean; // the month open on the page behind the dialog
}

/** One figure across the six months. A null value is a month there is nothing stored for. */
export interface OverviewRow {
  label: string;
  colour: string;
  values: (number | null)[]; // pence, one per column
  emphasis?: boolean;
  /** Colour each figure by its sign instead of using `colour` (pocket money runs negative). */
  signed?: boolean;
}

/**
 * Six months of totals side by side. The arrows scroll the window a month at a time: one month
 * joins on the side you move toward and the one on the far side drops off. It only reads what is
 * already loaded — nothing here changes a month.
 *
 * Below `md` the table (a row per figure, a column per month) has nowhere to go — six 92px-wide
 * columns plus a sticky label column don't fit a phone even with horizontal scroll being usable —
 * so it is replaced with the same data transposed into one card per month, stacked vertically.
 * Both layouts read the same `columns`/`rows` inputs; `rows[].values[i]` lines up with `columns[i]`
 * by index in both, so neither template duplicates the data, only how it's arranged.
 */
@Component({
  selector: 'app-overview-dialog',
  standalone: true,
  imports: [DialogComponent, InfoHintComponent],
  template: `
    <app-dialog heading="6 months overview" width="max-w-6xl" (close)="close.emit()">
      <div class="relative flex items-start gap-2">
        <app-info-hint
          [groups]="[
            { label: 'Show the earlier month', items: ['Scroll back a month: the month before joins on the left and the last column drops off'] },
            { label: 'Show the next month', items: ['Scroll on a month: the next month joins on the right and the first column drops off'] },
          ]"
        />
        <button
          type="button"
          class="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 disabled:opacity-30 md:mt-8"
          [disabled]="!canGoBack"
          (click)="shift.emit(-1)"
          title="Scroll back a month: the month before joins on the left and the last column drops off"
          aria-label="Show the earlier month"
        >
          ←
        </button>

        <div class="hidden min-w-0 flex-1 overflow-x-auto md:block">
          <table class="w-full border-collapse text-right text-sm">
            <caption class="sr-only">Month totals for the six months shown</caption>
            <thead>
              <tr>
                <th scope="col" class="sticky left-0 z-10 bg-white px-2 pb-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Figure
                </th>
                @for (column of columns; track column.key) {
                  <th scope="col" class="min-w-[92px] px-2 pb-2 text-center">
                    <span class="block text-xs font-black" [class]="column.current ? 'text-indigo-700' : 'text-slate-800'">{{ column.label }}</span>
                    <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">{{ column.status || '—' }}</span>
                  </th>
                }
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              @for (row of rows; track row.label) {
                <tr [class]="row.emphasis ? 'bg-slate-50' : ''">
                  <th scope="row" class="sticky left-0 z-10 whitespace-nowrap px-2 py-2 text-left text-xs font-semibold text-slate-500" [class]="row.emphasis ? 'bg-slate-50' : 'bg-white'">
                    {{ row.label }}
                  </th>
                  @for (value of row.values; track $index) {
                    <td class="px-2 py-2 tabular-nums" [class]="cellClass(row, value)">
                      @if (value === null) { <span class="text-slate-300">—</span> } @else {
                        {{ money(value) }}
                      }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>

        <!-- Below md: the same columns/rows transposed into one card per month. -->
        <div class="min-w-0 flex-1 space-y-3 md:hidden">
          @for (column of columns; track column.key; let i = $index) {
            <div class="rounded-xl border p-3" [class]="column.current ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200 bg-white'">
              <div class="mb-2 flex items-baseline justify-between">
                <span class="text-sm font-black" [class]="column.current ? 'text-indigo-700' : 'text-slate-800'">{{ column.label }}</span>
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">{{ column.status || '—' }}</span>
              </div>
              <dl class="divide-y divide-slate-100">
                @for (row of rows; track row.label) {
                  <div class="flex items-center justify-between gap-2 py-1.5">
                    <dt class="text-xs font-semibold text-slate-500">{{ row.label }}</dt>
                    <dd class="tabular-nums text-sm" [class]="cellClass(row, row.values[i])">
                      @if (row.values[i] === null) { <span class="text-slate-300">—</span> } @else {
                        {{ money(row.values[i]!) }}
                      }
                    </dd>
                  </div>
                }
              </dl>
            </div>
          } @empty {
            <p class="text-xs text-slate-400">Nothing stored yet</p>
          }
        </div>

        <button
          type="button"
          class="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 disabled:opacity-30 md:mt-8"
          [disabled]="!canGoForward"
          (click)="shift.emit(1)"
          title="Scroll on a month: the next month joins on the right and the first column drops off"
          aria-label="Show the next month"
        >
          →
        </button>
      </div>

      <p class="mt-3 px-2 text-[11px] text-slate-400">
        A dash is a month with nothing stored for it. The month you are editing shows its figures as they stand now, unsaved
        changes included.
      </p>
    </app-dialog>
  `,
})
export class OverviewDialogComponent {
  @Input({ required: true }) columns: OverviewColumn[] = [];
  @Input({ required: true }) rows: OverviewRow[] = [];
  @Input() canGoBack = false;
  @Input() canGoForward = false;

  @Output() readonly shift = new EventEmitter<number>();
  @Output() readonly close = new EventEmitter<void>();

  protected money(pence: number): string {
    return formatMoney(pence);
  }

  protected cellClass(row: OverviewRow, value: number | null): string {
    const weight = row.emphasis ? 'font-black' : 'font-bold';
    if (value === null) return weight;
    const colour = row.signed ? (value < 0 ? 'text-rose-600' : 'text-emerald-700') : row.colour;
    return `${weight} ${colour}`;
  }
}
