// src/components/ConnectionForm/components/FormSections/MappersSection.tsx
import React, { Fragment, FormEvent } from 'react'
import { Alert, Button, CodeEditor, Field, Input } from '@grafana/ui'
import { t } from '@grafana/i18n';
import { PayloadMapping, SourceData, TargetData } from 'utils/interfaces/connections'
import { getDescriptionExample, getInvalidMsg, keys, getRequirementsMapper } from '../utils/constants'

interface Props {
    payloadMapping: PayloadMapping[]
    sources: SourceData[]
    targets: TargetData[]
    onChange: (event: FormEvent<HTMLInputElement>, key: string, idx: number) => void
    onBlur: (c: string, idx: number) => void
    onRemove: (key: string, idx: number) => void
}

const isInvalid = (value: string) => {
    return value.includes(" ") || value.toLowerCase() !== value
}

export const MappersSection: React.FC<Props> = ({ payloadMapping, sources, targets, onChange, onBlur, onRemove }) => {
    if (payloadMapping.length === 0) {
        return <div></div>
    }

    const quickFormat = (code: string) => {
        if (!code || code.includes('\n')) { return code || '' };

        let depth = 0;
        return code.replace(/[{};]/g, (char) => {
            if (char === '{') { return `{\n${'\t'.repeat(++depth)}` };
            if (char === '}') { return `\n${'\t'.repeat(Math.max(0, --depth))}}` };
            return `;\n${'\t'.repeat(depth)}`; // Para el punto y coma
        });
    };

    return (
        <Fragment>
            <Alert title={t('common.warning', 'Warning')} severity='warning' style={{ marginTop: '20px' }}>
                <div>{getRequirementsMapper()}</div>
            </Alert>
            <Alert title={t('common.info', 'Info')} severity='info'>
                <div>{getDescriptionExample()}</div>
            </Alert>
            {payloadMapping.map((pm: PayloadMapping, idx: number) => {
                const disabled = sources.some((s: SourceData) => s.payloadMapping?.value === pm.id) ||
                    targets.some((s: TargetData) => s.payloadMapping?.value === pm.id)
                return (
                    <Fragment key={idx}>
                        <Field label="ID" required={true} description={t('connections.form.mapper.id-help', 'A unique identifier for the payload mapping')}
                            invalid={isInvalid(pm.id)} error={isInvalid(pm.id) ? getInvalidMsg() : ''} disabled={disabled}>
                            <Input id='id' name="id" required={true} type="text" value={pm.id}
                                onChange={(e) => onChange(e, keys.payloadMapping, idx)} disabled={disabled} />
                        </Field>
                        <Field label={t('connections.form.mapper.code', 'JavaScript code')} description={t('connections.form.mapper.code-help', 'JavaScript function that will process messages received by the connection to update at least one Twin.')} style={{ marginTop: '10px' }}>
                            <CodeEditor value={quickFormat(pm.code)} language='javascript' height={600}
                                onBlur={(c) => onBlur(c, idx)}
                                showLineNumbers={true} showMiniMap={false}
                                monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                                onEditorDidMount={(editor, monaco) => {
                                    editor.getAction('editor.action.formatDocument').run();
                                }}
                            />
                        </Field>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <Button variant='destructive' disabled={disabled} icon='trash-alt'
                                onClick={() => onRemove(keys.payloadMapping, idx)}>{t('common.delete', 'Delete')}</Button>
                        </div>
                    </Fragment>
                )
            })}
        </Fragment>
    )
}
