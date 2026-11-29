import React, { useState } from 'react';
import type { StandardEditorProps } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Button, Input, TextArea } from '@grafana/ui';
import { isBinding, isNumeric, type Binding } from './bindings';
import type { CameraPose } from './scene';

export function BindingsEditor({ value = [], onChange }: StandardEditorProps<Binding[]>) {
  const [json, setJson] = useState('');
  const [error, setError] = useState('');
  const replace = (index: number, binding: Binding) => onChange(value.map((entry, i) => index === i ? binding : entry));

  const importJson = () => {
    try {
      const parsed: unknown = JSON.parse(json);
      if (!Array.isArray(parsed) || !parsed.every(isBinding)) {
        throw new Error();
      }
      onChange(parsed);
      setError('');
    } catch {
      setError(t('gltf.editor.bindings-invalid', 'Enter a JSON array of valid bindings.'));
    }
  };

  return (
    <div>
      {value.map((binding, index) => (
        <fieldset key={index} style={{ marginBottom: 8 }}>
          <legend>{t('gltf.editor.binding', 'Binding {{index}}', { index: index + 1 })}</legend>
          {(['node', 'thingId', 'field'] as const).map((key) => (
            <label key={key}>
              {
                {
                  node: t('gltf.editor.node', 'Node name'),
                  thingId: t('gltf.editor.twin-id', 'Twin ID'),
                  field: t('gltf.editor.field', 'Value field'),
                }[key]
              }
              <Input value={binding[key]} onChange={(event) => replace(index, { ...binding, [key]: event.currentTarget.value })} />
            </label>
          ))}
          <RuleEditor key={JSON.stringify(binding)} binding={binding} onChange={(updated) => replace(index, updated)} />
          <Button size="sm" variant="secondary" onClick={() => onChange(value.filter((_, i) => i !== index))}>{t('gltf.editor.remove', 'Remove')}</Button>
        </fieldset>
      ))}
      <Button size="sm" onClick={() => onChange([...value, { node: '', thingId: '', field: '' }])}>{t('gltf.editor.add', 'Add binding')}</Button>
      <label>
        {t('gltf.editor.bindings-json', 'Bindings JSON')}
        <TextArea rows={6} value={json} onChange={(event) => setJson(event.currentTarget.value)} />
      </label>
      <Button size="sm" variant="secondary" onClick={importJson}>{t('gltf.editor.import', 'Import JSON')}</Button>{' '}
      <Button size="sm" variant="secondary" onClick={() => { setJson(JSON.stringify(value, null, 2)); setError(''); }}>{t('gltf.editor.export', 'Export JSON')}</Button>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}

function RuleEditor({ binding, onChange }: { binding: Binding; onChange: (binding: Binding) => void }) {
  const { color, visible, rotate, translate } = binding;
  const saved = JSON.stringify({ color, visible, rotate, translate }, null, 2);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);

  return (
    <div>
      <label>
        {t('gltf.editor.rules-json', 'Rules JSON (color, visible, rotate, translate)')}
        <TextArea rows={3} value={draft ?? saved} onChange={(event) => setDraft(event.currentTarget.value)} />
      </label>
      <Button size="sm" variant="secondary" disabled={draft === undefined} onClick={() => {
        try {
          const rules = JSON.parse(draft ?? '');
          if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
            throw new Error();
          }
          const updated = { ...binding, color: rules.color, visible: rules.visible, rotate: rules.rotate, translate: rules.translate };
          if (!isBinding(updated)) {
            throw new Error();
          }
          onChange(updated);
          setDraft(undefined);
          setError(false);
        } catch {
          setError(true);
        }
      }}>{t('gltf.editor.apply-rules', 'Apply rules')}</Button>
      {error && <div role="alert">{t('gltf.editor.rules-invalid', 'Enter a valid rules object.')}</div>}
    </div>
  );
}

export function CameraEditor({ value, onChange }: StandardEditorProps<CameraPose | undefined>) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);
  return (
    <div>
      <label>
        {t('gltf.editor.camera-json', 'Position and target (JSON)')}
        <TextArea value={draft ?? (value ? JSON.stringify(value) : '')}
          placeholder='{"position":[6,4,8],"target":[0,0,0]}'
          onChange={(event) => setDraft(event.currentTarget.value)} />
      </label>
      <Button size="sm" variant="secondary" onClick={() => {
        try {
          const pose = JSON.parse(draft ?? JSON.stringify(value));
          const vector = (input: unknown) => Array.isArray(input) && input.length === 3 && input.every(isNumeric);
          if (!vector(pose?.position) || !vector(pose?.target)) {
            throw new Error();
          }
          onChange(pose);
          setDraft(undefined);
          setError(false);
        } catch {
          setError(true);
        }
      }} disabled={!draft}>{t('gltf.editor.apply-camera', 'Apply camera')}</Button>{' '}
      <Button size="sm" variant="secondary" onClick={() => {
        onChange(undefined);
        setDraft(undefined);
        setError(false);
      }}>{t('gltf.editor.auto-fit', 'Auto-fit')}</Button>
      {error && <div role="alert">{t('gltf.editor.camera-invalid', 'Enter three numeric coordinates for position and target.')}</div>}
    </div>
  );
}
