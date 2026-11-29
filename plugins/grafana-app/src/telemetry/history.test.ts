import { of } from 'rxjs';
import { numericFeaturePaths } from './history';
import { getTelemetryHistorySource } from './historySource';
import {
  bucketSeconds,
  buildHistorySql,
  decodeHistoryFrames,
  resolveFeaturePaths,
  sqlString,
  storedFeatureName,
} from './timescaleHistorySource';

const mockFetch = jest.fn();
jest.mock('@grafana/runtime', () => ({ getBackendSrv: () => ({ fetch: mockFetch }) }));

const pressure = { feature: 'pressure', property: ['value'] };

// Shape of a table-format frame from Grafana's PostgreSQL datasource.
const tableFrame = {
  schema: {
    fields: [
      { name: 'feature', type: 'string' },
      { name: 'time', type: 'time' },
      { name: 'value', type: 'number' },
      { name: 'unit', type: 'string' },
    ],
  },
  data: {
    values: [
      ['pressure', 'pressure', 'pressure'],
      [1764431000000, 1764431002000, 1764431004000],
      [1, 2, 3],
      [null, 'bar', 'bar'],
    ],
  },
};

describe('numericFeaturePaths', () => {
  it('collects numeric leaves under features.*.properties only', () => {
    expect(
      numericFeaturePaths({
        thingId: 'ns:a',
        features: {
          temperature: { properties: { value: 21.5, unit: 'C', ok: true, list: [1, 2], none: null } },
          motor: { properties: { rpm: { actual: 1400, target: { max: 1500 } } } },
          desired: { desiredProperties: { value: 1 } },
          scalar: { properties: 5 },
          empty: {},
          broken: null,
        },
      })
    ).toEqual([
      { feature: 'temperature', property: ['value'] },
      { feature: 'motor', property: ['rpm', 'actual'] },
      { feature: 'motor', property: ['rpm', 'target', 'max'] },
    ]);
    expect(numericFeaturePaths({ thingId: '' })).toEqual([]);
  });
});

describe('SQL query', () => {
  it('quotes string literals', () => {
    expect(sqlString("a'b")).toBe("'a''b'");
    expect(sqlString('a\\')).toBe("'a\\'");
    expect(sqlString("''")).toBe("''''''");
  });

  it('rejects control characters', () => {
    for (const value of ['a\nb', 'a\rb', 'a\u0000', 'a\u007f', 'a\t']) {
      expect(() => sqlString(value)).toThrow('control character');
    }
  });

  it('cannot be broken out of by a thingId or feature name', () => {
    const query = buildHistorySql("x'; DROP TABLE telemetry; --", ["f') OR (true"], 0, 3600000, 30);
    expect(query).toContain("thing_id = 'x''; DROP TABLE telemetry; --'");
    expect(query).toContain("feature IN ('f'') OR (true')");
  });

  it('builds one query for all features', () => {
    expect(buildHistorySql('ns:a', ['a', 'b/y/z'], 0, 3600000, 30)).toBe(
      [
        "SELECT feature, time_bucket('30 seconds'::interval, time) AS time, avg(value_num) AS value, last(unit, time) AS unit",
        'FROM telemetry',
        "WHERE thing_id = 'ns:a'",
        "  AND feature IN ('a', 'b/y/z')",
        '  AND time >= to_timestamp(0) AND time <= to_timestamp(3600)',
        '  AND value_num IS NOT NULL',
        'GROUP BY 1, 2',
        'ORDER BY 2',
      ].join('\n')
    );
  });

  it('derives the bucket from the range, at least 10 s', () => {
    expect(bucketSeconds(0, 3600000, 120)).toBe(30);
    expect(bucketSeconds(0, 3600000, 100)).toBe(36);
    expect(bucketSeconds(0, 60000, 100)).toBe(10);
    expect(bucketSeconds(0, 86400500, 100)).toBe(865);
  });

  it('follows the ADR-0009 feature naming rules', () => {
    expect(storedFeatureName({ feature: 'temperature', property: ['value'] })).toBe('temperature');
    expect(storedFeatureName({ feature: 'temperature', property: ['quality'] })).toBe('temperature/quality');
    expect(storedFeatureName({ feature: 'pos', property: ['value', 'x'] })).toBe('pos/value/x');
    expect(storedFeatureName({ feature: 'motor', property: ['rpm', 'actual'] })).toBe('motor/rpm/actual');
  });

  it('maps feature names and skips unqueryable paths', () => {
    const features = resolveFeaturePaths([
      { feature: 'a', property: ['bad\n'] },
      { feature: 'motor', property: ['rpm', 'actual'] },
    ]);
    expect([...features]).toEqual([['motor/rpm/actual', { feature: 'motor', property: ['rpm', 'actual'] }]]);
  });
});

describe('frame decoding', () => {
  const features = resolveFeaturePaths([pressure]);

  it('decodes a table frame to a series keyed by path, with the latest unit', () => {
    expect(decodeHistoryFrames([tableFrame], features)).toEqual({
      'pressure/value': {
        points: [
          [1764431000000, 1],
          [1764431002000, 2],
          [1764431004000, 3],
        ],
        unit: 'bar',
      },
    });
  });

  it('sorts by time and drops nulls, unknown features and bad frames', () => {
    const frame = (rows: Array<[string, number, number | null]>) => ({
      schema: { fields: [{ name: 'feature' }, { name: 'time' }, { name: 'value' }] },
      data: { values: [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])] },
    });
    expect(
      decodeHistoryFrames(
        [
          frame([
            ['pressure', 30, 3],
            ['pressure', 40, null],
            ['other', 10, 9],
          ]),
          frame([['pressure', 10, 1]]),
          {},
        ],
        features
      )
    ).toEqual({
      'pressure/value': {
        points: [
          [10, 1],
          [30, 3],
        ],
      },
    });
  });
});

describe('TimescaleDB history source', () => {
  const request = { thingId: 'ns:a', paths: [pressure], from: 0, to: 3600000, maxPoints: 120 };

  beforeEach(() => mockFetch.mockReset());

  it('posts one SQL query to the configured datasource', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: { frames: [tableFrame] } } } }));
    const result = await getTelemetryHistorySource({ telemetryDatasourceUid: 'custom' }).querySeries(request);
    expect(result['pressure/value'].points).toHaveLength(3);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toMatchObject({
      url: '/api/ds/query',
      method: 'POST',
      showErrorAlert: false,
      data: {
        from: '0',
        to: '3600000',
        queries: [
          { refId: 'A', datasource: { uid: 'custom' }, format: 'table', rawQuery: true, maxDataPoints: 120, intervalMs: 30000 },
        ],
      },
    });
    expect(mockFetch.mock.calls[0][0].data.queries[0].rawSql).toContain("feature IN ('pressure')");
  });

  it('uses the default datasource', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: {} } } }));
    await expect(getTelemetryHistorySource({}).querySeries(request)).resolves.toEqual({});
    expect(mockFetch.mock.calls[0][0].data.queries[0].datasource).toEqual({ uid: 'openegiz-telemetry' });
  });

  it('rejects on a query error and skips the request without queryable paths', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: { error: 'boom' } } } }));
    await expect(getTelemetryHistorySource({}).querySeries(request)).rejects.toThrow('boom');
    mockFetch.mockClear();
    await expect(getTelemetryHistorySource({}).querySeries({ ...request, paths: [] })).resolves.toEqual({});
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
