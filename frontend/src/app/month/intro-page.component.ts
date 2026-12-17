import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-intro-page',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-2xl flex-col items-center justify-center px-4 py-16 text-center sm:px-6">
      <h1 class="text-3xl font-black tracking-tight text-slate-950 sm:text-5xl">Take control of your money, one month at a time</h1>
      <p class="mt-6 text-base leading-relaxed text-slate-500 sm:text-lg">
        Finance helps you track every account and expense, grow your savings, and pay down debt — whether you're
        saving to buy a property, build a retirement pot, or just get ahead — one month at a time.
      </p>
      <p class="mt-3 text-sm text-slate-400">
        Track your monthly expenses and see how much pocket money you have left. Try your numbers out freely —
        nothing is saved until you choose to. Sign in to keep your months, or just dive in and explore.
      </p>
      <a
        routerLink="/month"
        class="mt-10 inline-flex items-center justify-center rounded-xl bg-indigo-600 px-8 py-3 text-base font-black text-white hover:bg-indigo-700"
        >Get started</a
      >
    </div>
  `,
})
export class IntroPageComponent {}
