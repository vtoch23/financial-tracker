import { AfterViewInit, Component, ElementRef, EventEmitter, HostListener, Input, Output, ViewChild } from '@angular/core';

import { InfoHintComponent } from './info-hint.component';

/**
 * The popup window both the overview and the info panel sit in: a backdrop, a heading, and a close
 * button. Escape and a click on the backdrop close it, and focus starts on the close button so the
 * keyboard lands inside the dialog rather than back on the page behind it.
 */
@Component({
  selector: 'app-dialog',
  standalone: true,
  imports: [InfoHintComponent],
  template: `
    <div class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-6" (click)="close.emit()">
      <div
        class="relative w-full rounded-2xl border border-slate-200 bg-white shadow-2xl"
        [class]="width"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="heading"
        (click)="$event.stopPropagation()"
      >
        <app-info-hint [groups]="[{ label: 'Close', items: ['Close this window (Esc)'] }]" />
        <header class="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <h2 class="text-sm font-black text-slate-900">{{ heading }}</h2>
          <button
            #closeButton
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            (click)="close.emit()"
            title="Close this window (Esc)"
            aria-label="Close"
          >
            ×
          </button>
        </header>
        <div class="px-4 py-4"><ng-content></ng-content></div>
      </div>
    </div>
  `,
})
export class DialogComponent implements AfterViewInit {
  @Input({ required: true }) heading = '';
  @Input() width = 'max-w-3xl';
  @Output() readonly close = new EventEmitter<void>();

  @ViewChild('closeButton') private closeButton?: ElementRef<HTMLButtonElement>;

  ngAfterViewInit(): void {
    this.closeButton?.nativeElement.focus();
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.close.emit();
  }
}
