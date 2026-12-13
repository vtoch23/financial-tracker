import { Routes } from '@angular/router';

import { IntroPageComponent } from './month/intro-page.component';
import { MonthWorkspaceComponent } from './month/month-workspace.component';

export const routes: Routes = [
  { path: '', component: IntroPageComponent },
  { path: 'month', component: MonthWorkspaceComponent },
  { path: '**', redirectTo: '' },
];
