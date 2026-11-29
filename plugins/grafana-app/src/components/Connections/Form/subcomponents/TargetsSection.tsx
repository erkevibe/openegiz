// src/components/ConnectionForm/components/FormSections/TargetsSection.tsx
import React, { Fragment, FormEvent } from 'react'
import { Alert, Button, CodeEditor, Field, Input, Select } from '@grafana/ui'
import { t } from '@grafana/i18n';
import { SelectableValue } from '@grafana/data'
import { TargetData } from 'utils/interfaces/connections'
import { Protocols } from '../ConnectionForm.types'
import { SelectData } from 'utils/interfaces/select'
import { keys, getRememberPayload } from '../utils/constants'

interface Props {
    targets: TargetData[]
    protocol: Protocols
    qosOptions: SelectData[]
    pmOptions: SelectData[]
    onInputChange: (event: FormEvent<HTMLInputElement>, key: string, idx: number) => void
    onSelectChange: (e: SelectableValue<any>, key: string, name: string, idx: number) => void
    onBlurOthers: (c: string, idx: number, key: string) => void
    onRemove: (key: string, idx: number) => void
}

export const TargetsSection: React.FC<Props> = ({ targets, protocol, qosOptions, pmOptions, onInputChange, onSelectChange, onBlurOthers, onRemove }) => {
    return (
        <Fragment>
            {targets.map((s: TargetData, idx: number) => (
                <Fragment key={idx}>
                    <Field label={t('connections.form.address', 'Address')} required={true} description={t('connections.form.address-help', 'Topic to publish events and messages to')}>
                        <Input name='address' required={true} type="text" value={s.address} onChange={(e) => onInputChange(e, keys.targets, idx)} />
                    </Field>
                    <Field label={t('connections.form.topics', 'Topics')} required={true} description={t('connections.form.topics-help', 'List of strings, each list entry representing a subscription of Ditto protocol topics')}>
                        <Input name='topics' required={true} type="text" value={s.topics} onChange={(e) => onInputChange(e, keys.targets, idx)} />
                    </Field>
                    <Field label="QoS" hidden={protocol !== Protocols.MQTT5} required={protocol === Protocols.MQTT5} description={t('connections.form.qos-help', 'Messages are consumed more or less strictly depending on the configured qos (Quality of Service) value of the source')}>
                        <Select options={qosOptions} value={s.qos} onChange={(e) => onSelectChange(e, keys.targets, keys.qos, idx)} />
                    </Field>
                    <Alert title={t('common.warning', 'Warning')} severity='warning' style={{ marginTop: '20px' }}>
                        <div>{getRememberPayload()}</div>
                    </Alert>
                    <Field label={t('connections.mapping.title', 'Payload mapping')} description={t('connections.form.mapper-help', 'Mapper that will process the messages. Default is Ditto protocol.')}>
                        <Select options={pmOptions} value={s.payloadMapping} onChange={(e) => onSelectChange(e, keys.targets, keys.payloadMapping, idx)} />
                    </Field>
                    <Field label={t('connections.form.others', 'Other configurations')} description={t('connections.form.others-help', 'Add any other Eclipse Ditto settings you need in this section. This will be mixed in with the rest of the data.')}>
                        <CodeEditor value={s.others} language='json' height={100}
                            onBlur={(c) => onBlurOthers(c, idx, keys.targets)}
                            showLineNumbers={true} showMiniMap={false}
                            monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                        />
                    </Field>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <Button variant='destructive' icon='trash-alt' onClick={() => onRemove(keys.targets, idx)}>{t('common.delete', 'Delete')}</Button>
                    </div>
                </Fragment>
            ))}
        </Fragment>
    )
}
