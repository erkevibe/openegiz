import React from 'react';
import { Field, Input, Select, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { IDittoThing } from 'utils/interfaces/dittoThing';
import { ValueKind, formatValue, getEditableAttributes, getFeatureFields } from 'utils/wizard/twinCreation';
import { WizardDraft, attributeText, featureText, isFieldInvalid } from './draft';
import { getWizardStyles } from './styles';

interface Props {
  type: IDittoThing;
  draft: WizardDraft;
  onChange: (patch: Partial<WizardDraft>) => void;
}

const kindLabel = (kind: ValueKind): string => {
  switch (kind) {
    case 'string':
      return t('twins.wizard.content.kind-text', 'Text');
    case 'number':
      return t('twins.wizard.content.kind-number', 'Number');
    case 'boolean':
      return t('twins.wizard.content.kind-boolean', 'True or false');
    case 'array':
      return t('twins.wizard.content.kind-array', 'JSON array');
    case 'object':
      return t('twins.wizard.content.kind-object', 'JSON object');
    default:
      return t('twins.wizard.content.kind-any', 'Any value (JSON or text)');
  }
};

interface TypedInputProps {
  id: string;
  label: string;
  kind: ValueKind;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}

const TypedInput = ({ id, label, kind, value, placeholder, onChange }: TypedInputProps) => {
  const invalid = isFieldInvalid(value, kind);
  return (
    <Field
      label={label}
      description={kindLabel(kind)}
      invalid={invalid}
      error={invalid ? t('twins.wizard.content.invalid', 'The value does not match the expected type.') : undefined}
    >
      {kind === 'boolean' ? (
        <Select<string>
          inputId={id}
          isClearable
          placeholder={placeholder}
          options={[
            { label: 'true', value: 'true' },
            { label: 'false', value: 'false' },
          ]}
          value={value || null}
          onChange={(option) => onChange(option?.value ?? '')}
        />
      ) : (
        <Input
          id={id}
          data-testid={id}
          inputMode={kind === 'number' ? 'decimal' : undefined}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </Field>
  );
};

export const ContentStep = ({ type, draft, onChange }: Props) => {
  const styles = useStyles2(getWizardStyles);
  const attributes = getEditableAttributes(type);
  const features = getFeatureFields(type);

  return (
    <div className={styles.column}>
      <h4>{t('common.attributes', 'Attributes')}</h4>
      {attributes.length === 0 && (
        <p className={styles.muted}>
          {t('twins.wizard.content.no-attributes', 'This Twin Type has no additional attributes.')}
        </p>
      )}
      {attributes.map(({ key, kind, defaultValue }) => (
        <TypedInput
          key={key}
          id={`wizard-attribute-${key}`}
          label={key}
          kind={kind}
          // A cleared non-text field keeps the Twin Type value.
          placeholder={formatValue(defaultValue)}
          value={attributeText(draft, key) ?? formatValue(defaultValue)}
          onChange={(text) => onChange({ attributes: { ...draft.attributes, [key]: text } })}
        />
      ))}

      <h4>{t('common.features', 'Features')}</h4>
      <p className={styles.muted}>
        {t(
          'twins.wizard.content.features-help',
          'Initial values are optional. A property left empty stays empty until Telemetry arrives.'
        )}
      </p>
      {features.length === 0 && (
        <p className={styles.muted}>{t('twins.wizard.content.no-features', 'This Twin Type has no features.')}</p>
      )}
      {features.map(({ feature, properties }) => (
        <fieldset key={feature} className={styles.feature}>
          <legend>{feature}</legend>
          {properties.length === 0 && (
            <p className={styles.muted}>{t('twins.wizard.content.no-properties', 'No properties.')}</p>
          )}
          {properties.map(({ property, kind }) => (
            <TypedInput
              key={property}
              id={`wizard-feature-${feature}-${property}`}
              label={property}
              kind={kind}
              placeholder={t('twins.wizard.content.not-set', 'Not set')}
              value={featureText(draft, feature, property)}
              onChange={(text) =>
                onChange({
                  features: { ...draft.features, [feature]: { ...draft.features[feature], [property]: text } },
                })
              }
            />
          ))}
        </fieldset>
      ))}
    </div>
  );
};
