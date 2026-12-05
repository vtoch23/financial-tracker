import { Component, EventEmitter, Input, Output } from '@angular/core';

/**
 * Save status is fixed to the top-center of the viewport, staggered down at narrower widths to
 * clear the header's button row, which is itself `fixed` at the top-right below app-root's <nav>
 * and wraps onto more lines the narrower it gets. None of the four offsets below are round
 * Tailwind steps: they are that row's measured bottom edge (itself stacked under <nav>, which
 * also wraps) plus the app's usual 16px gap, taken from a headless-browser pass across widths —
 * 421px below 640px wide, 237px from 640–767px, 201px from 768–1023px, 149px from 1024px up. Both
 * elements are permanently on screen together (not just briefly overlapping at the top of an
 * unscrolled page), so re-measure both this and the button row's own position together if either
 * one's content changes, including a change to this component's own markup — its rendered height
 * is part of what those offsets were measured against.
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
      <div class="fixed left-1/2 top-[421px] z-40 flex -translate-x-1/2 flex-col items-center gap-1 sm:top-[237px] md:top-[201px] lg:top-[149px]">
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
