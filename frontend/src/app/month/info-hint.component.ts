import { Component, Input } from '@angular/core';

/**
 * One combined "i" per box, in its top-right corner — tapping it opens every hint that box's
 * fields and buttons would otherwise only show on hover, as one small window, since there's no
 * hover on mobile. Desktop still relies on each element's own `title` attribute, untouched. The
 * host box needs `relative` positioning for this to sit correctly in its corner.
 */
@Component({
  selector: 'app-info-hint',
  standalone: true,
  template: `
    <button
      type="button"
      class="absolute right-1.5 top-1.5 z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-[10px] font-black leading-none text-slate-400 hover:border-indigo-400 hover:text-indigo-600 md:hidden"
      (click)="open = true"
      aria-label="More info"
    >i</button>
    @if (open) {
      <div class="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4" (click)="open = false">
        <div class="max-w-xs rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl" (click)="$event.stopPropagation()">
          <ul class="space-y-2 text-sm leading-relaxed text-slate-700 list-disc pl-4">
            @for (t of texts; track $index) { <li>{{ t }}</li> }
          </ul>
          <button type="button" class="mt-3 w-full rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white" (click)="open = false">Got it</button>
        </div>
      </div>
    }
  `,
})
export class InfoHintComponent {
  @Input({ required: true }) texts: string[] = [];
  protected open = false;
}
