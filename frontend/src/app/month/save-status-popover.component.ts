import { Component, EventEmitter, Input, Output } from '@angular/core';

import { InfoHintComponent } from './info-hint.component';

/**
 * Save status is fixed to the top-center of the viewport, staggered down to clear whatever sits
 * above it, which differs below vs. at-and-above `lg`:
 *
 * - At `lg` and up, `app-mobile-nav`'s own row is still `fixed` there (unchanged by the mobile
 *   restructure below `lg` — see that component's doc comment), and fits on one line at this width.
 *   `lg:top-[149px]` is that row's measured bottom edge plus the app's usual 16px gap, and is
 *   unaffected by anything here.
 * - Below `lg` (including `md`/iPad-portrait widths, where `app-mobile-nav`'s `lg`+ row would wrap
 *   onto two lines if it were still `fixed` there — see that component's doc comment for why the
 *   cutover is `lg`, not `md`), `app-mobile-nav`'s toolbar is `sticky` instead, in normal flow
 *   directly under the page title. This popover stays `fixed` rather than following suit, since it
 *   needs to stay reachable regardless of scroll position, not just while the toolbar's row is (the
 *   toolbar only needs to be visible once stuck; at scroll position 0, before anything has stuck,
 *   this popover still has to clear app-root's own <nav>, the page title, and the toolbar all
 *   stacked above it in flow). `top-[421px]`, `sm:top-[305px]` and `md:top-[293px]` are the
 *   worst-case (narrowest width in each range, where the <nav> auth form and the toolbar's
 *   quick-nav pill wrap the most) measured bottom edge of that stack, plus the usual 16px gap,
 *   taken from a headless-browser pass at 320px, 640px and 768px wide (`md`'s stack no longer
 *   wraps any further between 768px and 1023px, so 768px stands in for the whole tier).
 *
 * None of the four offsets are round Tailwind steps for this reason. Re-measure whichever tier is
 * affected if `app-mobile-nav`'s markup, app-root's <nav>, or the page title block changes height.
 *
 * It only renders while `dirty` is true, so it never lingers showing a "Saved" confirmation — it
 * simply vanishes the instant a save succeeds. No popover any more: "Save month" is a direct
 * action button, with "Discard" a smaller link beside it, since both used to sit one click behind
 * a pill the user had to open first. `blockedMessage` (e.g. "save or discard before switching
 * month") and a failed save's error both still need to be seen without a click, so they show as a
 * line under the buttons instead.
 *
 * One exception to "vanishes on success": a signed-out save only ever lands in this component's
 * in-memory state, not the server, so a refresh silently loses it. `localSaveNotice` shows a
 * brief, auto-dismissing (5s) warning in the same slot once `dirty` goes false, since that's the
 * only moment the user would otherwise get no feedback at all that the save won't survive a
 * refresh.
 */
@Component({
  selector: 'app-save-status-popover',
  standalone: true,
  imports: [InfoHintComponent],
  template: `
    @if (dirty) {
      <div class="fixed left-1/2 top-[421px] z-40 flex -translate-x-1/2 flex-col items-center gap-1 sm:top-[305px] md:top-[293px] lg:top-[149px]">
        <div class="relative flex items-center gap-1 rounded-full border px-1.5 py-1.5 shadow-md" [class]="wrapClass">
          <app-info-hint
            [groups]="[
              { label: 'Save month', items: ['Saves this month and carries its totals into the next one. Pressing Enter does the same.'] },
            ]"
          />
          <button
            type="button"
            class="rounded-full bg-slate-950 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            [disabled]="saveState === 'saving'"
            (click)="save.emit()"
            title="Saves this month and carries its totals into the next one. Pressing Enter does the same."
          >
            {{ saveState === 'saving' ? 'Saving…' : 'Save month' }}
          </button>
          <button
            type="button"
            class="rounded-full px-2 py-1.5 text-xs font-bold text-slate-500 hover:bg-slate-100 disabled:opacity-50"
            [disabled]="saveState === 'saving'"
            (click)="discard.emit()"
          >
            Discard
          </button>
        </div>
        @if (blockedMessage) {
          <p class="max-w-xs text-center text-[11px] font-semibold text-amber-700" aria-live="polite">{{ blockedMessage }}</p>
        }
        @if (saveState === 'error' && saveMessage) {
          <p class="max-w-xs text-center text-[11px] font-semibold text-rose-600" aria-live="polite">{{ saveMessage }}</p>
        }
      </div>
    } @else if (localSaveNotice) {
      <div class="fixed left-1/2 top-[421px] z-40 flex -translate-x-1/2 flex-col items-center gap-1 sm:top-[305px] md:top-[293px] lg:top-[149px]">
        <p class="max-w-xs rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-center text-[11px] font-semibold text-amber-700 shadow-md" aria-live="polite">
          Saved to this session only — it'll be lost if you refresh. Sign in to save your months.
        </p>
      </div>
    }
  `,
})
export class SaveStatusPopoverComponent {
  @Input() dirty = false;
  @Input() status = '';
  @Input() blockedMessage = '';
  @Input() saveMessage = '';
  @Input() saveState: 'idle' | 'saving' | 'done' | 'error' = 'idle';
  @Input() localSaveNotice = false;

  @Output() readonly discard = new EventEmitter<void>();
  @Output() readonly save = new EventEmitter<void>();

  protected get wrapClass(): string {
    if (this.saveState === 'error') return 'border-rose-200 bg-rose-50';
    return 'border-amber-200 bg-amber-50';
  }
}
