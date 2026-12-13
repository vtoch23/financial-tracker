import { Component, ElementRef, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';

import { InfoHintComponent } from './info-hint.component';
import { MonthOption, MonthPickerDropdownComponent } from './month-picker-dropdown.component';
import { QuickNavComponent } from './quick-nav.component';

/**
 * The month workspace's top toolbar. At `lg` and up this is the same single fixed button row it
 * has always been (copy previous month, clear all, reset month, 6 months overview, info,
 * prev/next + month picker, all in one row) — pinned below app-root's own <nav> (the "Finance"
 * logo + sign-in/sign-out panel) since `main`'s own header is only ever one row tall and plain
 * "sticky" would have nowhere to stick within it.
 *
 * Below `lg` there isn't room for that row without wrapping across several lines (`md`/iPad-
 * portrait widths wrap it onto two), so it becomes an "Accounts" title plus two rows instead, all
 * inside `app-mobile-nav` itself:
 *   - an "Accounts" title above row 1, labelling the jump buttons below it;
 *   - row 1: the quick-nav jump buttons (`app-quick-nav`) on the left, a hamburger on the right
 *     whose dropdown holds only the five actions that aren't month navigation (copy previous
 *     month, clear all, reset month, 6 months overview, info);
 *   - row 2: prev / month picker / next, full width, pulled out of the hamburger dropdown so it's
 *     always visible rather than gated behind a tap.
 * Unlike the `lg`+ row, these two rows render in normal document flow directly under the page
 * title (as a sibling of the Income section, not confined to `header`), so `position: sticky`
 * works correctly here: it sits at its natural in-flow position until scrolled to, then sticks to
 * the top of the viewport for as long as the page column below it is still scrolling past. That
 * replaces the old `fixed` + hand-measured-pixel-offset approach this used below `md`, which was
 * only needed because the toolbar used to still live inside `header`. The cutover was originally
 * `md`, but the `lg`+ row is `fixed` — it reserves no space in flow — and still wraps onto two
 * lines for the whole `md`-to-`lg` range, so nothing stopped it floating on top of the Income
 * section underneath at those widths; moving the cutover to `lg` (where the fixed row is
 * confirmed to fit on one line) gives `md` the same in-flow layout already working below it,
 * instead of patching the fixed row's offsets further. app-root's own <nav> above this is itself
 * normal-flow (not fixed/sticky), so it simply scrolls away above this bar — that's expected, not
 * a regression.
 *
 * `app-save-status-popover` remains `fixed` (it needs to stay reachable regardless of scroll
 * position, not just while this toolbar's row is), but its offsets below `lg` are still coupled to
 * this component's own rendered height — see that component's doc comment if this one's mobile
 * markup changes again.
 */
@Component({
  selector: 'app-mobile-nav',
  standalone: true,
  imports: [InfoHintComponent, MonthPickerDropdownComponent, QuickNavComponent],
  template: `
    <!-- lg and up only: still fixed below app-root's own <nav>, which is why this is a separate
         block from the sticky one below rather than the same element at different breakpoints.
         Stops at lg (not md) because this row still wraps onto two lines at md/iPad-portrait
         widths, and being fixed it reserves no space for that second line, so it floats on top of
         whatever renders after it — see the sticky block below, which now covers that range too. -->
    <div class="pointer-events-none fixed inset-x-0 top-[73px] z-30 mx-auto hidden max-w-[1920px] justify-end px-4 sm:px-6 lg:flex lg:px-8">
      <div class="pointer-events-auto relative flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200 bg-white/95 p-1.5 shadow-md backdrop-blur-sm">
        <app-info-hint
          [groups]="[
            { label: 'Copy previous month', items: ['Fills this month in with every amount from the month before it, replacing what is there. Nothing is saved until you press Save month.'] },
            { label: 'Clear all', items: ['Empties every income and expense amount on this month. The totals go back to what the month started at — what this month put into them comes off again, and they keep last month’s figure. Nothing is saved until you press Save month.'] },
            { label: 'Reset month', items: ['Wipes this month back to a brand-new one — every account, income and expense box gone, replaced with the defaults a new month starts with — and saves that straight away, deleting what this month held in the database. This cannot be undone with Discard.'] },
            { label: '6 months overview', items: ['Opens six months of totals side by side, with arrows to scroll a month at a time.'] },
            { label: 'How this works', items: ['How this works: saving, months, accounts, expenses and totals'] },
          ]"
        />
        <button
          type="button"
          class="flex h-11 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 shadow-sm hover:bg-indigo-100 disabled:opacity-40 disabled:hover:bg-indigo-50"
          [disabled]="!canGoBack"
          (click)="copyPreviousMonth.emit()"
          title="Fills this month in with every amount from the month before it, replacing what is there. Nothing is saved until you press Save month."
        >
          <span aria-hidden="true">←</span> Copy previous month
        </button>
        <button
          type="button"
          class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white"
          [disabled]="!hasAmounts"
          (click)="clearAll.emit()"
          title="Empties every income and expense amount on this month. The totals go back to what the month started at — what this month put into them comes off again, and they keep last month's figure. Nothing is saved until you press Save month."
        >
          Clear all
        </button>
        <button
          type="button"
          class="flex h-11 items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-bold text-rose-700 shadow-sm hover:bg-rose-50"
          (click)="requestReset.emit()"
          title="Wipes this month back to a brand-new one — every account, income and expense box gone, replaced with the defaults a new month starts with — and saves that straight away, deleting what this month held in the database. This cannot be undone with Discard."
        >
          Reset month
        </button>
        <button
          type="button"
          class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100"
          (click)="openOverview.emit()"
          title="Opens six months of totals side by side, with arrows to scroll a month at a time."
        >
          6 months overview
        </button>
        <button
          type="button"
          class="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-base font-black italic text-indigo-700 shadow-sm hover:bg-slate-100"
          (click)="openInfo.emit()"
          title="How this works: saving, months, accounts, expenses and totals"
          aria-label="How this works"
        >
          i
        </button>
        <div class="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30"
            [disabled]="!canGoBack"
            (click)="previousMonth.emit()"
            title="Go to the month before this one (left arrow key). Save or discard your changes first."
            aria-label="Previous month"
          >
            ←
          </button>
          <app-month-picker-dropdown [label]="label" [currentKey]="currentKeyView" [months]="savedMonthOptions" (pick)="pickMonth.emit($event)" />
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30"
            [disabled]="!canGoForward"
            (click)="nextMonth.emit()"
            title="Go to the month after this one (right arrow key). Save or discard your changes first."
            aria-label="Next month"
          >
            →
          </button>
        </div>
      </div>
    </div>

    <!-- Below lg: two rows, in normal flow directly under the page title and above Income, then
         sticky-pinned to the top of the viewport once scrolled to. Solid background (not the
         translucent one the lg+ row uses) so it stands out from content scrolling underneath it.
         Bled out to the screen edge with negative margins matching main's own horizontal padding,
         since a part-width sticky bar reads oddly once content scrolls under its exposed sides.
         Covers md (iPad-portrait widths) too, not just below md, since the lg+ row above wraps
         onto two lines there with nothing reserving space for the second line (see its own
         comment) — this in-flow layout is the one that was already known to work correctly. -->
    <div class="sticky top-0 z-30 -mx-4 bg-white px-4 pb-2 pt-2 shadow-sm lg:hidden sm:-mx-6 sm:px-6">
      <p class="mb-1 text-sm font-black text-slate-900">Accounts</p>

      <div class="flex items-center justify-between gap-2">
        <app-quick-nav />

        <div class="relative shrink-0">
          <button
            type="button"
            class="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-base font-black text-indigo-700 shadow-sm hover:bg-slate-100"
            (click)="menuOpen = !menuOpen"
            [attr.aria-expanded]="menuOpen"
            aria-haspopup="true"
            aria-label="Menu"
            title="Open the month menu"
          >
            ☰
          </button>

          @if (menuOpen) {
            <div class="absolute right-0 top-full z-30 mt-2 flex w-72 flex-col gap-1.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-md">
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-11 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 shadow-sm hover:bg-indigo-100 disabled:opacity-40 disabled:hover:bg-indigo-50"
                  [disabled]="!canGoBack"
                  (click)="emitAndClose(copyPreviousMonth)"
                  title="Fills this month in with every amount from the month before it, replacing what is there. Nothing is saved until you press Save month."
                >
                  <span aria-hidden="true">←</span> Copy previous month
                </button>
              </span>
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white"
                  [disabled]="!hasAmounts"
                  (click)="emitAndClose(clearAll)"
                  title="Empties every income and expense amount on this month. The totals go back to what the month started at — what this month put into them comes off again, and they keep last month's figure. Nothing is saved until you press Save month."
                >
                  Clear all
                </button>
              </span>
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-11 items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-bold text-rose-700 shadow-sm hover:bg-rose-50"
                  (click)="emitAndClose(requestReset)"
                  title="Wipes this month back to a brand-new one — every account, income and expense box gone, replaced with the defaults a new month starts with — and saves that straight away, deleting what this month held in the database. This cannot be undone with Discard."
                >
                  Reset month
                </button>
              </span>
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 shadow-sm hover:bg-slate-100"
                  (click)="emitAndClose(openOverview)"
                  title="Opens six months of totals side by side, with arrows to scroll a month at a time."
                >
                  6 months overview
                </button>
              </span>
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-indigo-700 shadow-sm hover:bg-slate-100"
                  (click)="emitAndClose(openInfo)"
                  title="How this works: saving, months, accounts, expenses and totals"
                >
                  <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-[11px] font-black italic" aria-hidden="true">i</span>
                  How this works
                </button>
              </span>
            </div>
          }
        </div>
      </div>

      <div class="mt-2 flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
        <button
          type="button"
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30"
          [disabled]="!canGoBack"
          (click)="previousMonth.emit()"
          title="Go to the month before this one. Save or discard your changes first."
          aria-label="Previous month"
        >
          ←
        </button>
        <div class="flex min-w-0 flex-1 justify-center">
          <app-month-picker-dropdown [label]="label" [currentKey]="currentKeyView" [months]="savedMonthOptions" (pick)="pickMonth.emit($event)" />
        </div>
        <button
          type="button"
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30"
          [disabled]="!canGoForward"
          (click)="nextMonth.emit()"
          title="Go to the month after this one. Save or discard your changes first."
          aria-label="Next month"
        >
          →
        </button>
      </div>
    </div>
  `,
})
export class MobileNavComponent {
  @Input({ required: true }) label = '';
  @Input({ required: true }) currentKeyView = '';
  @Input({ required: true }) savedMonthOptions: MonthOption[] = [];
  @Input() canGoBack = false;
  @Input() canGoForward = false;
  @Input() hasAmounts = false;

  @Output() readonly copyPreviousMonth = new EventEmitter<void>();
  @Output() readonly clearAll = new EventEmitter<void>();
  @Output() readonly requestReset = new EventEmitter<void>();
  @Output() readonly openOverview = new EventEmitter<void>();
  @Output() readonly openInfo = new EventEmitter<void>();
  @Output() readonly previousMonth = new EventEmitter<void>();
  @Output() readonly nextMonth = new EventEmitter<void>();
  @Output() readonly pickMonth = new EventEmitter<string>();

  protected menuOpen = false;

  private readonly host = inject(ElementRef<HTMLElement>);

  /** Every action in the dropdown closes it on the way out, same as a native menu would. */
  protected emitAndClose(emitter: EventEmitter<void>): void {
    this.menuOpen = false;
    emitter.emit();
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.menuOpen = false;
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.menuOpen && !this.host.nativeElement.contains(event.target as Node)) this.menuOpen = false;
  }
}
