import {
  buildDeviceSnippets,
  escapeShellSingleQuotes,
  pythonStringLiteral,
  samplePayloadForTwin,
} from '../deviceSnippets';
import { mapPlainJsonTelemetry } from '../plainJsonMapping';
import type { IDittoThing } from 'utils/interfaces/dittoThing';

describe('escapeShellSingleQuotes', () => {
  test.each([
    ['plain', "'plain'"],
    ["it's", "'it'\\''s'"],
    ['$HOME `x`', "'$HOME `x`'"],
    ['ünï', "'ünï'"],
  ])('escapes %s', (input, expected) => {
    expect(escapeShellSingleQuotes(input)).toBe(expected);
  });
});

describe('pythonStringLiteral', () => {
  test('JSON-compatible literal', () => {
    expect(pythonStringLiteral('ns:name')).toBe('"ns:name"');
    expect(pythonStringLiteral("it's")).toBe('"it\'s"');
  });
});

describe('samplePayloadForTwin', () => {
  test('numeric keeps value, null becomes a sample number', () => {
    const twin: IDittoThing = {
      thingId: 'ns:pump',
      features: {
        temperature: { properties: { value: 21.5 } },
        pressure: { properties: { value: null } },
        ok: { properties: { flag: true } },
        model: { properties: { name: 'x' } },
      },
    };
    const { payload, isSample } = samplePayloadForTwin(twin);
    expect(isSample).toBe(false);
    expect(payload).toEqual({
      temperature: { properties: { value: 21.5 } },
      pressure: { properties: { value: 1 } },
      ok: { properties: { flag: true } },
      model: { properties: { name: 'sample' } },
    });
  });

  test('fresh twin with all-null feature properties -> sample numbers by key', () => {
    const twin: IDittoThing = {
      thingId: 'ns:pump',
      features: { temperature: { properties: { temperature: null } } },
    };
    const { payload } = samplePayloadForTwin(twin);
    expect(payload).toEqual({ temperature: { properties: { temperature: 1 } } });
  });

  test('nested objects preserved', () => {
    const twin: IDittoThing = {
      thingId: 'ns:pump',
      features: { status: { properties: { level: 3, sub: { deep: 1 } } } },
    };
    const { payload } = samplePayloadForTwin(twin);
    expect(payload).toEqual({ status: { properties: { level: 3, sub: { deep: 1 } } } });
  });

  test('no features -> sample field', () => {
    const { payload, isSample } = samplePayloadForTwin({ thingId: 'ns:pump' });
    expect(payload).toEqual({ temperature: 21.5 });
    expect(isSample).toBe(true);
  });

  test('never an empty payload', () => {
    const { payload } = samplePayloadForTwin({ thingId: 'ns:pump', features: { f: null } });
    expect(Object.keys(payload).length).toBeGreaterThan(0);
  });
});

describe('buildDeviceSnippets', () => {
  const twin: IDittoThing = {
    thingId: "ns:pump'1",
    features: { temperature: { properties: { value: 21.5 } } },
  };

  test('plain MQTT, no auth', () => {
    const s = buildDeviceSnippets(twin, { mqttPublicHost: 'broker.local' });
    expect(s.topic).toBe("devices/ns/pump'1/telemetry");
    expect(s.payload).toBe('{"temperature":{"properties":{"value":21.5}}}');
    expect(s.mosquittoPub).toBe(
      `mosquitto_pub -h 'broker.local' -p 1883 -t 'devices/ns/pump'\\''1/telemetry' -m '{"temperature":{"properties":{"value":21.5}}}'`
    );
    expect(s.pythonSdk).toContain('host="broker.local", port=1883');
    expect(s.pythonSdk).toContain('with TelemetryPublisher(MqttConfig(');
    expect(s.pythonSdk).toContain('pub.publish(thing_id, payload, wait=True)');
    expect(s.cli).toContain(
      `python -m openegiz telemetry publish ${escapeShellSingleQuotes(twin.thingId)} --data ${escapeShellSingleQuotes(
        s.payload
      )}`
    );
    expect(mapPlainJsonTelemetry(s.topic, s.payload)).toEqual({
      ok: true,
      thingId: twin.thingId,
      features: twin.features,
    });
    expect(s.cli).toContain('--mqtt-host');
    expect(s.cli).toContain('--mqtt-port');
    expect(s.cli).not.toContain('--mqtt-username');
  });

  test('protects Twin IDs and nested JSON containing shell metacharacters and Unicode', () => {
    const special = 'pump \' $HOME `date` "қазақ"';
    const thingId = `ns:${special}`;
    const snippets = buildDeviceSnippets({
      thingId,
      features: { status: { properties: { nested: { label: special, active: false, missing: null } } } },
    });
    expect(snippets.mosquittoPub).toContain(
      `-t ${escapeShellSingleQuotes(snippets.topic)} -m ${escapeShellSingleQuotes(snippets.payload)}`
    );
    expect(snippets.cli).toContain(
      `${escapeShellSingleQuotes(thingId)} --data ${escapeShellSingleQuotes(snippets.payload)}`
    );
    expect(snippets.pythonSdk).toContain(`thing_id = ${JSON.stringify(thingId)}`);
    expect(snippets.pythonSdk).toContain(`payload = json.loads(${JSON.stringify(snippets.payload)})`);
    expect(JSON.parse(snippets.payload).status.properties.nested).toEqual({
      label: special,
      active: false,
      missing: null,
    });
  });

  test('auth + TLS flags appear', () => {
    const s = buildDeviceSnippets(twin, {
      mqttPublicHost: 'broker.local',
      mqttTls: true,
      mqttAuthRequired: true,
      mqttUsername: 'openegiz',
    });
    expect(s.mosquittoPub).toContain('-u \'openegiz\' -P "$MQTT_PASSWORD"');
    expect(s.mosquittoPub).toContain('--cafile ca.crt');
    expect(s.mosquittoPub).toContain('-p 8883');
    expect(s.pythonSdk).toContain('tls=True');
    expect(s.pythonSdk).toContain('ca_certs="ca.crt"');
    expect(s.pythonSdk).toContain('password=os.environ["MQTT_PASSWORD"]');
    expect(s.cli).toContain('--mqtt-tls');
    expect(s.cli).toContain('--mqtt-ca-certs ca.crt');
    expect(s.cli).toContain('--mqtt-username \'openegiz\' --mqtt-password "$MQTT_PASSWORD"');
  });

  test('default port 1883 without TLS', () => {
    const s = buildDeviceSnippets(twin, {});
    expect(s.mosquittoPub).toContain('-p 1883');
    expect(s.pythonSdk).toContain('port=1883');
  });

  test('passwords never inlined', () => {
    const s = buildDeviceSnippets(twin, { mqttAuthRequired: true, mqttUsername: 'openegiz' });
    expect(s.mosquittoPub).not.toContain('secret');
    expect(s.mosquittoPub).toContain('-P "$MQTT_PASSWORD"');
  });
});
