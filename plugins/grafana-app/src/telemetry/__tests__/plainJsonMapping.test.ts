import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  CANONICAL_PLAIN_JSON_SCRIPT_SHA256,
  isCanonicalPlainJsonScript,
  mapPlainJsonTelemetry,
  telemetryTopicFor,
} from '../plainJsonMapping';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const COMPOSE_JSON = path.join('deploy', 'compose', 'init', 'mosquitto-plain-json-source-connection.json');
const HELM_TEMPLATE = path.join('charts', 'openegiz', 'templates', 'init-job.yaml');

function readComposeScript(): string {
  const raw = fs.readFileSync(path.join(REPO_ROOT, COMPOSE_JSON), 'utf8');
  const json = JSON.parse(raw);
  return json.mappingDefinitions['plain-json'].options.incomingScript as string;
}

/** Extract the embedded `mosquitto-plain-json-source-connection.json` JSON block from the Helm template. */
function readHelmScript(): string {
  const raw = fs.readFileSync(path.join(REPO_ROOT, HELM_TEMPLATE), 'utf8');
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().startsWith('mosquitto-plain-json-source-connection.json: |'));
  expect(start).toBeGreaterThanOrEqual(0);
  const blockIndent = (lines[start].match(/^\s*/) ?? [''])[0].length;
  const block: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      block.push('');
      continue;
    }
    const indent = (line.match(/^\s*/) ?? [''])[0].length;
    if (indent <= blockIndent) {
      break;
    }
    block.push(line.slice(blockIndent + 2));
  }
  const json = JSON.parse(block.join('\n').replace('{{ "{{ header:mqtt.topic }}" }}', '{{ header:mqtt.topic }}'));
  return json.mappingDefinitions['plain-json'].options.incomingScript as string;
}

function normalise(s: string): string {
  return s.replace(/\r\n/g, '\n').trim();
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** Execute the real deployed script in node:vm with a stub Ditto. */
function runRealScript(script: string, topic: string, textPayload: string): unknown {
  const sandbox: Record<string, unknown> = {
    Ditto: {
      buildDittoProtocolMsg: (...args: unknown[]) => args,
    },
    JSON,
    Object,
    Array,
    __topic: topic,
    __textPayload: textPayload,
  };
  const context = vm.createContext(sandbox);
  const wrapped = `(${script})( { 'mqtt.topic': __topic }, __textPayload, null, 'application/json' )`;
  return vm.runInContext(wrapped, context, {
    timeout: 1000,
  }) as unknown;
}

interface Fixture {
  name: string;
  topic: string;
  payload: string;
}

const FIXTURES: Fixture[] = [
  { name: 'scalar', topic: 'devices/org.openegiz/pump-01/telemetry', payload: '{"temperature": 21.5}' },
  {
    name: 'multiple scalars',
    topic: 'devices/ns/name/telemetry',
    payload: '{"a": 1, "b": "x", "c": true}',
  },
  {
    name: 'bad topic (wrong suffix)',
    topic: 'devices/ns/name/extra',
    payload: '{"temperature": 21.5}',
  },
  {
    name: 'nested object as feature value',
    topic: 'devices/ns/name/telemetry',
    payload: '{"status": {"level": 3, "ok": true}}',
  },
  {
    name: 'explicit properties',
    topic: 'devices/ns/name/telemetry',
    payload: '{"status": {"properties": {"level": 3}}}',
  },
  {
    name: 'nulls dropped',
    topic: 'devices/ns/name/telemetry',
    payload: '{"a": 1, "b": null, "c": {"d": null}}',
  },
  {
    name: 'arrays',
    topic: 'devices/ns/name/telemetry',
    payload: '{"series": [1, 2, null, 3]}',
  },
  { name: 'bad topic (wrong prefix)', topic: 'thing/ns/name/telemetry', payload: '{"a":1}' },
  { name: 'bad topic (too few parts)', topic: 'devices/ns/telemetry', payload: '{"a":1}' },
  { name: 'invalid JSON', topic: 'devices/ns/name/telemetry', payload: '{bad json' },
  { name: 'empty object', topic: 'devices/ns/name/telemetry', payload: '{}' },
  { name: 'all nulls', topic: 'devices/ns/name/telemetry', payload: '{"a": null}' },
];

describe('plain-JSON mapping port vs deployed scripts', () => {
  const composeScript = readComposeScript();
  const helmScript = readHelmScript();

  test('Compose and Helm scripts are identical', () => {
    expect(helmScript).toBe(composeScript);
  });

  test.each([
    ['Compose', composeScript],
    ['Helm', helmScript],
  ])('SHA256 identifies the %s script', (_, script) => {
    expect(CANONICAL_PLAIN_JSON_SCRIPT_SHA256).toBe(sha256Hex(normalise(script)));
    expect(isCanonicalPlainJsonScript(script)).toBe(true);
    expect(isCanonicalPlainJsonScript(script.replace(/\n/g, '\r\n') + '\n')).toBe(true);
    expect(isCanonicalPlainJsonScript(script.replace('/features', '/attributes'))).toBe(false);
    expect(isCanonicalPlainJsonScript(undefined)).toBe(false);
  });

  test.each(FIXTURES)('port matches real script on fixture: $name', ({ topic, payload }) => {
    const real = runRealScript(composeScript, topic, payload);
    const port = mapPlainJsonTelemetry(topic, payload);

    if (real === null) {
      expect(port.ok).toBe(false);
    } else {
      expect(port.ok).toBe(true);
      if (port.ok) {
        // The stub returns the 9 buildDittoProtocolMsg arguments in order.
        expect(Array.isArray(real)).toBe(true);
        const args = real as unknown[];
        const namespace = topic.split('/')[1];
        const name = topic.split('/')[2];
        expect(args[0]).toBe(namespace);
        expect(args[1]).toBe(name);
        expect(args[2]).toBe('things');
        expect(args[3]).toBe('twin');
        expect(args[4]).toBe('commands');
        expect(args[5]).toBe('merge');
        expect(args[6]).toBe('/features');
        expect(args[7]).toEqual({ 'content-type': 'application/merge-patch+json' });
        expect(args[8]).toEqual(port.features);
        expect(port.thingId).toBe(`${namespace}:${name}`);
      }
    }
  });
});

describe('telemetryTopicFor', () => {
  test('valid id', () => {
    expect(telemetryTopicFor('org.openegiz:pump-01')).toBe('devices/org.openegiz/pump-01/telemetry');
  });
  test('generated child Twin id keeps the colons in the name', () => {
    const topic = telemetryTopicFor('org.openegiz:line-1:pump-2');
    expect(topic).toBe('devices/org.openegiz/line-1:pump-2/telemetry');
    const mapped = mapPlainJsonTelemetry(topic, '{"temperature": 1}');
    expect(mapped).toEqual({ ok: true, thingId: 'org.openegiz:line-1:pump-2', features: { temperature: { properties: { value: 1 } } } });
  });
  test.each([
    ['no colon', 'nsname'],
    ['empty namespace', ':name'],
    ['empty name', 'ns:'],
    ['slash in name', 'ns:na/me'],
    ['plus', 'ns:na+me'],
    ['hash', 'ns:na#me'],
  ])('rejects %s', (_name, id) => {
    expect(() => telemetryTopicFor(id as string)).toThrow();
  });
});
