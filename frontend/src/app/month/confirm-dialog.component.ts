import { Component, EventEmitter, Input, Output } from '@angular/core';

import { DialogComponent } from './dialog.component';

/** A yes/no prompt in front of something that cannot be undone, built on the same popup shell
 * every other dialog uses. Escape or a click on the backdrop counts as Cancel. */
@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  imports: [DialogComponent],
  template: `
    <app-dialog [heading]="heading" width="max-w-md" (close)="cancel.emit()">
      <p class="text-sm leading-relaxed text-slate-600">{{ message }}</p>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-600 hover:bg-slate-100" (click)="cancel.emit()">
          {{ cancelLabel }}
        </button>
        <button type="button" class="rounded-xl bg-rose-600 px-3 py-2 text-sm font-bold text-white shadow-sm hover:bg-rose-700" (click)="confirm.emit()">
          {{ confirmLabel }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class ConfirmDialogComponent {
  @Input({ required: true }) heading = '';
  @Input({ required: true }) message = '';
  @Input() confirmLabel = 'Confirm';
  @Input() cancelLabel = 'Cancel';
  @Output() readonly confirm = new EventEmitter<void>();
  @Output() readonly cancel = new EventEmitter<void>();
}
