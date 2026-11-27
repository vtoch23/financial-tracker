import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ActionService } from '../core/services/action.service';

@Component({
  selector: 'app-auth-panel',
  standalone: true,
  imports: [FormsModule],
  template: `
    @if (api.email(); as email) {
      <div class="flex items-center gap-2 text-xs">
        <span class="font-semibold text-slate-600">{{ email }}</span>
        <button type="button" class="rounded-lg border border-slate-200 px-2.5 py-1.5 font-bold text-slate-600 hover:bg-slate-100" (click)="signOut()" title="Signs you out on this device. Saved months stay on the server and come back when you sign in again.">Sign out</button>
      </div>
    } @else {
      <form class="flex flex-wrap items-center gap-2 text-xs" (ngSubmit)="submit('login')">
        <input name="email" type="email" autocomplete="username" placeholder="Email" class="h-8 w-44 rounded-lg border border-slate-200 px-2" [(ngModel)]="email" required />
        <input name="password" type="password" autocomplete="current-password" placeholder="Password (8+)" class="h-8 w-36 rounded-lg border border-slate-200 px-2" [(ngModel)]="password" required minlength="8" />
        <button type="submit" class="h-8 rounded-lg bg-slate-950 px-3 font-bold text-white hover:bg-indigo-700" title="Signs you in and loads the months you have saved.">Sign in</button>
        <button type="button" class="h-8 rounded-lg border border-slate-200 px-3 font-bold text-slate-600 hover:bg-slate-100" (click)="submit('register')" title="Creates an account with this email and password, so your months are kept between visits.">Register</button>
        @if (error()) { <span class="w-full text-rose-600" role="alert">{{ error() }}</span> }
      </form>
    }
  `,
})
export class AuthPanelComponent {
  protected readonly api = inject(ActionService);
  protected email = '';
  protected password = '';
  protected readonly error = signal('');

  protected async submit(mode: 'login' | 'register'): Promise<void> {
    this.error.set('');
    try {
      await (mode === 'login' ? this.api.login(this.email, this.password) : this.api.register(this.email, this.password));
      this.password = '';
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Something went wrong');
    }
  }

  protected signOut(): void {
    this.api.signOut();
  }
}
