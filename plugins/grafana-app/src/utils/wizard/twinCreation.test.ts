import { IDittoThing } from 'utils/interfaces/dittoThing';
import {
  countTypeFeatures,
  encodeIdForPath,
  getChildTypes,
  getEditableAttributes,
  getFeatureFields,
  parseTypedValue,
  planTwinCreation,
  validateThingId,
} from './twinCreation';

const pumpType: IDittoThing = {
  thingId: 'com.example:pump',
  policyId: 'com.example:type-policy',
  attributes: { name: 'Pump', description: 'A pump', location: 'Plant 2', ratedPower: 5, _parents: {} },
  features: {
    telemetry: { properties: { temperature: 0, running: false, label: null } },
    empty: {},
  },
};

describe('validateThingId', () => {
  it.each([
    ['com.example', 'pump-01'],
    ['a', 'A_1'],
    ['org.eclipse.ditto2', 'line-3:pump_1'],
    ['ns', 'x'.repeat(256)],
  ])('accepts %s : %s', (namespace, name) => {
    expect(validateThingId(namespace, name)).toEqual({});
  });

  it.each(['1abc', '.a', 'a.', 'com..example', 'com.1x', 'com-example', 'com.example ', 'a:b'])(
    'rejects the namespace "%s"',
    (namespace) => {
      expect(validateThingId(namespace, 'x')).toEqual({ namespace: 'invalid' });
    }
  );

  it('requires both parts', () => {
    expect(validateThingId('', '')).toEqual({ namespace: 'required', name: 'required' });
  });

  it.each(['a/b', 'a\nb', 'a\u0000b', 'a\u007Fb', 'a\u0085b', 'a?b', 'a#b', 'a%b', 'a b'])('rejects the name %j', (name) => {
    expect(validateThingId('ns', name)).toEqual({ name: 'invalid' });
  });

  it('rejects a name longer than 256 characters', () => {
    expect(validateThingId('ns', 'x'.repeat(257))).toEqual({ name: 'too-long' });
  });

  it('escapes only the characters that would cut a URL path', () => {
    expect(encodeIdForPath('ns:a?b#c%d')).toBe('ns:a%3Fb%23c%25d');
    expect(encodeIdForPath('ns:pump-01')).toBe('ns:pump-01');
  });
});

describe('Twin Type introspection', () => {
  it('lists editable attributes with their value type', () => {
    expect(getEditableAttributes(pumpType)).toEqual([
      { key: 'location', kind: 'string', defaultValue: 'Plant 2' },
      { key: 'ratedPower', kind: 'number', defaultValue: 5 },
    ]);
  });

  it('lists features and typed properties', () => {
    expect(countTypeFeatures(pumpType)).toBe(2);
    expect(getFeatureFields(pumpType)[0].properties.map((p) => [p.property, p.kind])).toEqual([
      ['temperature', 'number'],
      ['running', 'boolean'],
      ['label', 'any'],
    ]);
  });

  it('finds child Twin Types through their _parents attribute', () => {
    const all = [
      pumpType,
      { thingId: 'com.example:motor', attributes: { _parents: { 'com.example:pump': 2 } } },
      { thingId: 'com.example:other', attributes: { _parents: { 'com.example:x': 1 } } },
    ];
    expect(getChildTypes('com.example:pump', all)).toEqual([{ typeId: 'com.example:motor', count: 2 }]);
  });
});

describe('parseTypedValue', () => {
  it.each([
    ['21.5', 'number', 21.5],
    ['false', 'boolean', false],
    ['007', 'string', '007'],
    ['[1,2]', 'array', [1, 2]],
    ['{"a":1}', 'object', { a: 1 }],
    ['42', 'any', 42],
    ['hello', 'any', 'hello'],
  ] as const)('reads %s as %s', (raw, kind, value) => {
    expect(parseTypedValue(raw, kind)).toEqual({ ok: true, value });
  });

  it.each([
    ['abc', 'number'],
    [' ', 'number'],
    ['Infinity', 'number'],
    ['yes', 'boolean'],
    ['{"a":1}', 'array'],
    ['[1]', 'object'],
    ['{', 'object'],
  ] as const)('rejects %s as %s', (raw, kind) => {
    expect(parseTypedValue(raw, kind)).toEqual({ ok: false });
  });
});

describe('planTwinCreation', () => {
  const twinId = 'com.example:pump-01';

  it('only instantiates when nothing else was asked for', () => {
    expect(planTwinCreation(pumpType, { twinId })).toEqual([
      {
        kind: 'instantiate',
        typeId: 'com.example:pump',
        twinId,
        body: { policyId: 'com.example:type-policy', attributes: { name: 'pump-01', description: 'A pump' } },
      },
    ]);
  });

  it('strips restricted attributes from the request body', () => {
    const [instantiate] = planTwinCreation(pumpType, {
      twinId,
      policyId: 'com.example:other-policy',
      displayName: 'Pump 01',
      description: '',
      attributes: { location: 'Hall A', _isType: true, _parents: 'x', type: 'y', copyOf: 'z' },
    });
    expect(instantiate).toHaveProperty('body', {
      policyId: 'com.example:other-policy',
      attributes: { name: 'Pump 01', description: '', location: 'Hall A' },
    });
  });

  it('patches typed feature values under properties, after instantiation', () => {
    const plan = planTwinCreation(pumpType, {
      twinId,
      featureValues: { telemetry: { temperature: 0, running: false, label: undefined }, empty: {} },
    });
    expect(plan.map((op) => op.kind)).toEqual(['instantiate', 'set-feature-values']);
    expect(plan[1]).toHaveProperty('patch', {
      features: { telemetry: { properties: { temperature: 0, running: false } } },
    });
  });

  it('adds no patch when every value is blank', () => {
    expect(planTwinCreation(pumpType, { twinId, featureValues: { telemetry: {} } })).toHaveLength(1);
  });

  it('links the parent last, and only when one was chosen', () => {
    const plan = planTwinCreation(pumpType, {
      twinId,
      featureValues: { telemetry: { temperature: 3 } },
      parentTwinId: 'com.example:line-3',
    });
    expect(plan.map((op) => op.kind)).toEqual(['instantiate', 'set-feature-values', 'link-parent']);
    expect(plan[2]).toEqual({ kind: 'link-parent', twinId, parentTwinId: 'com.example:line-3' });
  });
});
