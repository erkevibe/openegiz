/**
 * Telemetry history of a Twin: the last hour for the given feature paths,
 * refreshed every 30 s. It deliberately does NOT refresh on live Twin events:
 * Telemetry reaches storage ~10 s after arrival.
 */
import { useEffect, useState } from 'react';
import { FeaturePath, pathKey, TelemetrySeries } from './history';
import { getTelemetryHistorySource } from './historySource';

export const TELEMETRY_HISTORY_WINDOW_MS = 60 * 60 * 1000;
export const TELEMETRY_HISTORY_REFRESH_MS = 30 * 1000;
const MAX_POINTS = 120;

export interface TelemetryHistoryState {
  series: Record<string, TelemetrySeries>;
  /** The latest request failed; `series` still holds the last good result. */
  error: boolean;
  /** No request for these paths has finished yet. */
  loading: boolean;
}

const INITIAL_STATE: TelemetryHistoryState = { series: {}, error: false, loading: true };

export function useTelemetryHistory(
  thingId: string,
  paths: FeaturePath[],
  telemetryDatasourceUid?: string
): TelemetryHistoryState {
  // Live snapshots produce a new `paths` array each time; only a change of the
  // set of paths restarts the query.
  const requestKey = [thingId, telemetryDatasourceUid ?? '', ...paths.map(pathKey).sort()].join('|');
  const [result, setResult] = useState({ requestKey: '', state: INITIAL_STATE });

  useEffect(() => {
    if (!thingId || paths.length === 0) {
      return;
    }
    const source = getTelemetryHistorySource({ telemetryDatasourceUid });
    let cancelled = false;
    let inFlight = false;

    const load = async () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      const to = Date.now();
      try {
        const series = await source.querySeries({
          thingId,
          paths,
          from: to - TELEMETRY_HISTORY_WINDOW_MS,
          to,
          maxPoints: MAX_POINTS,
        });
        if (!cancelled) {
          setResult({ requestKey, state: { series, error: false, loading: false } });
        }
      } catch (err) {
        console.error('Error fetching telemetry history:', err);
        if (!cancelled) {
          setResult((previous) => ({
            requestKey,
            state: {
              series: previous.requestKey === requestKey ? previous.state.series : {},
              error: true,
              loading: false,
            },
          }));
        }
      } finally {
        inFlight = false;
      }
    };

    void load();
    const interval = setInterval(() => void load(), TELEMETRY_HISTORY_REFRESH_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [requestKey]);

  return result.requestKey === requestKey ? result.state : INITIAL_STATE;
}
