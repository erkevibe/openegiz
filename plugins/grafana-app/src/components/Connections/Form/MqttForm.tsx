import React, { MouseEvent } from 'react';
import { Field, Input, Switch, InlineLabel, Button } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { MappersSection } from './subcomponents/MappersSection';
import { SourcesSection } from './subcomponents/SourcesSection';
import { TargetsSection } from './subcomponents/TargetsSection';
import { SslSection } from './subcomponents/SslSection';
import { ConnectionData } from 'utils/interfaces/connections';
import { Protocols } from './ConnectionForm.types';
import { initMapping, getInvalidMsg, keys } from './utils/constants';

interface Props {
  connectionData: ConnectionData;
  handlers: any;
  protocol: Protocols;
  isEditMode: boolean;
}

const isInvalid = (value: string) => {
  return value.includes(' ') || value.toLowerCase() !== value;
};

export const MqttForm: React.FC<Props> = ({ connectionData, handlers, protocol, isEditMode }) => {
  const pmOptions = [initMapping].concat(
    connectionData.payloadMapping.map((pm: any) => ({ label: pm.id, value: pm.id }))
  );

  const qosOptions = Array.from({ length: 3 }, (_, i) => ({
    value: i,
    label: i.toLocaleString(),
  }));

  return (
    <div style={{ minHeight: '100%', width: '100%' }}>
      <div style={{ marginBottom: '40px' }}>
        <h4>{t('connections.form.general', 'General information')}</h4>
        <hr style={{ marginBottom: '20px' }} />

        <Field
          label={t('connections.form.identifier', 'Identifier')}
          required={true}
          description={t('connections.form.identifier-help', 'A unique identifier for the connection')}
          invalid={isInvalid(connectionData.id)}
          error={isInvalid(connectionData.id) ? getInvalidMsg() : ''}
        >
          <Input
            id="id"
            name="id"
            required={true}
            value={connectionData.id}
            onChange={handlers.handleOnChangeInput}
            disabled={isEditMode}
          />
        </Field>

        <Field label={t('common.status', 'Status')} description={t('connections.form.status-help', 'Initial connection status')}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <InlineLabel width="auto" transparent style={{ marginRight: '10px' }}>
              {connectionData.initStatus ? t('common.open', 'Open') : t('common.closed', 'Closed')}
            </InlineLabel>
            <Switch
              value={connectionData.initStatus}
              name="initStatus"
              onClick={(e: MouseEvent<HTMLInputElement>) => handlers.handleOnChangeSwitch(e, keys.initStatus)}
            />
          </div>
        </Field>

        <Field label={t('connections.form.host', 'Host URI')} required={true} description={t('connections.form.host-help', 'Host address and port of the broker')}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <InlineLabel transparent width={4} style={{ marginRight: '10px' }}>
              {connectionData.ssl ? 'ssl://' : 'tcp://'}
            </InlineLabel>
            <Input
              id="uri"
              name="uri"
              required={true}
              type="text"
              value={connectionData.uri}
              onChange={handlers.handleOnChangeInput}
            />
          </div>
        </Field>

        <Field label={t('connections.form.auth', 'Authentication')} description={t('connections.form.auth-help', 'Enable username and password authentication')}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <InlineLabel transparent width="auto" style={{ marginRight: '10px' }}>
              {connectionData.hasAuth ? t('common.enabled', 'Enabled') : t('common.disabled', 'Disabled')}
            </InlineLabel>
            <Switch
              value={connectionData.hasAuth}
              onClick={(e: MouseEvent<HTMLInputElement>) => handlers.handleOnChangeSwitch(e, 'hasAuth')}
            />
          </div>
        </Field>

        {connectionData.hasAuth && (
          <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
            <Field label={t('common.username', 'Username')} style={{ flex: 1 }}>
              <Input
                id="username"
                name="username"
                value={connectionData.username || ''}
                onChange={handlers.handleOnChangeInput}
              />
            </Field>
            <Field label={t('common.password', 'Password')} style={{ flex: 1 }}>
              <Input
                id="password"
                name="password"
                type="password"
                value={connectionData.password || ''}
                onChange={handlers.handleOnChangeInput}
              />
            </Field>
          </div>
        )}

        <Field label="SSL" description={t('connections.form.ssl-help', 'SSL required or not')}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <InlineLabel transparent width="auto" style={{ marginRight: '10px' }}>
              {connectionData.ssl ? t('common.enabled', 'Enabled') : t('common.disabled', 'Disabled')}
            </InlineLabel>
            <Switch
              value={connectionData.ssl}
              onClick={(e: MouseEvent<HTMLInputElement>) => handlers.handleOnChangeSwitch(e, keys.ssl)}
            />
          </div>
        </Field>

        {connectionData.ssl && (
          <SslSection
            sslData={connectionData.sslData}
            protocol={protocol}
            onBlur={handlers.handleOnBlurCodeEditorSecondLevel}
          />
        )}
      </div>

      <div style={{ marginBottom: '40px' }}>
        <h4>{t('connections.form.message-mapping', 'Message mapping')}</h4>
        <hr style={{ marginBottom: '20px' }} />
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '15px' }}>
          <Button variant="secondary" onClick={handlers.handleAddMapper}>
            {t('connections.form.add-mapping', 'Add JavaScript mapping')}
          </Button>
        </div>
        <MappersSection
          payloadMapping={connectionData.payloadMapping}
          sources={connectionData.sources}
          targets={connectionData.targets}
          onChange={handlers.handleOnChangeInputInList}
          onBlur={handlers.handleOnBlurCodeEditorPM}
          onRemove={handlers.handleOnClickRemove}
        />
      </div>

      <div style={{ marginBottom: '40px' }}>
        <h4>{t('connections.form.sources', 'Sources')}</h4>
        <hr style={{ marginBottom: '20px' }} />
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '15px' }}>
          <Button variant="secondary" onClick={handlers.handleAddSource}>
            {t('connections.form.add-source', 'Add source')}
          </Button>
        </div>
        <SourcesSection
          sources={connectionData.sources}
          qosOptions={qosOptions}
          pmOptions={pmOptions}
          onInputChange={handlers.handleOnChangeInputInList}
          onSelectChange={handlers.handleOnChangeSelectInList}
          onBlurOthers={handlers.handleOnBlurCodeEditorOthers}
          onRemove={handlers.handleOnClickRemove}
        />
      </div>

      <div style={{ marginBottom: '10px' }}>
        <h4>{t('connections.form.targets', 'Targets')}</h4>
        <hr style={{ marginBottom: '20px' }} />
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '15px' }}>
          <Button variant="secondary" onClick={handlers.handleAddTarget}>
            {t('connections.form.add-target', 'Add target')}
          </Button>
        </div>
        <TargetsSection
          targets={connectionData.targets}
          protocol={protocol}
          qosOptions={qosOptions}
          pmOptions={pmOptions}
          onInputChange={handlers.handleOnChangeInputInList}
          onSelectChange={handlers.handleOnChangeSelectInList}
          onBlurOthers={handlers.handleOnBlurCodeEditorOthers}
          onRemove={handlers.handleOnClickRemove}
        />
      </div>
    </div>
  );
};
