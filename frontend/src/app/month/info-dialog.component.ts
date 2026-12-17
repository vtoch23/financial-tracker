import { Component, EventEmitter, Output } from '@angular/core';

import { DialogComponent } from './dialog.component';

/** How the page works, in the order someone meets it: sign in, fill a month in, save, move on. */
@Component({
  selector: 'app-info-dialog',
  standalone: true,
  imports: [DialogComponent],
  template: `
    <app-dialog heading="How this works" width="max-w-3xl" (close)="close.emit()">
      <div class="space-y-5 text-sm leading-relaxed text-slate-600">
        <p class="text-slate-500">
          Keep track of your accounts and expenses, build up your savings, and plan ahead with confidence — one page
          per month. Nothing is stored until you save, so feel free to try numbers out.
        </p>

        <div class="divide-y divide-slate-200 rounded-xl border border-slate-200">
          <details open class="group">
            <summary
              class="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-black uppercase tracking-wider text-indigo-700 marker:content-none"
            >
              <span>Saving a month</span>
              <span class="text-base font-black text-indigo-400 group-open:hidden">+</span>
              <span class="hidden text-base font-black text-indigo-400 group-open:inline">&minus;</span>
            </summary>
            <ul class="list-disc space-y-1 px-3 pb-3 pl-8">
              <li><strong class="font-bold text-slate-800">Press Enter</strong>, or use <strong class="font-bold text-slate-800">Save month</strong> in the bar that appears when something changes.</li>
              <li>The <strong class="font-bold text-slate-800">← →</strong> arrows won't move while there are unsaved changes — save or press Discard first.</li>
              <li><strong class="font-bold text-slate-800">Discard</strong> reverts to the last saved version.</li>
              <li>Signed in, it saves to your account. Signed out, it's lost on reload — <strong class="font-bold text-slate-800">register or sign in</strong> (top right) to keep it.</li>
            </ul>
          </details>

          <details class="group">
            <summary
              class="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-black uppercase tracking-wider text-indigo-700 marker:content-none"
            >
              <span>Moving between months</span>
              <span class="text-base font-black text-indigo-400 group-open:hidden">+</span>
              <span class="hidden text-base font-black text-indigo-400 group-open:inline">&minus;</span>
            </summary>
            <ul class="list-disc space-y-1 px-3 pb-3 pl-8">
              <li>The <strong class="font-bold text-slate-800">← →</strong> arrows beside the month name (or the arrow keys) switch months.</li>
              <li>Saving carries totals and regular income forward; expense boxes start empty, since they're already counted in the carried totals.</li>
              <li>A month that doesn't exist yet is built from the one before it, with expense amounts cleared.</li>
              <li><strong class="font-bold text-slate-800">Copy previous month</strong> fills in last month's amounts too — handy when a month repeats.</li>
              <li><strong class="font-bold text-slate-800">Clear all</strong> empties every amount; totals drop back to what the month started at.</li>
              <li><strong class="font-bold text-slate-800">6 months overview</strong> shows six months of totals side by side.</li>
            </ul>
          </details>

          <details class="group">
            <summary
              class="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-black uppercase tracking-wider text-indigo-700 marker:content-none"
            >
              <span>Income</span>
              <span class="text-base font-black text-indigo-400 group-open:hidden">+</span>
              <span class="hidden text-base font-black text-indigo-400 group-open:inline">&minus;</span>
            </summary>
            <ul class="list-disc space-y-1 px-3 pb-3 pl-8">
              <li><strong class="font-bold text-slate-800">+ Income</strong> adds a box. Rename it by typing over its name; remove it with ×.</li>
              <li><strong class="font-bold text-slate-800">Paid into</strong> picks which account the money lands in (once there's more than one account).</li>
              <li><strong class="font-bold text-slate-800">Counts toward</strong> is usually <strong class="font-bold text-slate-800">Total income</strong>, or it can point at a pot instead (e.g. a refund paying down a credit card) — that money is counted in and back out, so it's never treated as pocket money.</li>
            </ul>
          </details>

          <details class="group">
            <summary
              class="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-black uppercase tracking-wider text-indigo-700 marker:content-none"
            >
              <span>Accounts and expenses</span>
              <span class="text-base font-black text-indigo-400 group-open:hidden">+</span>
              <span class="hidden text-base font-black text-indigo-400 group-open:inline">&minus;</span>
            </summary>
            <ul class="list-disc space-y-1 px-3 pb-3 pl-8">
              <li><strong class="font-bold text-slate-800">+ Account</strong> / <strong class="font-bold text-slate-800">+ Expense</strong> add rows. Drag by the ⠿ handle (or Alt + arrow keys) to reorder, or move an expense to another account.</li>
              <li>
                <strong class="font-bold text-slate-800">Deposit</strong> moves money between accounts — pick the source account on the left of the line.
                <ul class="list-disc space-y-1 pl-5">
                  <li>Into a current, cash or credit account: it's real money leaving, so it counts as an expense on the funding account too.</li>
                  <li>Into a savings or investments account: it doesn't double-count as an expense (that money was already taken off the funding account once).</li>
                </ul>
              </li>
              <li><strong class="font-bold text-slate-800">In</strong> / <strong class="font-bold text-slate-800">Out</strong> / <strong class="font-bold text-slate-800">Remaining</strong> at the foot of an account are what reached it, what left it, and the difference.</li>
              <li>The <span class="font-bold text-emerald-700">green Savings</span> and <span class="font-bold text-rose-700">red Credit</span> boxes feed the matching pots on the right.</li>
              <li><strong class="font-bold text-slate-800">Savings</strong> and <strong class="font-bold text-slate-800">Investments</strong> accounts use <strong class="font-bold text-slate-800">Deposit</strong> instead of a money-in line, building up <strong class="font-bold text-slate-800">&lt;account name&gt; total</strong> the same way.</li>
              <li><strong class="font-bold text-slate-800">Deposit</strong> isn't checked against the expense funding it — keeping the two in step is on you.</li>
              <li class="rounded-lg bg-amber-50 px-2 py-1.5 text-amber-800">
                <strong class="font-bold">Important note:</strong> a Deposit into a Savings, Investments or Credit account already takes its amount off whichever account is funding it — that's what makes that account's Out and Remaining come out right. Don't also add a separate expense line for the same amount in the funding account, or it gets taken off twice.
              </li>
            </ul>
          </details>

          <details class="group">
            <summary
              class="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-black uppercase tracking-wider text-indigo-700 marker:content-none"
            >
              <span>The totals on the right</span>
              <span class="text-base font-black text-indigo-400 group-open:hidden">+</span>
              <span class="hidden text-base font-black text-indigo-400 group-open:inline">&minus;</span>
            </summary>
            <ul class="list-disc space-y-1 px-3 pb-3 pl-8">
              <li><strong class="font-bold text-slate-800">Savings</strong> and <strong class="font-bold text-slate-800">Tax saved</strong> grow with their matching expense lines; <strong class="font-bold text-slate-800">Credit</strong> and <strong class="font-bold text-slate-800">Mortgage</strong> shrink with theirs.</li>
              <li>Give a debt an interest rate and each payment splits automatically between interest and capital (shown under the total).</li>
              <li><strong class="font-bold text-slate-800">Previous month</strong> is what carried in from last month. <strong class="font-bold text-slate-800">Edit starting balance</strong> overrides it — handy for the first month or to match a statement.</li>
              <li><strong class="font-bold text-slate-800">&lt;account name&gt; total</strong> is a running total for savings, investments and credit accounts, carried forward each month.</li>
              <li><strong class="font-bold text-slate-800">&lt;account name&gt; remaining</strong> is the live spendable balance for current/cash accounts — typed by hand, turns red if negative, and never carries forward automatically.</li>
            </ul>
          </details>
        </div>

        <p class="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
          Every button has a tooltip: hover over one to see what it does.
        </p>
      </div>
    </app-dialog>
  `,
})
export class InfoDialogComponent {
  @Output() readonly close = new EventEmitter<void>();
}
