import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="min-h-screen bg-slate-50">
      <nav class="border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
        <div class="mx-auto flex h-16 max-w-[1440px] items-center justify-between">
          <a routerLink="/dashboard" class="flex items-center gap-3 text-slate-950" aria-label="Finance Tracker home">
            <span class="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-lg font-black text-white">£</span>
            <span class="text-lg font-black tracking-tight">Finance</span>
          </a>

          <div class="flex items-center gap-1 rounded-xl bg-slate-100 p-1">
            <a
              routerLink="/dashboard"
              routerLinkActive="bg-white text-indigo-700 shadow-sm"
              class="rounded-lg px-3 py-2 text-sm font-bold text-slate-500 transition"
            >Dashboard</a>
            <a
              routerLink="/budget"
              routerLinkActive="bg-white text-indigo-700 shadow-sm"
              class="rounded-lg px-3 py-2 text-sm font-bold text-slate-500 transition"
            >Budget</a>
          </div>
        </div>
      </nav>

      <router-outlet></router-outlet>
    </div>
  `,
})
export class AppComponent {}
