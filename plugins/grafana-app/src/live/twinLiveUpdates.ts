/**
 * Live Twin state subscription.
 *
 * Opens an EventSource on the Ditto SSE endpoint (see `getDittoSseUrl`) and, on
 * every non-empty event, schedules a coalesced snapshot refresh. Events are
 * partial Thing JSON; we deliberately do NOT merge them into local state —
 * each refresh re-fetches the full Twin and delivers it via `onSnapshot`.
 *
 * Every error closes the stream and we reconnect ourselves: the browser does not
 * auto-reconnect an EventSource after an HTTP error response, so relying on it
 * would stall after the first failure.
 *
 * After 3 consecutive errors without a successful open we fall back to polling
 * every `pollMs` (status 'polling'), retrying SSE once every `sseRetryMs`. Auth
 * failures (401/403) stop the subscription and report 'offline'.
 *
 * When `sseUrl` returns null (Per-User OIDC Auth Mode: the identity proxy
 * buffers responses, so it cannot carry a stream) we poll from the start.
 */
import { getTwinService } from 'services/TwinsService';
import { getDittoSseUrl } from 'services/FetchService';
import { IDittoThing } from 'utils/interfaces/dittoThing';

export type TwinLiveStatus = 'connecting' | 'live' | 'polling' | 'offline';

export interface TwinLiveOptions {
  onSnapshot: (thing: IDittoThing) => void;
  onStatus: (status: TwinLiveStatus) => void;
}

export interface EventSourceLike {
  close: () => void;
}

export type EventSourceFactory = (
  url: string,
  handlers: {
    onOpen?: () => void;
    onMessage?: (event: { data?: string }) => void;
    onError?: () => void;
  }
) => EventSourceLike;

export interface TwinLiveDeps {
  createEventSource?: EventSourceFactory;
  fetchSnapshot?: (thingId: string) => Promise<IDittoThing>;
  timers?: {
    setTimeout: (fn: () => void, ms: number) => any;
    clearTimeout: (id: any) => void;
    setInterval: (fn: () => void, ms: number) => any;
    clearInterval: (id: any) => void;
  };
  sseUrl?: (thingId: string) => string | null;
  debounceMs?: number;
  reconnectMs?: number;
  pollMs?: number;
  sseRetryMs?: number;
  maxConsecutiveErrors?: number;
  /** Delay of the catch-up refresh after each open (see `handleOpen`). */
  catchUpMs?: number;
}

const defaultFactory: EventSourceFactory = (url, handlers) => {
  const es = new EventSource(url);
  es.onopen = () => handlers.onOpen?.();
  es.onmessage = (event: MessageEvent) => handlers.onMessage?.({ data: event.data });
  es.onerror = () => handlers.onError?.();
  return es;
};

const defaultTimers = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: any) => clearTimeout(id),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (id: any) => clearInterval(id),
};

const defaultFetch = (thingId: string) => getTwinService(thingId) as Promise<IDittoThing>;

export function isAuthError(err: unknown): boolean {
  const e = err as any;
  const status = e?.status ?? e?.statusCode ?? e?.response?.status ?? e?.response?.statusCode;
  return status === 401 || status === 403;
}

/**
 * Subscribe to live Twin state updates. Returns an unsubscribe function that
 * clears all timers and closes the stream.
 */
