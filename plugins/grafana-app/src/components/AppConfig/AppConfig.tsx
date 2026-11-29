import React, { useState, ChangeEvent } from 'react';
import { lastValueFrom } from 'rxjs';
import { css } from '@emotion/css';
import { Button, Field, Input, SecretInput, useTheme2, Alert, VerticalGroup, Checkbox } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { PluginConfigPageProps, AppPluginMeta, PluginMeta, GrafanaTheme2 } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import { isSettingEnabled } from 'telemetry/deviceSnippets';
import { DEFAULT_TELEMETRY_DATASOURCE_UID } from 'telemetry/historySource';

import { configureProxyRoutes, ProxySettings } from 'services/FetchService';

export type JsonData = ProxySettings & {
  dittoURL?: string;
  extendedURL?: string;
  dittoUsername?: string;
  dittoDevopsUsername?: string;
  mqttPublicHost?: string;
  mqttPublicPort?: number | string;
  mqttTls?: boolean | string;
  mqttAuthRequired?: boolean | string;
  mqttUsername?: string;
  telemetryDatasourceUid?: string;
};

export type MySecureJsonData = {
  dittoPassword?: string;
  dittoBasicAuth?: string;
  dittoDevopsPassword?: string;
  dittoDevopsBasicAuth?: string;
};

type MySecureJsonDataFlags = {
  [K in keyof MySecureJsonData]?: boolean;
};

interface MyPluginMeta extends AppPluginMeta<JsonData> {
  secureJsonData?: MySecureJsonDataFlags;
}

