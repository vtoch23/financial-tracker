import { ComponentFixture, TestBed } from '@angular/core/testing';

import { DashboardComponent } from './dashboard.component';

describe('DashboardComponent', () => {
  let component: DashboardComponent;
  let fixture: ComponentFixture<DashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(DashboardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render the monthly workspace and income controls', () => {
    const heading = fixture.nativeElement.querySelector('h1');
    const incomeHeading = fixture.nativeElement.querySelector('#income-heading');
    const addButtons = fixture.nativeElement.querySelectorAll('button');

    expect(heading.textContent).toContain('My budget');
    expect(incomeHeading.textContent).toContain('Income');
    expect(addButtons.length).toBeGreaterThan(0);
  });
});
