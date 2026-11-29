import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Field, Input, TextArea, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { isCanonicalPlainJsonScript, mapPlainJsonTelemetry, PlainJsonMapResult } from 'telemetry/plainJsonMapping';

type MappingDefinition = {
  mappingEngine: string;
  options?: { incomingScript?: string };
};

type Props = {
  connection: {
    connectionStatus?: string;
    mappingDefinitions?: Record<string, MappingDefinition>;
    sources?: Array<{ addresses: string[]; payloadMapping?: string[] }>;
  };
  metrics?: unknown;
  status?: unknown;
};

type InboundMetrics = {
  connectionMetrics?: {
    inbound?: Record<string, { success?: { PT24H?: number }; failure?: { PT24H?: number } }>;
  };
};

const getStyles = (theme: GrafanaTheme2) => ({
  card: css`
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.borderRadius()};
    background: ${theme.colors.background.secondary};
    padding: ${theme.spacing(2)};
    margin-bottom: ${theme.spacing(2)};
  `,
  mapper: css`
    margin-top: ${theme.spacing(2)};
  `,
  code: css`
    background: ${theme.colors.background.primary};
    border-radius: ${theme.shape.borderRadius()};
    padding: ${theme.spacing(1)};
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  `,
});

function PayloadTest() {
  const styles = useStyles2(getStyles);
  const [topic, setTopic] = useState('devices/<ns>/<name>/telemetry');
  const [payload, setPayload] = useState('{"temperature": 21.5}');
  const [result, setResult] = useState<PlainJsonMapResult>();

  const reasonText = {
    'missing-input': t('connections.mapping.errors.missing-input', 'Enter an MQTT topic and a JSON payload.'),
    'topic-format': t('connections.mapping.errors.topic-format', 'Use the topic format devices/<ns>/<name>/telemetry.'),
    'topic-parts': t('connections.mapping.errors.topic-parts', 'The topic requires a namespace and a name.'),
    'invalid-json': t('connections.mapping.errors.invalid-json', 'The payload is invalid JSON.'),
    'not-object': t('connections.mapping.errors.not-object', 'The payload must be a JSON object.'),
    'empty-features': t(
      'connections.mapping.errors.empty-features',
      'The payload has no feature values after removing nulls and empty containers.'
    ),
  };

  return (
    <>
      <Field label={t('connections.mapping.test.topic', 'MQTT topic')}>
        <Input
          value={topic}
          onChange={(event) => {
            setTopic(event.currentTarget.value);
            setResult(undefined);
          }}
        />
      </Field>
      <Field label={t('connections.mapping.test.payload', 'JSON payload')}>
        <TextArea
          rows={4}
          value={payload}
          onChange={(event) => {
            setPayload(event.currentTarget.value);
            setResult(undefined);
          }}
        />
      </Field>
      <Button size="sm" onClick={() => setResult(mapPlainJsonTelemetry(topic, payload))}>
        {t('connections.mapping.test.run', 'Test a payload')}
      </Button>
      <p>{t('connections.mapping.test.note', 'The test previews the feature merge without sending any messages.')}</p>
      {result && (
        <div role="status">
          {result.ok ? (
            <>
              <p>{t('connections.mapping.test.target', 'Target Twin {{id}}', { id: result.thingId, interpolation: { escapeValue: false } })}</p>
              <pre className={styles.code}>{JSON.stringify(result.features, null, 2)}</pre>
            </>
          ) : (
            <p>
              {t('connections.mapping.test.dropped', 'Ditto would drop this payload. {{reason}}', {
                reason: reasonText[result.reason],
                interpolation: { escapeValue: false },
              })}
            </p>
          )}
        </div>
      )}
    </>
  );
}

export function PayloadMappingCard({ connection, metrics, status }: Props) {
  const styles = useStyles2(getStyles);
  const mappers = Object.entries(connection.mappingDefinitions ?? {}).filter(
    ([, definition]) => definition.mappingEngine?.toLowerCase() === 'javascript'
  );
  if (!mappers.length) {
    return null;
  }

  const liveStatus = (status as { liveStatus?: unknown } | undefined)?.liveStatus;
  const connectionStatus = typeof liveStatus === 'string' ? liveStatus : connection.connectionStatus;
  const inbound = (metrics as InboundMetrics | undefined)?.connectionMetrics?.inbound;
  const counters = [
    { key: 'consumed', label: t('connections.mapping.consumed', 'Consumed') },
    { key: 'mapped', label: t('connections.mapping.mapped', 'Mapped') },
    { key: 'dropped', label: t('connections.mapping.dropped', 'Dropped') },
  ].flatMap(({ key, label }) => {
    const metric = inbound?.[key];
    const values = [metric?.success?.PT24H, metric?.failure?.PT24H].filter((value) => typeof value === 'number');
    return values.length ? [{ key, label, count: values.reduce((total, value) => total + value, 0) }] : [];
  });

  return (
    <section className={styles.card} data-testid="payload-mapping-card">
      <h3>{t('connections.mapping.title', 'Payload mapping')}</h3>
      {connectionStatus && (
        <p>{t('connections.mapping.status', 'Connection status: {{status}}', { status: connectionStatus, interpolation: { escapeValue: false } })}</p>
      )}
      {counters.length > 0 && (
        <>
          <p>{t('connections.mapping.metrics-window', 'Inbound messages in the last 24 hours')}</p>
          <ul>
            {counters.map(({ key, label, count }) => (
              <li key={key}>
                {label} {count}
              </li>
            ))}
          </ul>
        </>
      )}
      {mappers.map(([alias, definition]) => {
        const addresses = (connection.sources ?? [])
          .filter(({ payloadMapping }) => payloadMapping?.includes(alias))
          .flatMap(({ addresses }) => addresses);
        return (
          <div className={styles.mapper} key={alias}>
            <p>
              {t('connections.mapping.alias-engine', 'Mapper {{alias}} · {{engine}}', {
                alias,
                engine: definition.mappingEngine,
                interpolation: { escapeValue: false },
              })}
            </p>
            {addresses.length > 0 && (
              <p>
                {t('connections.mapping.sources', 'Source addresses: {{addresses}}', {
                  addresses: addresses.join(', '),
                  interpolation: { escapeValue: false },
                })}
              </p>
            )}
            {isCanonicalPlainJsonScript(definition.options?.incomingScript) ? (
              <>
                <h4>{t('connections.mapping.canonical', 'OpenEgiz plain-JSON mapping')}</h4>
                <PayloadTest />
              </>
            ) : (
              <p>{t('connections.mapping.custom', 'Custom mapping script: in-browser test is not available')}</p>
            )}
          </div>
        );
      })}
    </section>
  );
}
