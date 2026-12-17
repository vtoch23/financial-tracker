import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

import { AuthPanelComponent } from './month/auth-panel.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterLink, RouterOutlet, AuthPanelComponent],
  template: `
    <div class="min-h-screen bg-slate-50">
      <nav class="border-b border-slate-200 bg-white/95 px-4 sm:px-6">
        <div class="mx-auto flex min-h-14 max-w-[1920px] flex-wrap items-center justify-between gap-2 py-2">
          <a routerLink="/" class="flex items-center gap-3 text-slate-950">
            <span class="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-lg font-black text-white">£</span>
            <span class="text-lg font-black tracking-tight">Finance</span>
          </a>
          <app-auth-panel />
        </div>
      </nav>
      <router-outlet></router-outlet>
    </div>
  `,
})
export class AppComponent {}
