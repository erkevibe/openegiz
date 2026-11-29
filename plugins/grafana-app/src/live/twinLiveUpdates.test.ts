import { subscribeTwinChanges, TwinLiveDeps } from './twinLiveUpdates';

jest.mock('services/TwinsService', () => ({ getTwinService: jest.fn() }));
jest.mock('services/FetchService', () => ({ getDittoSseUrl: (id: string) => `sse/${id}` }));

type Handlers = Parameters<NonNullable<TwinLiveDeps['createEventSource']>>[1];

class FakeEventSource {
  closed = false;
  constructor(readonly url: string, readonly handlers: Handlers) {}
  close() {
    this.closed = true;
  }
  open() {
    this.handlers.onOpen?.();
  }
  message(data: string) {
    this.handlers.onMessage?.({ data });
  }
  error() {
    this.handlers.onError?.();
  }
}

// Most tests isolate other behaviour: the catch-up refresh is pushed out of
// their time windows unless a test sets it.
const setup = (fetchSnapshot = jest.fn().mockResolvedValue({ thingId: 'ns:a' }), catchUpMs = 1e9) => {
  const sources: FakeEventSource[] = [];
  const statuses: string[] = [];
  const onSnapshot = jest.fn();
  const unsubscribe = subscribeTwinChanges(
    'ns:a',
    { onSnapshot, onStatus: (status) => statuses.push(status) },
    {
      fetchSnapshot,
      catchUpMs,
      createEventSource: (url, handlers) => {
        const source = new FakeEventSource(url, handlers);
        sources.push(source);
        return source;
      },
    }
  );
  return { sources, statuses, onSnapshot, fetchSnapshot, unsubscribe, latest: () => sources[sources.length - 1] };
};

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);

/** Fail the first stream and both reconnects. */
const failUntilPolling = async (s: ReturnType<typeof setup>) => {
  s.latest().error();
  await advance(1000);
  s.latest().error();
  await advance(1000);
  s.latest().error();
  await advance(0);
};

describe('subscribeTwinChanges', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('polls from the start without a stream when no SSE URL is available', async () => {
    const fetchSnapshot = jest.fn().mockResolvedValue({ thingId: 'ns:a' });
    const createEventSource = jest.fn();
    const statuses: string[] = [];
    const unsubscribe = subscribeTwinChanges(
      'ns:a',
      { onSnapshot: jest.fn(), onStatus: (status) => statuses.push(status) },
      { fetchSnapshot, createEventSource, sseUrl: () => null, pollMs: 5000, sseRetryMs: 60000 }
    );
    await advance(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    await advance(10000);
    expect(fetchSnapshot).toHaveBeenCalledTimes(3);
    await advance(60000);
    expect(createEventSource).not.toHaveBeenCalled();
    expect(statuses).toEqual(['connecting', 'polling']);
    unsubscribe();
  });

  it('refreshes once on open and delivers the full Twin', async () => {
    const s = setup();
    expect(s.latest().url).toBe('sse/ns:a');
    s.latest().open();
    await advance(0);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(s.onSnapshot).toHaveBeenCalledWith({ thingId: 'ns:a' });
    expect(s.statuses).toEqual(['connecting', 'live']);
  });

  it('refreshes again shortly after open to catch changes before the subscription was active', async () => {
    const s = setup(undefined, 2000);
    s.latest().open();
    await advance(0);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(1);
    await advance(2000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(2);
    s.unsubscribe();
    await advance(5000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it('ignores keep-alives and coalesces a burst into one fetch', async () => {
    const s = setup();
    s.latest().open();
    await advance(0);
    s.fetchSnapshot.mockClear();

    s.latest().message('');
    s.latest().message('  ');
    await advance(1000);
    expect(s.fetchSnapshot).not.toHaveBeenCalled();

    for (let i = 0; i < 10; i++) {
      s.latest().message('{"thingId":"ns:a"}');
    }
    await advance(1000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(1);
  });

  it('keeps refreshing under a continuous stream faster than the debounce', async () => {
    const s = setup();
    for (let i = 0; i < 20; i++) {
      s.latest().message('{}');
      await advance(100);
    }
    expect(s.fetchSnapshot.mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps one fetch in flight and re-runs once afterwards', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    const s = setup(jest.fn(() => new Promise<any>((resolve) => resolvers.push(resolve))));
    s.latest().open();
    for (let i = 0; i < 3; i++) {
      s.latest().message('{}');
      await advance(300);
    }
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(1);
    resolvers[0]({});
    await advance(0);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(2);
    resolvers[1]({});
    await advance(1000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it('reconnects after an error and refreshes again on reopen', async () => {
    const s = setup();
    s.latest().open();
    await advance(0);
    s.latest().error();
    expect(s.sources[0].closed).toBe(true);
    await advance(1000);
    expect(s.sources).toHaveLength(2);
    s.latest().open();
    await advance(0);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(s.statuses).toEqual(['connecting', 'live', 'connecting', 'live']);
  });

  it('only counts consecutive errors', async () => {
    const s = setup();
    for (let i = 0; i < 4; i++) {
      s.latest().open();
      s.latest().error();
      await advance(1000);
    }
    expect(s.statuses).not.toContain('polling');
  });

  it('falls back to polling after 3 errors, retries SSE every 60 s and recovers', async () => {
    const s = setup();
    await failUntilPolling(s);
    expect(s.sources).toHaveLength(3);
    expect(s.latest().closed).toBe(true);
    expect(s.statuses[s.statuses.length - 1]).toBe('polling');

    s.fetchSnapshot.mockClear();
    await advance(15000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(3);

    await advance(45000);
    expect(s.sources).toHaveLength(4);
    s.latest().error();
    await advance(60000);
    expect(s.sources).toHaveLength(5);
    expect(s.statuses[s.statuses.length - 1]).toBe('polling');

    s.latest().open();
    await advance(0);
    expect(s.statuses[s.statuses.length - 1]).toBe('live');
    s.fetchSnapshot.mockClear();
    await advance(120000);
    expect(s.fetchSnapshot).not.toHaveBeenCalled();
    expect(s.sources).toHaveLength(5);
  });

  it.each([401, 403])('stops and reports offline on %i from the snapshot', async (status) => {
    const s = setup(jest.fn().mockRejectedValue({ status }));
    await failUntilPolling(s);
    expect(s.statuses[s.statuses.length - 1]).toBe('offline');
    await advance(300000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(s.sources).toHaveLength(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps polling through other snapshot errors', async () => {
    const s = setup(jest.fn().mockRejectedValue({ status: 502 }));
    await failUntilPolling(s);
    await advance(10000);
    expect(s.fetchSnapshot).toHaveBeenCalledTimes(3);
    expect(s.statuses).not.toContain('offline');
  });

  it('ignores an auth failure that arrives after unsubscribe', async () => {
    let reject: (err: unknown) => void = () => {};
    const s = setup(jest.fn(() => new Promise((_, r) => (reject = r))));
    s.latest().open();
    s.unsubscribe();
    reject({ status: 401 });
    await advance(0);
    expect(s.statuses).not.toContain('offline');
  });

  it('unsubscribe closes the stream, clears timers and silences late events', async () => {
    const s = setup();
    s.latest().message('{}');
    s.unsubscribe();
    s.latest().open();
    s.latest().error();
    await advance(300000);
    expect(s.latest().closed).toBe(true);
    expect(s.sources).toHaveLength(1);
    expect(s.fetchSnapshot).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('unsubscribe cleans up while polling', async () => {
    const s = setup();
    await failUntilPolling(s);
    s.unsubscribe();
    expect(jest.getTimerCount()).toBe(0);
  });
});
