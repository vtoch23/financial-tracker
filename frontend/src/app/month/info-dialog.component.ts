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
            <li><strong class="font-bold text-slate-800">+ Account</strong> adds one. Click its name to rename it and pick its type; × removes it and its own custom expenses. <strong class="font-bold text-slate-800">Drag an account by the ⠿ handle in its corner</strong> to reorder it among the others — Alt + ← or → does the same from the keyboard. Only its place in the list changes; nothing about it does.</li>
            <li><strong class="font-bold text-slate-800">+ Expense</strong> adds a line to that account. A line you add can be renamed, and <strong class="font-bold text-slate-800">counts toward</strong> can point it at a pot.</li>
            <li><strong class="font-bold text-slate-800">Drag any expense by its ⠿ handle</strong> to reorder it or drop it into another account. On a keyboard: hold <strong class="font-bold text-slate-800">Alt</strong> and press ↑ or ↓ to reorder, ← or → to move it to the account beside it.</li>
            <li>A <strong class="font-bold text-slate-800">Deposit</strong> line tops one account up from another — click <strong class="font-bold text-slate-800">+ Deposit</strong> on the account it moves money into, then pick which account it comes from on the left of the line itself. An account may hold several Deposit lines, each naming its own source, and any account can be the one paying in. Each is a box you type an amount into — how much moves across this month, not worked out for you. On a current, cash or credit account it is real money leaving: it shows as that account's <strong class="font-bold text-slate-800">In</strong> and as an expense of the account funding it, so that account's <strong class="font-bold text-slate-800">Out</strong> (and <strong class="font-bold text-slate-800">Remaining</strong>) reflect it too. On a savings or investments account it only shows as In: it is a split of money a real expense already took off the funding account once, so counting it as a second expense there would take it off twice — the same reason a money-in line never did either. Chains work the same way, link by link. The only arrangement not offered is a loop. A transfer into a current or cash account never changes the month's totals — that money is still sitting somewhere spendable, just moved. A transfer into a savings, investments, credit or mortgage account does: it counts toward <strong class="font-bold text-slate-800">Total outgoing</strong> and comes off whichever spending account funded it, the same as any other expense, since that money is no longer free to spend.</li>
            <li><strong class="font-bold text-slate-800">In</strong>, <strong class="font-bold text-slate-800">Out</strong> and <strong class="font-bold text-slate-800">Remaining</strong> at the foot of an account are what reached it, what left it, and the difference between the two. On an account that funds another ordinary account, Out includes whatever was typed into that account's Deposit box, so Remaining is what is genuinely left once that transfer is accounted for. Funding a savings or investments account does not add to Out, for the reason given under Deposit above.</li>
            <li>The <span class="font-bold text-emerald-700">Savings</span> box is green and the <span class="font-bold text-rose-700">Credit</span> box red: they feed the pots of the same name on the right.</li>
            <li>A <strong class="font-bold text-slate-800">Savings</strong> or <strong class="font-bold text-slate-800">Investments</strong> account — the kinds money is put into and left — no longer takes a money-in line of its own: it is fed by <strong class="font-bold text-slate-800">Deposit</strong> instead (see above), which builds up its own total on the right, <strong class="font-bold text-slate-800">&lt;account name&gt; total</strong>, exactly as a money-in line used to. A money-in line added before this still works if you have one.</li>
            <li><strong class="font-bold text-slate-800">Deposit isn't checked against the expense that pays for it.</strong> Nothing here reads what you typed for <span class="font-bold text-emerald-700">Savings</span> (or whichever other expense is doing the saving) and nothing stops a Deposit figure from being bigger than it, or from several Deposit figures together adding up to more than it. Keeping them in step — a Deposit, or the Deposits across every account funded for this purpose, matching and not exceeding that expense — is on you; get it wrong and the numbers will still add up, just not to anything true.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1 text-xs font-black uppercase tracking-wider text-indigo-700">The totals on the right</h3>
          <ul class="list-disc space-y-1 pl-5">
            <li><strong class="font-bold text-slate-800">Savings</strong> and <strong class="font-bold text-slate-800">Tax saved</strong> grow by the expense lines of that name. <strong class="font-bold text-slate-800">Credit</strong> and <strong class="font-bold text-slate-800">Mortgage</strong> are paid down by theirs.</li>
            <li><strong class="font-bold text-slate-800">Give a debt the interest rate it charges</strong> and a payment stops coming off it in full: each month's interest is what it owes times a twelfth of the rate, the payment covers that first, and only what is left — the capital — comes off the debt. A £205,733 mortgage at 2.91% is charged £498.90 in a month, so £900 paid takes £401.10 off it. The split is shown under the total, and interest is charged only in a month something is actually paid.</li>
            <li><strong class="font-bold text-slate-800">Previous month</strong> is what the pot carried in from last month. <strong class="font-bold text-slate-800">Edit starting balance</strong> types that figure in yourself — handy for the first month, or to match a statement. A figure you type is kept as typed and is never overwritten by carry-forward; <strong class="font-bold text-slate-800">use last month's total</strong> hands it back.</li>
            <li>Editing a month that was already saved moves every later month's starting figure by the same amount, so the months after it stay in step. Only the figures move: the boxes in a month are that month's own, and saving one month never adds boxes to another or takes them away.</li>
            <li><strong class="font-bold text-slate-800">&lt;account name&gt; total</strong> appears for every savings, investments or credit account: everything paid into (or off) it so far. It starts where last month's left off, this month's Deposit adds to it, and it carries on like <strong class="font-bold text-slate-800">Savings</strong> — so a pot you add £200 to each month reads £600 by the third. <strong class="font-bold text-slate-800">Edit starting balance</strong> types the figure it starts from, which is how an account that already holds something begins at the right number. On a savings account it is the part of <strong class="font-bold text-slate-800">Savings</strong> above that is sitting in that account, not another pot on top of it, so the two are not added together.</li>
            <li><strong class="font-bold text-slate-800">&lt;account name&gt; remaining</strong> appears for every current or cash account instead: what is actually left to spend in it right now — its own starting balance plus what it took in, minus what it paid out. Unlike every other pot, it never carries forward on its own from month to month; its starting balance is typed by hand on the account card each time. It turns red when it goes negative.</li>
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
