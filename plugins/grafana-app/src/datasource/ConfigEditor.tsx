import React from 'react';
import { DataSourceJsonData, DataSourcePluginOptionsEditorProps } from '@grafana/data';
import { Field, Input, MultiSelect, SecretInput, Select } from '@grafana/ui';

export interface IdentityOptions extends DataSourceJsonData {
  dittoURL?: string;
  extendedURL?: string;
  dittoDevopsUsername?: string;
  forwardToken?: 'access' | 'id';
  groupsClaim?: string;
  adminGroups?: string[];
  oauthPassThru?: boolean;
}

interface SecureOptions {
  dittoDevopsPassword?: string;
}

type Props = DataSourcePluginOptionsEditorProps<IdentityOptions, SecureOptions>;

const tokenOptions = [
  { label: 'Access token', value: 'access' as const },
  { label: 'ID token', value: 'id' as const },
];

export function ConfigEditor({ options, onOptionsChange }: Props) {
  const { jsonData, secureJsonData, secureJsonFields } = options;

  const update = (changes: Partial<IdentityOptions>) =>
    onOptionsChange({ ...options, jsonData: { ...jsonData, oauthPassThru: true, ...changes } });

  return (
    <>
      <Field label="Eclipse Ditto URL" required>
        <Input value={jsonData.dittoURL ?? ''} onChange={(event) => update({ dittoURL: event.currentTarget.value })} />
      </Field>
      <Field label="Extended API URL" required>
        <Input
          value={jsonData.extendedURL ?? ''}
          onChange={(event) => update({ extendedURL: event.currentTarget.value })}
        />
      </Field>
      <Field label="Forwarded token" description="Connection administration always checks the access token.">
        <Select
          options={tokenOptions}
          value={jsonData.forwardToken ?? 'access'}
          onChange={({ value }) => update({ forwardToken: value })}
        />
      </Field>
      <Field label="Groups claim">
        <Input
          value={jsonData.groupsClaim ?? 'groups'}
          onChange={(event) => update({ groupsClaim: event.currentTarget.value })}
        />
      </Field>
      <Field label="Admin groups">
        <MultiSelect
          allowCustomValue
          options={(jsonData.adminGroups ?? ['openegiz-admins']).map((value) => ({ label: value, value }))}
          value={jsonData.adminGroups ?? ['openegiz-admins']}
          onChange={(values) => update({ adminGroups: values.flatMap(({ value }) => (value ? [value] : [])) })}
        />
      </Field>
      <Field label="Ditto devops username">
        <Input
          value={jsonData.dittoDevopsUsername ?? 'devops'}
          onChange={(event) => update({ dittoDevopsUsername: event.currentTarget.value })}
        />
      </Field>
      <Field label="Ditto devops password" required>
        <SecretInput
          value={secureJsonData?.dittoDevopsPassword ?? ''}
          isConfigured={Boolean(secureJsonFields?.dittoDevopsPassword)}
          onChange={(event) =>
            onOptionsChange({
              ...options,
              secureJsonData: { ...secureJsonData, dittoDevopsPassword: event.currentTarget.value },
            })
          }
          onReset={() =>
            onOptionsChange({
              ...options,
              secureJsonFields: { ...secureJsonFields, dittoDevopsPassword: false },
              secureJsonData: { ...secureJsonData, dittoDevopsPassword: '' },
            })
          }
        />
      </Field>
    </>
  );
}
