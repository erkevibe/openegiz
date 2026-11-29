import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Button, ClipboardButton, Drawer, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { useLocation, useNavigate } from 'react-router';

import type { IDittoThing } from 'utils/interfaces/dittoThing';
import { buildDeviceSnippets, DeviceSnippetConfig, isSettingEnabled } from 'telemetry/deviceSnippets';

const getStyles = (theme: GrafanaTheme2) => ({
  actions: css`
    display: flex;
    justify-content: flex-end;
  `,
  content: css`
    display: grid;
    gap: ${theme.spacing(2)};
    justify-items: start;
  `,
  code: css`
    width: 100%;
    background: ${theme.colors.background.secondary};
    border-radius: ${theme.shape.borderRadius()};
    padding: ${theme.spacing(2)};
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  `,
});

export function ConnectDevice({ twin, config }: { twin: IDittoThing; config?: DeviceSnippetConfig }) {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const styles = useStyles2(getStyles);
  const params = new URLSearchParams(search);
  const open = params.get('connect') === '1';
  const setOpen = (next: boolean) => {
    if (next) {
      params.set('connect', '1');
    } else {
      params.delete('connect');
    }
    navigate({ search: params.toString(), hash }, { replace: true });
  };

  return (
    <>
      <div className={styles.actions}>
        <Button icon="plug" variant="secondary" data-testid="connect-device-button" onClick={() => setOpen(true)}>
          {t('twins.connect.title', 'Connect a device')}
        </Button>
      </div>
      {open && <ConnectDevicePanel twin={twin} config={config} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ConnectDevicePanel({
  twin,
  config,
  onClose,
}: {
  twin: IDittoThing;
  config?: DeviceSnippetConfig;
  onClose: () => void;
}) {
  const styles = useStyles2(getStyles);
  const [active, setActive] = useState('mqtt');
  let snippets;
  try {
    snippets = buildDeviceSnippets(twin, {
      ...config,
      mqttPublicHost: config?.mqttPublicHost || window.location.hostname,
    });
  } catch {
    return (
      <Drawer title={t('twins.connect.title', 'Connect a device')} onClose={onClose}>
        <div data-testid="connect-device-drawer">
          <Alert
            severity="warning"
            title={t('twins.connect.invalid-id', 'This Twin ID cannot be used in an MQTT topic.')}
          />
        </div>
      </Drawer>
    );
  }

  const tabs = [
    { id: 'mqtt', label: t('twins.connect.tabs.mqtt', 'MQTT'), code: snippets.mosquittoPub },
    { id: 'python', label: t('twins.connect.tabs.python', 'Python SDK'), code: snippets.pythonSdk },
    { id: 'cli', label: t('twins.connect.tabs.cli', 'CLI'), code: snippets.cli },
  ];
  const current = tabs.find(({ id }) => id === active) ?? tabs[0];

  return (
    <Drawer
      title={t('twins.connect.title', 'Connect a device')}
      subtitle={twin.thingId}
      onClose={onClose}
      tabs={
        <TabsBar>
          {tabs.map(({ id, label }) => (
            <Tab key={id} label={label} active={active === id} onChangeTab={() => setActive(id)} />
          ))}
        </TabsBar>
      }
    >
      <div className={styles.content} data-testid="connect-device-drawer">
        <p>
          {t('twins.connect.topic', 'Publish to {{topic}} to send Telemetry to this Twin.', { topic: snippets.topic, interpolation: { escapeValue: false } })}
        </p>
        <p>{t('twins.connect.payload', 'The JSON payload supplies the feature properties to update.')}</p>
        {snippets.payloadIsSample && (
          <p>
            {t(
              'twins.connect.sample-field',
              'This Twin has no features, so the payload uses a sample temperature field.'
            )}
          </p>
        )}
        {isSettingEnabled(config?.mqttAuthRequired) && (
          <p>
            {t('twins.connect.password-env', 'Set the MQTT_PASSWORD environment variable before running the snippet.')}
          </p>
        )}
        {isSettingEnabled(config?.mqttTls) && (
          <p>{t('twins.connect.ca-file', 'Save the broker CA certificate as ca.crt in your working directory.')}</p>
        )}
        <pre className={styles.code} data-testid={`snippet-${current.id}`}>
          {current.code}
        </pre>
        <ClipboardButton getText={() => current.code} size="sm">
          {t('twins.connect.copy', 'Copy snippet')}
        </ClipboardButton>
        <p>{t('twins.connect.live-update', 'The Twin updates live once Telemetry arrives.')}</p>
      </div>
    </Drawer>
  );
}
