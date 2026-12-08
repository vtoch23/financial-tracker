import { ActionService, CommandResult } from './action.service';
import { MonthSavePayload } from '../../month/month-payload';

function payload(month: string): MonthSavePayload {
  return {
    month,
    revision: 1,
    schemaVersion: 1,
    accounts: [],
    entries: [],
    balances: [],
    clientTotals: { incomePence: 0, outgoingPence: 0, remainingPence: 0 },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('ActionService.saveMonth', () => {
  let service: ActionService;
  let fetchSpy: jasmine.Spy;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    service = new ActionService();
    fetchSpy = jasmine.createSpy('fetch');
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('never lets an earlier save for the same month set the UI state once a newer one has started', async () => {
    let postCalls = 0;
    let getCalls = 0;
    fetchSpy.and.callFake((url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        postCalls += 1;
        // The first save is accepted but never gets a chance to poll: by the time its
        // `waitForCommand` loop makes its first check, the second save has already bumped the
        // month's save token, so it is told it is superseded on the spot.
        const commandId = postCalls === 1 ? 'cmd-1' : 'cmd-2';
        return Promise.resolve(jsonResponse({ commandId, status: 'pending' }));
      }
      getCalls += 1;
      const commandId = url.split('/').pop();
      return Promise.resolve(jsonResponse({ commandId, status: 'succeeded' }));
    });

    // Neither call is awaited before the other starts: this is the "new save fires while an
    // earlier one's confirmation is still in flight" scenario from the double-save/autosave bug.
    const first = service.saveMonth(payload('2026-01-01'), 'key-1');
    const second = service.saveMonth(payload('2026-01-01'), 'key-2');

    const [firstResult, secondResult] = await Promise.all<CommandResult>([first, second]);

    expect(firstResult).toEqual({ commandId: 'cmd-1', status: 'superseded' });
    expect(secondResult).toEqual({ commandId: 'cmd-2', status: 'succeeded' });
    expect(postCalls).toBe(2);
    // The stale save's confirmation poll never happened: cancellation is immediate, not a wasted
    // round trip whose answer then gets thrown away.
    expect(getCalls).toBe(1);
  });

  it('polls independently for different months, so one save never cancels another month\'s', async () => {
    fetchSpy.and.callFake((url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        const commandId = url.includes('2026-01') ? 'cmd-jan' : 'cmd-feb';
        return Promise.resolve(jsonResponse({ commandId, status: 'pending' }));
      }
      const commandId = url.split('/').pop();
      return Promise.resolve(jsonResponse({ commandId, status: 'succeeded' }));
    });

    const jan = service.saveMonth(payload('2026-01-01'), 'key-jan');
    const feb = service.saveMonth(payload('2026-02-01'), 'key-feb');

    const [janResult, febResult] = await Promise.all<CommandResult>([jan, feb]);

    expect(janResult).toEqual({ commandId: 'cmd-jan', status: 'succeeded' });
    expect(febResult).toEqual({ commandId: 'cmd-feb', status: 'succeeded' });
  });
});