export function subscribeTwinChanges(thingId: string, options: TwinLiveOptions, deps: TwinLiveDeps = {}): () => void {
  const createEventSource = deps.createEventSource ?? defaultFactory;
  const fetchSnapshot = deps.fetchSnapshot ?? defaultFetch;
  const timers = deps.timers ?? defaultTimers;
  const sseUrl = deps.sseUrl ?? getDittoSseUrl;
  const debounceMs = deps.debounceMs ?? 250;
  const reconnectMs = deps.reconnectMs ?? 1000;
  const pollMs = deps.pollMs ?? 5000;
  const sseRetryMs = deps.sseRetryMs ?? 60000;
  const maxConsecutiveErrors = deps.maxConsecutiveErrors ?? 3;
  const catchUpMs = deps.catchUpMs ?? 2000;

  const { onSnapshot, onStatus } = options;

  let cancelled = false;
  let stream: EventSourceLike | null = null;
  let debounceTimer: any = null;
  let pollTimer: any = null;
  let retryTimer: any = null;
  let catchUpTimer: any = null;
  let consecutiveErrors = 0;
  let fetchInFlight = false;
  let fetchPending = false;

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const stopPolling = () => {
    if (pollTimer !== null) {
      timers.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const clearCatchUp = () => {
    if (catchUpTimer !== null) {
      timers.clearTimeout(catchUpTimer);
      catchUpTimer = null;
    }
  };

  const closeStream = () => {
    try {
      stream?.close();
    } catch {
      // already closed
    }
    stream = null;
  };

  const refresh = async () => {
    if (cancelled) {
      return;
    }
    if (fetchInFlight) {
      fetchPending = true;
      return;
    }
    fetchInFlight = true;
    try {
      const thing = await fetchSnapshot(thingId);
      if (!cancelled) {
        onSnapshot(thing);
      }
    } catch (err) {
      if (isAuthError(err) && !cancelled) {
        // Auth lost: stop and report offline.
        stop();
        onStatus('offline');
        return;
      }
      // Transient errors are ignored: SSE will re-fire or polling continues.
    } finally {
      fetchInFlight = false;
      if (fetchPending && !cancelled) {
        fetchPending = false;
        void refresh();
      }
    }
  };

  // The window is not restarted by later events: a Twin publishing faster than
  // `debounceMs` would otherwise never be refreshed.
  const scheduleRefresh = () => {
    if (debounceTimer !== null) {
      return;
    }
    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null;
      void refresh();
    }, debounceMs);
  };

  const startPolling = () => {
    if (pollTimer !== null) {
      return;
    }
    onStatus('polling');
    pollTimer = timers.setInterval(() => {
      void refresh();
    }, pollMs);
    void refresh();
  };

  const scheduleOpen = (delayMs: number) => {
    clearRetry();
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      openStream();
    }, delayMs);
  };

  const handleOpen = () => {
    consecutiveErrors = 0;
    stopPolling();
    onStatus('live');
    // Refresh once on every (re)open, and once more shortly after: Ditto
    // answers the SSE request before its cluster subscription is active, so
    // a change in that first moment produces no event.
    void refresh();
    clearCatchUp();
    catchUpTimer = timers.setTimeout(() => {
      catchUpTimer = null;
      void refresh();
    }, catchUpMs);
  };

  const handleMessage = (event: { data?: string }) => {
    if (!event.data?.trim()) {
      return; // keep-alive
    }
    scheduleRefresh();
  };

  const handleError = () => {
    closeStream();
    consecutiveErrors += 1;
    if (consecutiveErrors < maxConsecutiveErrors) {
      onStatus('connecting');
      scheduleOpen(reconnectMs);
      return;
    }
    // Stays in polling (and keeps this branch) until a retry opens successfully.
    startPolling();
    scheduleOpen(sseRetryMs);
  };

  function openStream() {
    if (cancelled) {
      return;
    }
    const url = sseUrl(thingId);
    if (url === null) {
      startPolling();
      return;
    }
    // Callbacks of a replaced or closed stream are ignored.
    let source: EventSourceLike | null = null;
    const isCurrent = () => !cancelled && source !== null && stream === source;
    source = createEventSource(url, {
      onOpen: () => isCurrent() && handleOpen(),
      onMessage: (event) => isCurrent() && handleMessage(event),
      onError: () => isCurrent() && handleError(),
    });
    stream = source;
  }

  function stop() {
    cancelled = true;
    clearDebounce();
    clearCatchUp();
    stopPolling();
    clearRetry();
    closeStream();
  }

  onStatus('connecting');
  openStream();

  return stop;
}
