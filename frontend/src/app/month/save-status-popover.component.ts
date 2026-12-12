import { Component, EventEmitter, Input, Output } from '@angular/core';

/**
 * Save status is fixed to the top-center of the viewport, staggered down to clear whatever sits
 * above it, which differs below vs. at-and-above `md`:
 *
 * - At `md` and up, `app-mobile-nav`'s own row is still `fixed` there (unchanged by the mobile
 *   restructure below `md` — see that component's doc comment), wrapping onto two lines at `md`
 *   and one at `lg`. `md:top-[201px]` and `lg:top-[149px]` are that row's measured bottom edge
 *   plus the app's usual 16px gap and are unaffected by anything here.
 * - Below `md`, `app-mobile-nav`'s toolbar is no longer `fixed` — it's `sticky`, in normal flow
 *   directly under the page title. This popover stays `fixed` rather than following suit, since it
 *   needs to stay reachable regardless of scroll position, not just while the toolbar's row is (the
 *   toolbar only needs to be visible once stuck; at scroll position 0, before anything has stuck,
 *   this popover still has to clear app-root's own <nav>, the page title, and the toolbar all
 *   stacked above it in flow). `top-[421px]` and `sm:top-[305px]` are the worst-case (narrowest
 *   width in each range, where the <nav> auth form and the toolbar's quick-nav pill wrap the most)
 *   measured bottom edge of that stack, plus the usual 16px gap, taken from a headless-browser pass
 *   at 320px and 640px wide.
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
 */
@Component({
  selector: 'app-save-status-popover',
  standalone: true,
  template: `
    @if (dirty) {
      <div class="fixed left-1/2 top-[421px] z-40 flex -translate-x-1/2 flex-col items-center gap-1 sm:top-[305px] md:top-[201px] lg:top-[149px]">
        <div class="flex items-center gap-1 rounded-full border px-1.5 py-1.5 shadow-md" [class]="wrapClass">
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
            title="Throws away the changes you have made to this month and puts back the last saved version."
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
    }
  `,
})
export class SaveStatusPopoverComponent {
  @Input() dirty = false;
  @Input() status = '';
  @Input() blockedMessage = '';
  @Input() saveMessage = '';
  @Input() saveState: 'idle' | 'saving' | 'done' | 'error' = 'idle';

  @Output() readonly discard = new EventEmitter<void>();
  @Output() readonly save = new EventEmitter<void>();

  protected get wrapClass(): string {
    if (this.saveState === 'error') return 'border-rose-200 bg-rose-50';
    return 'border-amber-200 bg-amber-50';
  }
}
