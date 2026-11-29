/**
 * Storage-neutral Telemetry history seam.
 *
 * Anything that renders or requests history depends on this module only; all
 * TimescaleDB-specific knowledge lives in `timescaleHistorySource.ts`.
 *
 * To plug in another storage: add an adapter file that implements
 * `TelemetryHistorySource` (series keyed by `pathKey`, points as
 * `[epoch ms, value]` in ascending order, paths without data omitted, rejects on
 * query failure) and return it from `getTelemetryHistorySource` in
 * `historySource.ts`, the only file that knows which adapter is active.
 */
import { IDittoThing } from 'utils/interfaces/dittoThing';

export interface FeaturePath {
  feature: string;
  property: string[];
}

/** `feature/prop/sub` — the canonical key for a numeric feature leaf. */
export const pathKey = (p: FeaturePath): string => [p.feature, ...p.property].join('/');

export interface TelemetrySeriesRequest {
  thingId: string;
  paths: FeaturePath[];
  from: number;
  to: number;
  maxPoints: number;
}

export interface TelemetrySeries {
  points: Array<[number, number]>;
  unit?: string;
}

export interface TelemetryHistorySource {
  querySeries(req: TelemetrySeriesRequest): Promise<Record<string, TelemetrySeries>>;
}

/**
 * Numeric leaves under `features.*.properties` (nested objects become property
 * arrays; arrays are not descended into).
 */
export function numericFeaturePaths(thing: IDittoThing): FeaturePath[] {
  const paths: FeaturePath[] = [];
  const walk = (feature: string, property: string[], value: unknown) => {
    if (typeof value === 'number') {
      if (Number.isFinite(value) && property.length > 0) {
        paths.push({ feature, property });
      }
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        walk(feature, [...property, key], child);
      }
    }
  };
  for (const [feature, data] of Object.entries<any>(thing.features ?? {})) {
    walk(feature, [], data?.properties);
  }
  return paths;
}
