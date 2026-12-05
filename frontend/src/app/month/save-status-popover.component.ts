import { Component, ElementRef, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';

/**
 * Save status is fixed to the top-center of the viewport, staggered down at narrower widths
 * (`top-36` → `sm:top-24` → `md:top-16`) to clear the nav bar, which wraps onto more lines the
 * narrower it gets. It only renders while `dirty` is true, so it never lingers showing a "Saved"
 * confirmation — it simply vanishes the instant a save succeeds. A small pill is shown while
 * there are unsaved changes (including while saving, and on a failed save, since both keep
 * `dirty` true); clicking it opens a panel with the detail and the buttons. Escape or a click
 * outside closes the panel without discarding or saving anything.
 */
@Component({
  selector: 'app-save-status-popover',
  standalone: true,
  template: `
    @if (dirty) {
      <div class="fixed left-1/2 top-36 z-40 -translate-x-1/2 sm:top-24 md:top-16">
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
