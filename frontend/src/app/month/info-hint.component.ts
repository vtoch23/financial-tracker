import { Component, ElementRef, HostListener, Input, inject } from '@angular/core';

export interface InfoHintGroup {
  label: string;
  items: string[];
}

/**
 * One combined "i" per box — tapping it opens every hint that box's fields and buttons would
 * otherwise only show on hover, as one small window, since there's no hover on mobile. Hints are
 * grouped under a label (e.g. an account's name, or an expense line's label) so a reader can tell
 * what each bullet is actually about once several are combined in one popup.
 *
 * Default styling floats the icon in the box's top-right corner — the host box needs `relative`
 * positioning for that. Pass `inline` where the box already has an action button (e.g. "+
 * Account") to instead render a plain rectangular button of the same height, meant to sit directly
 * beside it in the same flex row rather than on top of it.
 *
 * On desktop, the mobile tap target is too small to be an obvious "hover the whole box for a
 * summary" affordance, so `showDesktop(event)`/`hideDesktop()` are exposed for a parent to drive
 * from `(mouseenter)`/`(mouseleave)` on the *box's own root element* (not this component, and not
 * an overlay — plain hover alongside the box's normal inputs/buttons is enough), passing `$event`
 * so the panel can appear near wherever the cursor actually entered. That renders a separate,
 * `md:`-only panel with the same grouped content, independent of `open` so it can't interfere with
 * the mobile modal. The panel is `fixed` and positioned from the stored viewport coordinates
 * (clamped to stay fully on-screen), not `absolute` within the host box — unlike the mobile icon
 * above, it needs no `relative` ancestor and can never be clipped by a box's own
 * overflow/bounds.
 */
/** `w-72`/`max-h-80` from the panel's own classes below — kept in sync with them for clamping. */
const PANEL_WIDTH = 288;
const PANEL_HEIGHT = 320;
const PANEL_OFFSET = 12;
const VIEWPORT_MARGIN = 16;

@Component({
  selector: 'app-info-hint',
  standalone: true,
  template: `
    <button
      type="button"
      [class]="inline
        ? 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-[10px] font-black leading-none text-slate-400 hover:border-indigo-400 hover:text-indigo-600 md:hidden'
        : 'absolute right-1.5 top-1.5 z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-[10px] font-black leading-none text-slate-400 hover:border-indigo-400 hover:text-indigo-600 md:hidden'"
      (click)="open = true"
      aria-label="More info"
    >i</button>
    @if (open) {
      <div class="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4" (click)="open = false">
        <div class="relative max-h-[80vh] max-w-xs overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl" (click)="$event.stopPropagation()">
          <button
            type="button"
            class="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            (click)="open = false"
            aria-label="Close"
          >✕</button>
          @for (g of groups; track g.label) {
            <div class="mb-3 pr-6 last:mb-0">
              <p class="mb-1 text-[11px] font-black uppercase tracking-wide text-indigo-700">{{ g.label }}</p>
              <ul class="list-disc space-y-1 pl-4 text-sm leading-relaxed text-slate-700">
                @for (t of g.items; track $index) { <li>{{ t }}</li> }
              </ul>
            </div>
          }
          <button type="button" class="mt-1 w-full rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white" (click)="open = false">Got it</button>
        </div>
      </div>
    }
    @if (desktopOpen) {
      <div
        class="fixed z-20 hidden w-72 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 text-left shadow-xl md:block"
        [style.left.px]="desktopX"
        [style.top.px]="desktopY"
        data-testid="desktop-hint-panel"
      >
        <button
          type="button"
          class="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          (click)="hideDesktop()"
          aria-label="Close"
        >✕</button>
        @for (g of groups; track g.label) {
          <div class="mb-2 pr-5 last:mb-0">
            <p class="mb-1 text-[11px] font-black uppercase tracking-wide text-indigo-700">{{ g.label }}</p>
            <ul class="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-700">
              @for (t of g.items; track $index) { <li>{{ t }}</li> }
            </ul>
          </div>
        }
      </div>
    }
  `,
})
export class InfoHintComponent {
  @Input({ required: true }) groups: InfoHintGroup[] = [];
  @Input() inline = false;
  protected open = false;
  protected desktopOpen = false;
  protected desktopX = 0;
  protected desktopY = 0;

  private readonly host = inject(ElementRef<HTMLElement>);

  /** A click on the box's own content (e.g. "+ Expense") isn't a click on the panel — it should
   * close the panel just like a click truly outside the box would, not leave it lingering while
   * the user gets on with something else in the same section. */
  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.desktopOpen && !this.host.nativeElement.contains(event.target as Node)) {
      this.desktopOpen = false;
    }
  }

  showDesktop(event: MouseEvent): void {
    const maxX = window.innerWidth - PANEL_WIDTH - VIEWPORT_MARGIN;
    const maxY = window.innerHeight - PANEL_HEIGHT - VIEWPORT_MARGIN;
    this.desktopX = Math.max(VIEWPORT_MARGIN, Math.min(event.clientX + PANEL_OFFSET, maxX));
    this.desktopY = Math.max(VIEWPORT_MARGIN, Math.min(event.clientY + PANEL_OFFSET, maxY));
    this.desktopOpen = true;
  }

  hideDesktop(): void {
    this.desktopOpen = false;
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.open = false;
    this.desktopOpen = false;
  }
}
