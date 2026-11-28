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
          One page per month: what comes in, what goes out of each account, and the pots that carry forward. Nothing is
          stored until you save, so you can try figures out freely.
        </p>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">Saving a month</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li><strong class="font-bold text-slate-800">Press Enter</strong> anywhere in the page to save the month you are on, or use <strong class="font-bold text-slate-800">Save month</strong> in the bar that appears as soon as something changes.</li>
            <li><strong class="font-bold text-slate-800">Save before moving to another month.</strong> The arrows will not move while there are unsaved changes — save them or press Discard first. Nothing is ever saved or dropped behind your back.</li>
            <li><strong class="font-bold text-slate-800">Discard</strong> puts the month back to the last saved version.</li>
            <li>Signed in, a month goes to the server and is there next time. Signed out, it is only kept while the page is open — <strong class="font-bold text-slate-800">register or sign in</strong> at the top right to keep it.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">Moving between months</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li>The <strong class="font-bold text-slate-800">← →</strong> arrows beside the month name step back and on; the <strong class="font-bold text-slate-800">left and right arrow keys</strong> do the same.</li>
            <li>Saving a month prepares the one after it: the totals carry over and so does your regular income, because a salary turns up again. Every amount that moved one of the totals starts empty — the expenses, and any income box pointed at a pot — because that movement is already inside the figure carried across, and entering it again would count it twice.</li>
            <li>A month that does not exist yet is built from the month before it — the same boxes, the expense amounts empty. Once it exists it is its own: boxes you add to it stay there, and boxes you add elsewhere do not turn up in it.</li>
            <li><strong class="font-bold text-slate-800">Copy from previous month</strong> fills the whole month in from the one before — every income and expense box with the amount it had there. Useful when a month repeats. Review it, then save.</li>
            <li><strong class="font-bold text-slate-800">Clear all</strong> empties every income and expense amount on the month. The totals go back to what the month started at, so what this month had put into them comes off again; they are not wiped.</li>
            <li><strong class="font-bold text-slate-800">6 months overview</strong> shows six months of totals side by side, with arrows to scroll a month at a time.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">Income</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li><strong class="font-bold text-slate-800">+ Income</strong> adds a box. Type over its name to call it what you like, and remove it with the × .</li>
            <li><strong class="font-bold text-slate-800">Paid into</strong> picks the account the money lands in, once there is more than one account.</li>
            <li>Every income box counts toward <strong class="font-bold text-slate-800">Total income</strong>. <strong class="font-bold text-slate-800">Counts toward</strong> can also point one at a pot: a refund can pay the credit card down, or a bonus can go straight to savings. That money is counted in and back out again, so it never shows up as pocket money.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">Accounts and expenses</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li><strong class="font-bold text-slate-800">+ Account</strong> adds one. Click its name to rename it and pick its type; × removes it and its own custom expenses.</li>
            <li><strong class="font-bold text-slate-800">+ Expense</strong> adds a line to that account. A line you add can be renamed, and <strong class="font-bold text-slate-800">counts toward</strong> can point it at a pot.</li>
            <li><strong class="font-bold text-slate-800">Drag any expense by its ⠿ handle</strong> to reorder it or drop it into another account. On a keyboard: hold <strong class="font-bold text-slate-800">Alt</strong> and press ↑ or ↓ to reorder, ← or → to move it to the account beside it.</li>
            <li><strong class="font-bold text-slate-800">Funded from</strong> marks an account that another one tops up, and any account can be the one paying in. It then shows <strong class="font-bold text-slate-800">Move to here</strong> — exactly what it has to cover — and the account paying in shows <strong class="font-bold text-slate-800">Remaining to move</strong>, what is left of its income once its own expenses are out. Chains work too: if the account topping this one up is itself funded, the transfer it receives grows to cover what it passes on. The only arrangement not offered is a loop. A transfer between your own accounts never changes the month's totals.</li>
            <li><strong class="font-bold text-slate-800">In</strong> and <strong class="font-bold text-slate-800">Out</strong> at the foot of an account are what reached it and what left it.</li>
            <li>The <span class="font-bold text-emerald-700">Savings</span> box is green and the <span class="font-bold text-rose-700">Credit card</span> box red: they feed the pots of the same name on the right.</li>
            <li><strong class="font-bold text-slate-800">+ Money in</strong> appears on an account whose type is <strong class="font-bold text-slate-800">Savings</strong> or <strong class="font-bold text-slate-800">Investments</strong> — the kinds money is put into and left. These lines say where money that has already left an account then went, named for whatever each part is for; on a savings account that money is the <span class="font-bold text-emerald-700">Savings</span> expense, and on an investments account it is whichever expense paid it out. They take nothing off the month, because the money has been counted already. What they feed is that account's own total on the right, <strong class="font-bold text-slate-800">&lt;account name&gt; total</strong>, which moves as you type and keeps building up month after month.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">The totals on the right</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li><strong class="font-bold text-slate-800">Savings</strong> and <strong class="font-bold text-slate-800">Tax saved</strong> grow by the expense lines of that name. <strong class="font-bold text-slate-800">Credit card</strong> and <strong class="font-bold text-slate-800">Mortgage</strong> are paid down by theirs.</li>
            <li><strong class="font-bold text-slate-800">Give a debt the interest rate it charges</strong> and a payment stops coming off it in full: each month's interest is what it owes times a twelfth of the rate, the payment covers that first, and only what is left — the capital — comes off the debt. A £205,733 mortgage at 2.91% is charged £498.90 in a month, so £900 paid takes £401.10 off it. The split is shown under the total, and interest is charged only in a month something is actually paid.</li>
            <li><strong class="font-bold text-slate-800">Previous month</strong> is what the pot carried in from last month. <strong class="font-bold text-slate-800">Edit start</strong> types that figure in yourself — handy for the first month, or to match a statement. A figure you type is kept as typed and is never overwritten by carry-forward; <strong class="font-bold text-slate-800">use last month's total</strong> hands it back.</li>
            <li>Editing a month that was already saved moves every later month's starting figure by the same amount, so the months after it stay in step. Only the figures move: the boxes in a month are that month's own, and saving one month never adds boxes to another or takes them away.</li>
            <li><strong class="font-bold text-slate-800">&lt;account name&gt; total</strong> appears for each savings or investments account with money-in lines: everything paid into it so far. It starts where last month's left off, this month's lines add to it, and it carries on like <strong class="font-bold text-slate-800">Savings</strong> — so a pot you add £200 to each month reads £600 by the third. <strong class="font-bold text-slate-800">Edit start</strong> types the figure it starts from, which is how an account that already holds something begins at the right number. On a savings account it is the part of <strong class="font-bold text-slate-800">Savings</strong> above that is sitting in that account, not another pot on top of it, so the two are not added together.</li>
            <li><strong class="font-bold text-slate-800">Pocket money remaining</strong> is total income minus everything that went out, including what went into the pots. It turns red when the month overspends.</li>
          </ul>
        </section>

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
