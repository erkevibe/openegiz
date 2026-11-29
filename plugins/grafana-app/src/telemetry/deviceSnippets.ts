import type { IDittoThing } from 'utils/interfaces/dittoThing';
import { telemetryTopicFor } from './plainJsonMapping';

export interface DeviceSnippetConfig {
  /** Public MQTT host; the drawer supplies the Grafana hostname by default. */
  mqttPublicHost?: string;
  /** Public MQTT port; defaults to 1883, or 8883 when TLS. */
  mqttPublicPort?: number | string;
  /** Use MQTTS with a CA file. */
  mqttTls?: boolean | string;
  /** Broker requires username/password. */
  mqttAuthRequired?: boolean | string;
  /** MQTT username; defaults to `openegiz`. */
  mqttUsername?: string;
}

export interface DeviceSnippets {
  topic: string;
  payload: string;
  mosquittoPub: string;
  pythonSdk: string;
  cli: string;
  /** True when the payload is the built-in sample field (Twin has no features). */
  payloadIsSample: boolean;
}

/** POSIX shell single-quote escaping: ' -> '\'' */
export function escapeShellSingleQuotes(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** JSON-compatible Python string literal for user-controlled values. */
export function pythonStringLiteral(value: string): string {
  return JSON.stringify(value);
}

function sampleValue(value: unknown): unknown {
  if (value == null) {
    return 1;
  }
  if (typeof value === 'boolean') {
    return true;
  }
  return typeof value === 'string' ? 'sample' : value;
}

export function samplePayloadForTwin(twin: IDittoThing): { payload: Record<string, unknown>; isSample: boolean } {
  const entries = Object.entries<{ properties?: Record<string, unknown> } | null>(twin.features ?? {});
  if (entries.length === 0) {
    return { payload: { temperature: 21.5 }, isSample: true };
  }

  const payload = Object.fromEntries(
    entries.map(([key, feature]) => {
      const properties = Object.entries(feature?.properties ?? {});
      return [
        key,
        {
          properties: Object.fromEntries(
            properties.length ? properties.map(([name, value]) => [name, sampleValue(value)]) : [['value', 1]]
          ),
        },
      ];
    })
  );
  return { payload, isSample: false };
}

/**
 * Settings flag that may come from provisioning, where Grafana interpolates
 * environment variables as strings ("true" / "false").
 */
export const isSettingEnabled = (value: unknown): boolean => value === true || value === 'true';

/** Build all copy-pasteable snippets for one Twin. Never produces an empty payload. */
export function buildDeviceSnippets(twin: IDittoThing, cfg: DeviceSnippetConfig = {}): DeviceSnippets {
  const topic = telemetryTopicFor(twin.thingId);
  const { payload, isSample } = samplePayloadForTwin(twin);
  const payloadText = JSON.stringify(payload);

  const tls = isSettingEnabled(cfg.mqttTls);
  const host = cfg.mqttPublicHost || 'localhost';
  const port = Number(cfg.mqttPublicPort);
  const brokerPort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : tls ? 8883 : 1883;
  const username = cfg.mqttUsername || 'openegiz';
  const authRequired = isSettingEnabled(cfg.mqttAuthRequired);

  const parts: string[] = ['mosquitto_pub', '-h', escapeShellSingleQuotes(host), '-p', String(brokerPort)];
  if (authRequired) {
    parts.push('-u', escapeShellSingleQuotes(username), '-P', '"$MQTT_PASSWORD"');
  }
  if (tls) {
    parts.push('--cafile', 'ca.crt');
  }
  parts.push('-t', escapeShellSingleQuotes(topic), '-m', escapeShellSingleQuotes(payloadText));
  const mosquittoPub = parts.join(' ');

  const pyConfig: string[] = [`host=${pythonStringLiteral(host)}`, `port=${brokerPort}`];
  if (authRequired) {
    pyConfig.push(`username=${pythonStringLiteral(username)}`, 'password=os.environ["MQTT_PASSWORD"]');
  }
  if (tls) {
    pyConfig.push('tls=True', 'ca_certs="ca.crt"');
  }
  const pythonSdk = [
    'import json',
    ...(authRequired ? ['import os'] : []),
    'from openegiz import MqttConfig, TelemetryPublisher',
    '',
    `thing_id = ${pythonStringLiteral(twin.thingId)}`,
    `payload = json.loads(${pythonStringLiteral(payloadText)})`,
    `with TelemetryPublisher(MqttConfig(${pyConfig.join(', ')})) as pub:`,
    '    pub.publish(thing_id, payload, wait=True)',
  ].join('\n');

  const cliParts: string[] = ['python', '-m', 'openegiz', 'telemetry', 'publish'];
  cliParts.push(escapeShellSingleQuotes(twin.thingId), '--data', escapeShellSingleQuotes(payloadText));
  cliParts.push('--mqtt-host', escapeShellSingleQuotes(host), '--mqtt-port', String(brokerPort));
  if (authRequired) {
    cliParts.push('--mqtt-username', escapeShellSingleQuotes(username), '--mqtt-password', '"$MQTT_PASSWORD"');
  }
  if (tls) {
    cliParts.push('--mqtt-tls', '--mqtt-ca-certs', 'ca.crt');
  }
  const cli = cliParts.join(' ');

  return { topic, payload: payloadText, mosquittoPub, pythonSdk, cli, payloadIsSample: isSample };
}