export interface Props extends PluginConfigPageProps<MyPluginMeta> {}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css`
    padding-bottom: ${theme.spacing(4)};
  `,
  sectionCard: css`
    background: ${theme.colors.background.secondary};
    padding: ${theme.spacing(3)};
    border-radius: ${theme.shape.borderRadius()};
    margin-bottom: ${theme.spacing(3)};
    border: 1px solid ${theme.colors.border.weak};
  `,
  sectionTitle: css`
    font-size: ${theme.typography.h4.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    margin-bottom: ${theme.spacing(1)};
    color: ${theme.colors.text.primary};
  `,
  sectionDescription: css`
    color: ${theme.colors.text.secondary};
    margin-bottom: ${theme.spacing(3)};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  subTitle: css`
    font-size: ${theme.typography.h5.fontSize};
    margin-top: ${theme.spacing(2)};
    margin-bottom: ${theme.spacing(2)};
    color: ${theme.colors.text.primary};
    border-bottom: 1px solid ${theme.colors.border.weak};
    padding-bottom: ${theme.spacing(1)};
  `,
  actionBar: css`
    margin-top: ${theme.spacing(4)};
    display: flex;
    justify-content: space-between;
    align-items: center;
  `,
});

const AppConfig = ({ plugin }: Props) => {
  const { enabled, pinned, jsonData, secureJsonFields } = plugin.meta;
  configureProxyRoutes(jsonData);
  const oidc = jsonData?.authMode === 'oidc';
  const theme = useTheme2();
  const styles = getStyles(theme);

  const [settings, setSettings] = useState<JsonData>({
    ...jsonData,
    dittoURL: jsonData?.dittoURL || '',
    extendedURL: jsonData?.extendedURL || '',
    dittoUsername: jsonData?.dittoUsername || '',
    dittoDevopsUsername: jsonData?.dittoDevopsUsername || '',
    mqttPublicHost: jsonData?.mqttPublicHost || '',
    mqttPublicPort: jsonData?.mqttPublicPort ?? '',
    mqttTls: isSettingEnabled(jsonData?.mqttTls),
    mqttAuthRequired: isSettingEnabled(jsonData?.mqttAuthRequired),
    mqttUsername: jsonData?.mqttUsername || '',
    telemetryDatasourceUid: jsonData?.telemetryDatasourceUid || DEFAULT_TELEMETRY_DATASOURCE_UID,
  });

  const [secureSettings, setSecureSettings] = useState<MySecureJsonData>({});

  const [initialUsernames] = useState({
    ditto: jsonData?.dittoUsername || '',
    devops: jsonData?.dittoDevopsUsername || '',
  });

  const isDittoAuthDesync = settings.dittoUsername !== initialUsernames.ditto && !secureSettings.dittoPassword;
  const isDevopsAuthDesync =
    settings.dittoDevopsUsername !== initialUsernames.devops && !secureSettings.dittoDevopsPassword;

  const handleChange = (key: keyof JsonData) => (event: ChangeEvent<HTMLInputElement>) => {
    let value: string | number = event.target.value.trim();
    if ((key === 'dittoURL' || key === 'extendedURL') && typeof value === 'string' && value.endsWith('/')) {
      value = value.slice(0, -1);
    }
    if (key === 'mqttPublicPort') {
      value = value === '' ? '' : Number(value);
    }
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleBoolChange = (key: 'mqttTls' | 'mqttAuthRequired') => (event: ChangeEvent<HTMLInputElement>) => {
    setSettings((prev) => ({ ...prev, [key]: event.target.checked }));
  };

  const onSecretChange = (key: keyof MySecureJsonData) => (event: ChangeEvent<HTMLInputElement>) => {
    setSecureSettings((prev) => ({ ...prev, [key]: event.target.value }));
  };

  const onResetSecret = (key: keyof MySecureJsonData) => {
    setSecureSettings((prev) => ({ ...prev, [key]: '' }));
  };

  const port = Number(settings.mqttPublicPort);
  const invalidPort = settings.mqttPublicPort !== '' && (!Number.isInteger(port) || port < 1 || port > 65535);
  const isSettingsValid =
    !invalidPort &&
    Boolean(
      settings.dittoURL &&
        settings.extendedURL &&
        settings.dittoUsername &&
        ((secureJsonFields?.dittoPassword && !isDittoAuthDesync) || secureSettings.dittoPassword)
    );

  const onSave = () => {
    const finalSecureJsonData: MySecureJsonData = { ...secureSettings };

    if (settings.dittoUsername && secureSettings.dittoPassword) {
      finalSecureJsonData.dittoBasicAuth = btoa(`${settings.dittoUsername}:${secureSettings.dittoPassword}`);
    }

    if (settings.dittoDevopsUsername && secureSettings.dittoDevopsPassword) {
      finalSecureJsonData.dittoDevopsBasicAuth = btoa(
        `${settings.dittoDevopsUsername}:${secureSettings.dittoDevopsPassword}`
      );
    }

    // Merge into existing jsonData and keep all secure fields (never replace wholesale).
    const mergedJsonData: JsonData = { ...jsonData, ...settings };

    updatePluginAndReload(plugin.meta.id, {
      enabled,
      pinned,
      jsonData: mergedJsonData,
      secureJsonData: finalSecureJsonData,
    });
  };

  const onTogglePlugin = (shouldEnable: boolean) => {
    updatePluginAndReload(plugin.meta.id, {
      enabled: shouldEnable,
      pinned: shouldEnable,
      jsonData: oidc ? jsonData : { ...jsonData, ...settings },
    });
  };

  return (
    <div className={styles.container}>
      <div style={{ marginBottom: theme.spacing(4) }}>
        <Alert title={
            enabled
              ? t('config.status.enabled', 'Plugin enabled')
              : t('config.status.disabled', 'Plugin disabled')
          } severity={enabled ? 'success' : 'warning'}>
          {enabled
            ? t('config.status.active', 'The OpenEgiz plugin is active and ready to use.')
            : t('config.status.enable-help', 'Enable this plugin to start interacting with your Eclipse Ditto instance.')}
          <div style={{ marginTop: theme.spacing(2) }}>
            <Button size="sm" variant={enabled ? 'secondary' : 'primary'} onClick={() => onTogglePlugin(!enabled)}>
              {enabled
                ? t('config.status.disable', 'Disable plugin')
                : t('config.status.enable', 'Enable plugin')}
            </Button>
          </div>
        </Alert>
      </div>

      <Field label={t('config.auth-mode.label', 'Auth Mode')}>
        <Input
          readOnly
          value={oidc ? t('config.auth-mode.oidc', 'Per-user OIDC') : t('config.auth-mode.shared', 'Shared credential')}
        />
      </Field>

      <div className={styles.sectionCard} hidden={oidc}>
        <h3 className={styles.sectionTitle}>{t('config.connectivity.title', 'Connectivity')}</h3>
        <p className={styles.sectionDescription}>
          {t('config.connectivity.description', 'Configure the endpoints for your Eclipse Ditto instance. These URLs will be used for all API requests.')}
        </p>

        <Field label={t('config.connectivity.ditto-url', 'Eclipse Ditto URL')} description={t('config.connectivity.ditto-url-help', 'The base API URL for your Ditto instance.')} required>
          <Input
            width={60}
            value={settings.dittoURL}
            placeholder="https://ditto.example.com"
            onChange={handleChange('dittoURL')}
          />
        </Field>

        <Field label={t('config.connectivity.extended-url', 'Extended API URL')} description={t('config.connectivity.extended-url-help', 'Endpoint for the OpenEgiz Extended API.')} required>
          <Input
            width={60}
            value={settings.extendedURL}
            placeholder="https://extended.example.com"
            onChange={handleChange('extendedURL')}
          />
        </Field>
      </div>

      <div className={styles.sectionCard} hidden={oidc}>
        <h3 className={styles.sectionTitle}>{t('config.auth.title', 'Authentication')}</h3>
        <p className={styles.sectionDescription}>
          {t('config.auth.description', 'Securely manage Eclipse Ditto credentials. Passwords are encrypted and stored securely within Grafana.')}
        </p>

        <div className={styles.subTitle}>{t('config.auth.standard', 'Standard access')}</div>
        <VerticalGroup spacing="none">
          <Field label={t('common.username', 'Username')} required>
            <Input width={40} value={settings.dittoUsername} onChange={handleChange('dittoUsername')} />
          </Field>
          <Field
            label={t('common.password', 'Password')}
            description={t('config.auth.token-help', 'If changed, the Basic Auth token will be regenerated.')}
            invalid={isDittoAuthDesync}
            error={
              isDittoAuthDesync
                ? t('config.auth.reenter', 'Username changed. Please re-enter the password.')
                : undefined
            }
            required
          >
            <SecretInput
              width={40}
              value={secureSettings.dittoPassword}
              isConfigured={Boolean(secureJsonFields?.dittoPassword)}
              onChange={onSecretChange('dittoPassword')}
              onReset={() => onResetSecret('dittoPassword')}
            />
          </Field>
        </VerticalGroup>

        <div className={styles.subTitle} style={{ marginTop: theme.spacing(4) }}>
          {t('config.auth.devops', 'DevOps access')}
        </div>
        <VerticalGroup spacing="none">
          <Field label={t('config.auth.devops-username', 'DevOps Username')} required>
            <Input width={40} value={settings.dittoDevopsUsername} onChange={handleChange('dittoDevopsUsername')} />
          </Field>
          <Field
            label={t('config.auth.devops-password', 'DevOps Password')}
            description={t('config.auth.token-help', 'If changed, the Basic Auth token will be regenerated.')}
            invalid={isDevopsAuthDesync}
            error={
              isDevopsAuthDesync
                ? t('config.auth.reenter', 'Username changed. Please re-enter the password.')
                : undefined
            }
            required
          >
            <SecretInput
              width={40}
              value={secureSettings.dittoDevopsPassword}
              isConfigured={Boolean(secureJsonFields?.dittoDevopsPassword)}
              onChange={onSecretChange('dittoDevopsPassword')}
              onReset={() => onResetSecret('dittoDevopsPassword')}
            />
          </Field>
        </VerticalGroup>
      </div>

      <div className={styles.sectionCard} hidden={oidc}>
        <h3 className={styles.sectionTitle}>{t('config.telemetry.title', 'Telemetry & devices')}</h3>
        <p className={styles.sectionDescription}>
          {t(
            'config.telemetry.description',
            'Configure device connection snippets and the datasource for Telemetry sparklines.'
          )}
        </p>

        <Field
          label={t('config.telemetry.public-host', 'MQTT public host')}
          description={t('config.telemetry.public-host-description', 'Defaults to this Grafana host.')}
        >
          <Input
            width={40}
            value={settings.mqttPublicHost}
            placeholder={typeof window !== 'undefined' ? window.location.hostname : 'localhost'}
            onChange={handleChange('mqttPublicHost')}
          />
        </Field>

        <Field
          invalid={invalidPort}
          error={invalidPort ? t('config.telemetry.invalid-port', 'Enter a port from 1 to 65535.') : undefined}
          label={t('config.telemetry.public-port', 'MQTT public port')}
          description={t(
            'config.telemetry.public-port-description',
            '1883 plain, 8883 with TLS. Leave empty for the default.'
          )}
        >
          <Input
            width={20}
            type="number"
            value={settings.mqttPublicPort ?? ''}
            placeholder={settings.mqttTls ? '8883' : '1883'}
            onChange={handleChange('mqttPublicPort')}
          />
        </Field>

        <Field label={t('config.telemetry.tls', 'Use TLS (MQTTS)')}>
          <Checkbox
            id="appcfg-mqtt-tls"
            checked={Boolean(settings.mqttTls)}
            label={t('config.telemetry.tls-label', 'Use a CA file to verify the broker')}
            onChange={handleBoolChange('mqttTls')}
          />
        </Field>

        <Field label={t('config.telemetry.auth', 'Broker authentication')}>
          <Checkbox
            id="appcfg-mqtt-auth"
            checked={Boolean(settings.mqttAuthRequired)}
            label={t('config.telemetry.auth-label', 'Require username and password')}
            onChange={handleBoolChange('mqttAuthRequired')}
          />
        </Field>

        <Field label={t('config.telemetry.username', 'MQTT username')}>
          <Input
            width={30}
            value={settings.mqttUsername}
            placeholder="openegiz"
            onChange={handleChange('mqttUsername')}
          />
        </Field>

        <Field
          label={t('config.telemetry.datasource', 'Telemetry datasource UID')}
          description={t(
            'config.telemetry.datasource-description',
            'PostgreSQL (TimescaleDB) datasource used for Telemetry sparklines.'
          )}
        >
          <Input
            width={40}
            value={settings.telemetryDatasourceUid}
            placeholder={DEFAULT_TELEMETRY_DATASOURCE_UID}
            onChange={handleChange('telemetryDatasourceUid')}
          />
        </Field>
      </div>

      <div className={styles.actionBar} style={oidc ? { display: 'none' } : undefined}>
        <span style={{ color: theme.colors.text.secondary }}>
          {isDittoAuthDesync || isDevopsAuthDesync
            ? t('config.save.reenter', 'Username modified: You must re-enter the password to generate a new token.')
            : isSettingsValid
            ? t('config.save.valid', 'Configuration looks good.')
            : t('config.save.incomplete', 'Please fill in all required fields.')}
        </span>
        <Button size="lg" variant="primary" onClick={onSave} disabled={!isSettingsValid}>
          {t('config.save.button', 'Save configuration')}
        </Button>
      </div>
    </div>
  );
};

export default AppConfig;

const updatePluginAndReload = async (pluginId: string, data: Partial<PluginMeta<JsonData>>) => {
  try {
    await updatePlugin(pluginId, data);
    window.location.reload();
  } catch (e) {
    console.error('Error while updating the plugin', e);
  }
};

export const updatePlugin = async (pluginId: string, data: Partial<PluginMeta>) => {
  const response = await getBackendSrv().fetch({
    url: `/api/plugins/${pluginId}/settings`,
    method: 'POST',
    data,
  });
  return lastValueFrom(response);
};
