import { Routes } from '@angular/router';
import { BudgetComponent } from './budget/budget.component';
import { CompactDashboardComponent } from './dashboard/compact-dashboard.component';

export const routes: Routes = [
  { path: '', redirectTo: '/dashboard', pathMatch: 'full' },
  { path: 'dashboard', component: CompactDashboardComponent },
  { path: 'budget', component: BudgetComponent },
];
