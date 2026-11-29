/**
 * TimescaleDB history source (ADR-0009).
 *
 * Schema: table `telemetry (time, thing_id, feature, parent, unit, value_num,
 * value_str, value_bool)`, read through Grafana's PostgreSQL datasource.
 * Feature naming: a scalar `properties.value` of feature `F` is stored as `F`;
 * any other property path is appended with `/` (`F/quality`, `F/value/x`).
 *
 * All storage-specific knowledge lives in this file — consumers depend on
 * `history.ts` only.
 */
import { getBackendSrv } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { FeaturePath, pathKey, TelemetryHistorySource, TelemetrySeries, TelemetrySeriesRequest } from './history';

/** Never bucket finer than this; Telemetry arrives at about 1 Hz. */
const MIN_BUCKET_SECONDS = 10;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Quote a value as a PostgreSQL string literal (standard_conforming_strings). */
export function sqlString(value: string): string {
  if (CONTROL_CHARS.test(value)) {
    throw new Error('sqlString: control character in string');
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** The `feature` column value for a feature path (ADR-0009 naming rules). */
export function storedFeatureName(p: FeaturePath): string {
  if (p.property.length === 1 && p.property[0] === 'value') {
    return p.feature;
  }
  return [p.feature, ...p.property].join('/');
}

/**
 * Map stored feature names back to paths. Names that cannot be put into a
 * query are skipped, so one odd property does not break the whole Twin.
 */
export function resolveFeaturePaths(paths: FeaturePath[]): Map<string, FeaturePath> {
  const byName = new Map<string, FeaturePath>();
  for (const p of paths) {
    const name = storedFeatureName(p);
    if (!CONTROL_CHARS.test(name)) {
      byName.set(name, p);
    }
  }
  return byName;
}

export function bucketSeconds(from: number, to: number, maxPoints: number): number {
  return Math.max(MIN_BUCKET_SECONDS, Math.ceil((to - from) / 1000 / Math.max(1, maxPoints)));
}

export function buildHistorySql(
  thingId: string,
  features: string[],
  from: number,
  to: number,
  bucket: number
): string {
  return [
    `SELECT feature, time_bucket('${bucket} seconds'::interval, time) AS time, avg(value_num) AS value, last(unit, time) AS unit`,
    'FROM telemetry',
    `WHERE thing_id = ${sqlString(thingId)}`,
    `  AND feature IN (${features.map(sqlString).join(', ')})`,
    `  AND time >= to_timestamp(${from / 1000}) AND time <= to_timestamp(${to / 1000})`,
    '  AND value_num IS NOT NULL',
    'GROUP BY 1, 2',
    'ORDER BY 2',
  ].join('\n');
}

export interface QueryFrame {
  schema?: { fields?: Array<{ name?: string; type?: string }> };
  data?: { values?: unknown[][] };
}

interface DsQueryResponse {
  results?: { A?: { error?: string; frames?: QueryFrame[] } };
}

/**
 * Decode table frames (`feature`, `time`, `value`, `unit` columns) into series
 * keyed by `pathKey`, points sorted by time. The unit is the latest seen.
 */
export function decodeHistoryFrames(
  frames: QueryFrame[],
  featureToPath: Map<string, FeaturePath>
): Record<string, TelemetrySeries> {
  const out: Record<string, TelemetrySeries> = {};
  for (const frame of frames) {
    const fields = frame.schema?.fields ?? [];
    const values = frame.data?.values ?? [];
    const column = (name: string) => values[fields.findIndex((field) => field.name === name)];
    const features = column('feature');
    const times = column('time');
    const nums = column('value');
    const units = column('unit');
    if (!features || !times || !nums) {
      continue;
    }
    features.forEach((feature, row) => {
      const path = featureToPath.get(String(feature));
      const time = times[row];
      const value = nums[row];
      if (!path || typeof time !== 'number' || typeof value !== 'number' || !Number.isFinite(value)) {
        return;
      }
      const series = (out[pathKey(path)] ??= { points: [] });
      series.points.push([time, value]);
      const unit = units?.[row];
      if (typeof unit === 'string' && unit !== '') {
        series.unit = unit;
      }
    });
  }
  for (const series of Object.values(out)) {
    series.points.sort((a, b) => a[0] - b[0]);
  }
  return out;
}

export function createTimescaleHistorySource({ uid }: { uid: string }): TelemetryHistorySource {
  return {
    async querySeries({ thingId, paths, from, to, maxPoints }: TelemetrySeriesRequest) {
      const featureToPath = resolveFeaturePaths(paths);
      if (featureToPath.size === 0 || CONTROL_CHARS.test(thingId)) {
        return {};
      }
      const bucket = bucketSeconds(from, to, maxPoints);
      const response = await lastValueFrom(
        getBackendSrv().fetch<DsQueryResponse>({
          url: '/api/ds/query',
          method: 'POST',
          showErrorAlert: false,
          data: {
            from: String(from),
            to: String(to),
            queries: [
              {
                refId: 'A',
                datasource: { uid },
                format: 'table',
                rawQuery: true,
                rawSql: buildHistorySql(thingId, [...featureToPath.keys()], from, to, bucket),
                maxDataPoints: maxPoints,
                intervalMs: bucket * 1000,
              },
            ],
          },
        })
      );
      const result = response.data?.results?.A;
      if (result?.error) {
        throw new Error(result.error);
      }
      return decodeHistoryFrames(result?.frames ?? [], featureToPath);
    },
  };
}
