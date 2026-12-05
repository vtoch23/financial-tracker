import { Component, ElementRef, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';

/** One saved month the dropdown can jump to. */
export interface MonthOption {
  key: string; // "YYYY-MM"
  label: string; // "November 2026"
}

/**
 * Opens under the "Viewing <Month Year>" label and lists only the months there is something saved
 * for (`savedMonths` on the workspace), earliest first. Picking one is just another way to get to
 * `goTo` — the same dirty-check and blocked-message guard previousMonth()/nextMonth() already go
 * through, not a shortcut around it. Escape or a click outside closes it without navigating.
 */
@Component({
  selector: 'app-month-picker-dropdown',
  standalone: true,
  template: `
    <div class="relative inline-block">
      <button
        type="button"
        class="min-w-[138px] rounded-lg px-1 text-center hover:bg-slate-100"
        (click)="open = !open"
        [attr.aria-expanded]="open"
        aria-haspopup="listbox"
        title="Pick a saved month to jump straight to it."
      >
        <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Viewing</p>
        <p class="text-sm font-black text-slate-800">{{ label }}</p>
      </button>

      @if (open) {
        <ul
          class="absolute left-1/2 top-full z-30 mt-1 max-h-64 w-44 -translate-x-1/2 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
          role="listbox"
          aria-label="Saved months"
        >
          @for (month of months; track month.key) {
            <li>
              <button
                type="button"
                class="block w-full px-3 py-1.5 text-left text-xs font-semibold hover:bg-indigo-50"
                [class]="month.key === currentKey ? 'text-indigo-700' : 'text-slate-700'"
                role="option"
                [attr.aria-selected]="month.key === currentKey"
                (click)="choose(month.key)"
              >
                {{ month.label }}
              </button>
            </li>
          } @empty {
            <li class="px-3 py-1.5 text-xs text-slate-400">No saved months yet</li>
          }
        </ul>
      }
    </div>
  `,
})
export class MonthPickerDropdownComponent {
  @Input({ required: true }) label = '';
  @Input({ required: true }) currentKey = '';
  @Input({ required: true }) months: MonthOption[] = [];
  @Output() readonly pick = new EventEmitter<string>();

  protected open = false;

  private readonly host = inject(ElementRef<HTMLElement>);

  protected choose(key: string): void {
    this.open = false;
    this.pick.emit(key);
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.open = false;
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.open && !this.host.nativeElement.contains(event.target as Node)) this.open = false;
  }
}
