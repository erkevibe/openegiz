import { sha256 } from 'js-sha256';

/**
 * Shared plain-JSON Telemetry mapping (Track A).
 *
 * Faithful TypeScript port of the Ditto connection `incomingScript` defined in:
 * - deploy/compose/init/mosquitto-plain-json-source-connection.json
 * - charts/openegiz/templates/init-job.yaml (key mosquitto-plain-json-source-connection.json)
 *
 * The Jest test in __tests__/plainJsonMapping.test.ts executes the real deployed
 * scripts in node:vm and asserts this port produces identical results.
 */

export type PlainJsonMapResult =
  | { ok: true; thingId: string; features: Record<string, unknown> }
  | {
      ok: false;
      reason: 'missing-input' | 'topic-format' | 'topic-parts' | 'invalid-json' | 'not-object' | 'empty-features';
    };

/**
 * Build `devices/<namespace>/<name>/telemetry` from a thingId `<namespace>:<name>`.
 * The name may contain further colons (the Extended API names child Twins
 * `<namespace>:<parent>:<child>`); the deployed mapping keeps them.
 */
export function telemetryTopicFor(thingId: string): string {
  if (typeof thingId !== 'string' || !thingId.includes(':')) {
    throw new Error(`thingId must be '<namespace>:<name>', got ${JSON.stringify(thingId)}`);
  }
  const split = thingId.indexOf(':');
  const namespace = thingId.slice(0, split);
  const name = thingId.slice(split + 1);
  if (!namespace || !name) {
    throw new Error(`thingId must be '<namespace>:<name>', got ${JSON.stringify(thingId)}`);
  }
  for (const part of [namespace, name]) {
    if (part.includes('/') || part.includes('+') || part.includes('#')) {
      throw new Error(`thingId parts must not contain '/', '+' or '#': ${JSON.stringify(thingId)}`);
    }
  }
  return `devices/${namespace}/${name}/telemetry`;
}

/** Mirrors the `sanitize` helper in the deployed incomingScript. */
function sanitize(val: unknown): unknown | undefined {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (Array.isArray(val)) {
    const arr: unknown[] = [];
    for (const elem of val) {
      const cleaned = sanitize(elem);
      if (cleaned !== undefined) {
        arr.push(cleaned);
      }
    }
    return arr.length > 0 ? arr : undefined;
  }
  if (typeof val === 'object') {
    const clean: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>)) {
      const v = sanitize((val as Record<string, unknown>)[k]);
      if (v !== undefined) {
        clean[k] = v;
      }
    }
    return Object.keys(clean).length > 0 ? clean : undefined;
  }
  return val;
}

/**
 * Port of the deployed `incomingScript` (payload mapper alias `plain-json`).
 * Maps a plain-JSON telemetry payload published on `devices/<ns>/<name>/telemetry`
 * to the Ditto merge-patch on `/features`, or explains why it would be dropped.
 */
export function mapPlainJsonTelemetry(topic: string, payloadText: string): PlainJsonMapResult {
  if (!topic || !payloadText) {
    return { ok: false, reason: 'missing-input' };
  }
  const parts = topic.split('/');
  if (parts.length !== 4 || parts[0] !== 'devices' || parts[3] !== 'telemetry') {
    return { ok: false, reason: 'topic-format' };
  }
  const namespace = parts[1];
  const name = parts[2];
  if (!namespace || !name) {
    return { ok: false, reason: 'topic-parts' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not-object' };
  }
  const input = parsed as Record<string, unknown>;
  const features: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const raw = input[key];
    if (raw === null || raw === undefined) {
      continue;
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      const rawObj = raw as Record<string, unknown>;
      const props = rawObj.properties;
      if (
        Object.prototype.hasOwnProperty.call(rawObj, 'properties') &&
        props !== null &&
        typeof props === 'object' &&
        !Array.isArray(props)
      ) {
        const cleanedFeature = sanitize(raw);
        if (cleanedFeature !== undefined) {
          features[key] = cleanedFeature;
        }
      } else {
        const cleanedProps = sanitize(raw);
        if (cleanedProps !== undefined) {
          features[key] = { properties: cleanedProps };
        }
      }
    } else {
      const cleanedScalar = sanitize(raw);
      if (cleanedScalar !== undefined) {
        features[key] = { properties: { value: cleanedScalar } };
      }
    }
  }
  if (Object.keys(features).length === 0) {
    return { ok: false, reason: 'empty-features' };
  }
  return { ok: true, thingId: `${namespace}:${name}`, features };
}

/** sha256 of the canonical plain-JSON incomingScript, whitespace-normalised. */
export const CANONICAL_PLAIN_JSON_SCRIPT_SHA256 = 'f7e9430db859cd5ad8b2e89fe62da82d57d90c2f5cec2e2a08e152e2f4759ec3';

/** Compare the script digest, preserving whitespace within JavaScript strings. */
export function isCanonicalPlainJsonScript(script: string | undefined): boolean {
  return (
    typeof script === 'string' && sha256(script.replace(/\r\n/g, '\n').trim()) === CANONICAL_PLAIN_JSON_SCRIPT_SHA256
  );
}
