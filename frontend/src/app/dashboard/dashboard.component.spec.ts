import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CompactDashboardComponent } from './compact-dashboard.component';

describe('CompactDashboardComponent', () => {
  let fixture: ComponentFixture<CompactDashboardComponent>;
  let component: CompactDashboardComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CompactDashboardComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(CompactDashboardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render the compact monthly workspace and income controls', () => {
    const heading = fixture.nativeElement.querySelector('h1');
    const incomeHeading = fixture.nativeElement.querySelector('#income-heading');

    expect(heading.textContent).toContain('My finances');
    expect(incomeHeading.textContent).toContain('Income');
  });
});
