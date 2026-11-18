import { Routes } from '@angular/router';

import { MonthWorkspaceComponent } from './month/month-workspace.component';

export const routes: Routes = [
  { path: '', component: MonthWorkspaceComponent },
  { path: '**', redirectTo: '' },
];
