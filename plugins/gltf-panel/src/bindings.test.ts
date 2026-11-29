import type { DataFrame } from '@grafana/data';
import { evaluateRules, isBinding, resolveBindingValues } from './bindings';

const binding = { node: 'Tank', thingId: 'station:one', field: 'temperature' };

describe('resolveBindingValues', () => {
  const table: DataFrame = {
    length: 3,
    fields: [
      { name: 'time', type: 'time' as DataFrame['fields'][number]['type'], config: {}, values: [20, 50, 10] },
      { name: 'thingId', type: 'string' as DataFrame['fields'][number]['type'], config: {}, values: ['station:one', 'station:two', 'station:one'] },
      { name: 'temperature', type: 'number' as DataFrame['fields'][number]['type'], config: {}, values: [5, 7, 9] },
    ],
  };
  const series: DataFrame = {
    length: 2,
    fields: [
      { name: 'time', type: 'time' as DataFrame['fields'][number]['type'], config: {}, values: [30, 15] },
      { name: 'value', type: 'number' as DataFrame['fields'][number]['type'], config: { displayName: 'temperature' },
        labels: { thingId: 'station:one' }, values: [11, 12] },
    ],
  };

  it('uses the latest numeric match across labeled series and tables', () => {
    expect(resolveBindingValues([series, table], [binding, { ...binding, thingId: 'station:two' }])).toEqual([11, 7]);
  });

  it('falls back to the last matching row when frames have no timestamps', () => {
    const undated = { ...table, fields: table.fields.slice(1) };
    expect(resolveBindingValues([undated], [binding, { ...binding, field: 'missing' }])).toEqual([9, undefined]);
  });
});

describe('evaluateRules', () => {
  const config = {
    ...binding,
    color: { thresholds: [{ value: 10, color: '#ff0000' }, { value: 5, color: '#0000ff' }] },
    visible: { op: '>=', value: 5 } as const,
    rotate: { axis: 'z', inputMin: 0, inputMax: 10, outMinDeg: 0, outMaxDeg: 90 } as const,
    translate: { axis: 'x', inputMin: 0, inputMax: 10, outMin: -1, outMax: 1 } as const,
  };

  it('uses the largest matching threshold and clamps transforms', () => {
    expect(evaluateRules(config, 12)).toEqual({
      color: '#ff0000', visible: true, rotate: { axis: 'z', degrees: 90 }, translate: { axis: 'x', distance: 1 },
    });
    expect(evaluateRules(config, -1)).toMatchObject({
      color: undefined, visible: false, rotate: { degrees: 0 }, translate: { distance: -1 },
    });
    expect(evaluateRules(config, 5)).toMatchObject({ color: '#0000ff', rotate: { degrees: 45 } });
    expect(evaluateRules(config, undefined)).toEqual({});
  });
});

describe('isBinding', () => {
  it('accepts well-formed bindings and rejects malformed JSON imports', () => {
    expect(isBinding({ node: 'Tank', thingId: 'station:one', field: 'temperature' })).toBe(true);
    expect(
      isBinding({
        node: 'Valve',
        thingId: 'station:one',
        field: 'valve',
        rotate: { axis: 'y', inputMin: 0, inputMax: 100, outMinDeg: 0, outMaxDeg: 90 },
      })
    ).toBe(true);
    expect(isBinding({ node: 'Tank', thingId: 'station:one' })).toBe(false);
    expect(isBinding({ ...binding, visible: { op: 'between', value: 1 } })).toBe(false);
    expect(isBinding({ ...binding, rotate: { axis: 'w', inputMin: 0, inputMax: 1, outMinDeg: 0, outMaxDeg: 1 } })).toBe(false);
    expect(isBinding({ ...binding, color: { thresholds: [{ value: '10', color: '#fff' }] } })).toBe(false);
  });
});
