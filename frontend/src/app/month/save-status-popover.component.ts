import { Component, ElementRef, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';

/**
 * Save status used to live in a banner pushed into the page's normal flow, which shifted
 * everything below it every time it appeared or disappeared. This is the same information —
 * `status`/`blockedMessage`/`saveMessage`, Discard/Save — but fixed to the top-right corner, so it
 * never moves anything else on the page. A small pill is always there while there is something to
 * say; clicking it opens a panel with the detail and the buttons. Escape or a click outside closes
 * the panel without discarding or saving anything.
 */
@Component({
  selector: 'app-save-status-popover',
  standalone: true,
  template: `
    @if (dirty || status || blockedMessage || saveMessage) {
      <!-- Fixed, not in the page's normal flow, so it never shifts anything else when it appears
           or disappears — but the top offset still has to clear app-root's nav bar above this
           component's own view, which wraps onto two lines (and grows) below its own sm/md
           breakpoints, so the offset is staggered to match rather than picking one value that
           only clears the nav at a single width. -->
      <div class="fixed right-3 top-36 z-40 sm:right-6 sm:top-24 md:top-16">
        <button
          type="button"
          class="flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-bold shadow-md"
          [class]="pillClass"
          (click)="open = !open"
          [attr.aria-expanded]="open"
          aria-label="Save status"
          title="This month's save status — click for details and to Save or Discard."
        >
          <span class="h-2 w-2 rounded-full" [class]="dotClass"></span>
          {{ pillLabel }}
        </button>

        @if (open) {
          <div class="mt-2 w-72 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl" role="status">
            <div aria-live="polite" class="space-y-1">
              @if (status) { <p class="text-xs font-bold text-slate-700">{{ status }}</p> }
              @if (blockedMessage) { <p class="text-[11px] text-amber-700">{{ blockedMessage }}</p> }
              @if (saveMessage) { <p class="text-[11px]" [class]="saveState === 'error' ? 'text-rose-600' : 'text-slate-500'">{{ saveMessage }}</p> }
            </div>
            @if (dirty) {
              <div class="mt-2 flex items-center justify-end gap-2">
                <button type="button" class="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100" (click)="discard.emit(); open = false" title="Throws away the changes you have made to this month and puts back the last saved version.">Discard</button>
                <button type="button" class="rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50" [disabled]="saveState === 'saving'" (click)="save.emit()" title="Saves this month and carries its totals into the next one. Pressing Enter does the same.">Save month</button>
              </div>
            }
          </div>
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

  protected open = false;

  private readonly host = inject(ElementRef<HTMLElement>);

  protected get pillLabel(): string {
    if (this.dirty) return 'Unsaved';
    if (this.saveState === 'error') return 'Save failed';
    if (this.saveState === 'saving') return 'Saving…';
    return this.status || 'Saved';
  }

  protected get dotClass(): string {
    if (this.dirty) return 'bg-amber-500';
    if (this.saveState === 'error') return 'bg-rose-600';
    return 'bg-emerald-500';
  }

  protected get pillClass(): string {
    if (this.dirty) return 'border-amber-200 bg-amber-50 text-amber-800';
    if (this.saveState === 'error') return 'border-rose-200 bg-rose-50 text-rose-700';
    return 'border-slate-200 bg-white text-slate-700';
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.open = false;
  }

  /** A click anywhere outside this whole widget closes the panel, same as any other popover here. */
  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.open && !this.host.nativeElement.contains(event.target as Node)) this.open = false;
  }
}
