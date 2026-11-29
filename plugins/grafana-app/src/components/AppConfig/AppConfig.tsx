import React, { useState, ChangeEvent } from 'react';
import { lastValueFrom } from 'rxjs';
import { css } from '@emotion/css';
import { Button, Field, Input, SecretInput, useTheme2, Alert, VerticalGroup } from '@grafana/ui';
import { PluginConfigPageProps, AppPluginMeta, PluginMeta, GrafanaTheme2 } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';

export type JsonData = {
  dittoURL?: string;
  extendedURL?: string;
  dittoUsername?: string;
  dittoDevopsUsername?: string;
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
  const theme = useTheme2();
  const styles = getStyles(theme);

  const [settings, setSettings] = useState<JsonData>({
    dittoURL: jsonData?.dittoURL || '',
    extendedURL: jsonData?.extendedURL || '',
    dittoUsername: jsonData?.dittoUsername || '',
    dittoDevopsUsername: jsonData?.dittoDevopsUsername || '',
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
    let value = event.target.value.trim();
    if ((key === 'dittoURL' || key === 'extendedURL') && value.endsWith('/')) {
      value = value.slice(0, -1);
    }
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const onSecretChange = (key: keyof MySecureJsonData) => (event: ChangeEvent<HTMLInputElement>) => {
    setSecureSettings((prev) => ({ ...prev, [key]: event.target.value }));
  };

  const onResetSecret = (key: keyof MySecureJsonData) => {
    setSecureSettings((prev) => ({ ...prev, [key]: '' }));
  };

  const isSettingsValid = Boolean(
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

    updatePluginAndReload(plugin.meta.id, {
      enabled,
      pinned,
      jsonData: settings,
      secureJsonData: finalSecureJsonData,
    });
  };

  const onTogglePlugin = (shouldEnable: boolean) => {
    updatePluginAndReload(plugin.meta.id, {
      enabled: shouldEnable,
      pinned: shouldEnable,
      jsonData: settings,
    });
  };

  return (
    <div className={styles.container}>
      <div style={{ marginBottom: theme.spacing(4) }}>
        <Alert title={enabled ? 'Plugin Enabled' : 'Plugin Disabled'} severity={enabled ? 'success' : 'warning'}>
          {enabled
            ? 'The OpenEgiz plugin is active and ready to use.'
            : 'Enable this plugin to start interacting with your Eclipse Ditto instance.'}
          <div style={{ marginTop: theme.spacing(2) }}>
            <Button size="sm" variant={enabled ? 'secondary' : 'primary'} onClick={() => onTogglePlugin(!enabled)}>
              {enabled ? 'Disable Plugin' : 'Enable Plugin'}
            </Button>
          </div>
        </Alert>
      </div>

      <div className={styles.sectionCard}>
        <h3 className={styles.sectionTitle}>Connectivity</h3>
        <p className={styles.sectionDescription}>
          Configure the endpoints for your Eclipse Ditto instance. These URLs will be used for all API requests.
        </p>

        <Field label="Eclipse Ditto URL" description="The base API URL for your Ditto instance." required>
          <Input
            width={60}
            value={settings.dittoURL}
            placeholder="https://ditto.example.com"
            onChange={handleChange('dittoURL')}
          />
        </Field>

        <Field label="Extended API URL" description="Endpoint for the OpenEgiz Extended API." required>
          <Input
            width={60}
            value={settings.extendedURL}
            placeholder="https://extended.example.com"
            onChange={handleChange('extendedURL')}
          />
        </Field>
      </div>

      <div className={styles.sectionCard}>
        <h3 className={styles.sectionTitle}>Authentication</h3>
        <p className={styles.sectionDescription}>
          Securely manage Eclipse Ditto credentials. Passwords are encrypted and stored securely within Grafana.
        </p>

        <div className={styles.subTitle}>Standard Access</div>
        <VerticalGroup spacing="none">
          <Field label="Username" required>
            <Input width={40} value={settings.dittoUsername} onChange={handleChange('dittoUsername')} />
          </Field>
          <Field
            label="Password"
            description="If changed, the Basic Auth token will be regenerated."
            invalid={isDittoAuthDesync}
            error={isDittoAuthDesync ? 'Username changed. Please re-enter password to update the hash.' : undefined}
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
          DevOps Access
        </div>
        <VerticalGroup spacing="none">
          <Field label="DevOps Username" required>
            <Input width={40} value={settings.dittoDevopsUsername} onChange={handleChange('dittoDevopsUsername')} />
          </Field>
          <Field
            label="DevOps Password"
            description="If changed, the Basic Auth token will be regenerated."
            invalid={isDevopsAuthDesync}
            error={isDevopsAuthDesync ? 'Username changed. Please re-enter password.' : undefined}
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

      <div className={styles.actionBar}>
        <span style={{ color: theme.colors.text.secondary }}>
          {isDittoAuthDesync || isDevopsAuthDesync
            ? 'Username modified: You must re-enter the password to generate a new token.'
            : isSettingsValid
              ? 'Configuration looks good.'
              : 'Please fill in all required fields.'}
        </span>
        <Button size="lg" variant="primary" onClick={onSave} disabled={!isSettingsValid}>
          Save Configuration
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
