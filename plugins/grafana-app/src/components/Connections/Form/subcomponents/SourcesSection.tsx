// src/components/ConnectionForm/components/FormSections/SourcesSection.tsx
import React, { Fragment, FormEvent } from 'react'
import { Alert, Button, CodeEditor, Field, Input, Select } from '@grafana/ui'
import { t } from '@grafana/i18n';
import { SelectableValue } from '@grafana/data'
import { SourceData } from 'utils/interfaces/connections'
import { SelectData } from 'utils/interfaces/select'
import { keys, getRememberPayload } from '../utils/constants'

interface Props {
    sources: SourceData[]
    qosOptions: SelectData[]
    pmOptions: SelectData[]
    onInputChange: (event: FormEvent<HTMLInputElement>, key: string, idx: number) => void
    onSelectChange: (e: SelectableValue<any>, key: string, name: string, idx: number) => void
    onBlurOthers: (c: string, idx: number, key: string) => void
    onRemove: (key: string, idx: number) => void
}

export const SourcesSection: React.FC<Props> = ({ sources, qosOptions, pmOptions, onInputChange, onSelectChange, onBlurOthers, onRemove }) => {
    return (
        <Fragment>
            {sources.map((s: SourceData, idx: number) => (
                <Fragment key={idx}>
                    <Field label={t('connections.form.addresses', 'Addresses')} required={true} description={t('connections.form.addresses-help', 'Topics to subscribe to. If more than one, separate them with commas.')}>
                        <Input name='addresses' required={true} type="text" value={s.addresses} onChange={(e) => onInputChange(e, keys.sources, idx)} />
                    </Field>
                    <Field label="QoS" required={true} description={t('connections.form.qos-help', 'Messages are consumed more or less strictly depending on the configured qos (Quality of Service) value of the source')}>
                        <Select options={qosOptions} value={s.qos} onChange={(e) => onSelectChange(e, keys.sources, keys.qos, idx)} />
                    </Field>
                    <Alert title={t('common.warning', 'Warning')} severity='warning' style={{ marginTop: '20px' }}>
                        <div>{getRememberPayload()}</div>
                    </Alert>
                    <Field label={t('connections.mapping.title', 'Payload mapping')} description={t('connections.form.mapper-help', 'Mapper that will process the messages. Default is Ditto protocol.')}>
                        <Select options={pmOptions} value={s.payloadMapping} onChange={(e) => onSelectChange(e, keys.sources, keys.payloadMapping, idx)} />
                    </Field>
                    <Field label={t('connections.form.others', 'Other configurations')} description={t('connections.form.others-help', 'Add any other Eclipse Ditto settings you need in this section. This will be mixed in with the rest of the data.')}>
                        <CodeEditor value={s.others} language='json' height={100}
                            onBlur={(c) => onBlurOthers(c, idx, keys.sources)}
                            showLineNumbers={true} showMiniMap={false}
                            monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                        />
                    </Field>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <Button variant='destructive' icon='trash-alt' onClick={() => onRemove(keys.sources, idx)}>{t('common.delete', 'Delete')}</Button>
                    </div>
                </Fragment>
            ))}
        </Fragment>
    )
}
