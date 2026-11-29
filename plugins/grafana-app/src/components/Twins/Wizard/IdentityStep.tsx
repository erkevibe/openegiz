import React from 'react';
import { Field, Input, Select, TextArea, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { IDittoThing } from 'utils/interfaces/dittoThing';
import { NAME_MAX_LENGTH, NameProblem, NamespaceProblem, validateThingId } from 'utils/wizard/twinCreation';
import { WizardData } from './useWizardData';
import { WizardDraft } from './draft';
import { getWizardStyles } from './styles';

interface Props {
  type: IDittoThing;
  draft: WizardDraft;
  data: WizardData;
  onChange: (patch: Partial<WizardDraft>) => void;
}

const namespaceError = (problem: NamespaceProblem): string =>
  problem === 'required'
    ? t('twins.wizard.identity.namespace-required', 'A namespace is required.')
    : t(
        'twins.wizard.identity.namespace-invalid',
        'Use dot-separated parts that start with a letter and contain only letters, digits and underscores.'
      );

const nameError = (problem: NameProblem): string => {
  switch (problem) {
    case 'required':
      return t('twins.wizard.identity.name-required', 'A name is required.');
    case 'too-long':
      return t('twins.wizard.identity.name-too-long', 'Use at most {{max}} characters.', { max: NAME_MAX_LENGTH, interpolation: { escapeValue: false } });
    default:
      return t('twins.wizard.identity.name-invalid', 'The name cannot contain spaces, control characters or / ? # %.');
  }
};

const toOptions = (ids: Array<string | undefined>) =>
  [...new Set(ids.filter((id): id is string => Boolean(id)))].map((id) => ({ label: id, value: id }));

export const IdentityStep = ({ type, draft, data, onChange }: Props) => {
  const styles = useStyles2(getWizardStyles);
  const problems = validateThingId(draft.namespace, draft.name);
  // Do not flag a field before the operator has typed into it.
  const namespaceProblem = draft.namespace ? problems.namespace : undefined;
  const nameProblem = draft.name ? problems.name : undefined;
  const policyId = draft.policyId ?? type.policyId;

  return (
    <div className={styles.column}>
      <div className={styles.row}>
        <Field
          className={styles.grow}
          label={t('common.namespace', 'Namespace')}
          required
          invalid={Boolean(namespaceProblem)}
          error={namespaceProblem && namespaceError(namespaceProblem)}
        >
          <Input
            id="wizard-namespace"
            data-testid="wizard-namespace"
            placeholder="com.example"
            value={draft.namespace}
            onChange={(event) => onChange({ namespace: event.currentTarget.value })}
          />
        </Field>
        <Field
          className={styles.grow}
          label={t('common.name', 'Name')}
          required
          invalid={Boolean(nameProblem)}
          error={nameProblem && nameError(nameProblem)}
        >
          <Input
            id="wizard-name"
            data-testid="wizard-name"
            placeholder="pump-01"
            value={draft.name}
            onChange={(event) => onChange({ name: event.currentTarget.value })}
          />
        </Field>
      </div>
      {draft.namespace && draft.name && (
        <p className={styles.muted}>
          {t('twins.wizard.identity.twin-id', 'Twin ID: {{id}}', {
            id: `${draft.namespace}:${draft.name}`,
            interpolation: { escapeValue: false },
          })}
        </p>
      )}
      <Field
        label={t('twins.wizard.identity.display-name', 'Display name')}
        description={t('twins.wizard.identity.display-name-help', 'Left empty, the name above is used.')}
      >
        <Input
          id="wizard-display-name"
          value={draft.displayName}
          onChange={(event) => onChange({ displayName: event.currentTarget.value })}
        />
      </Field>
      <Field label={t('common.description', 'Description')}>
        <TextArea
          id="wizard-description"
          value={draft.description ?? type.attributes?.description ?? ''}
          onChange={(event) => onChange({ description: event.currentTarget.value })}
        />
      </Field>
      <Field
        label={t('twins.wizard.identity.policy', 'Policy')}
        description={
          data.policiesFailed
            ? t('twins.wizard.identity.policies-failed', 'Could not load the list of Policies.')
            : t('twins.wizard.identity.policy-help', 'Defaults to the Policy of the Twin Type.')
        }
      >
        <Select<string>
          inputId="wizard-policy"
          options={toOptions([type.policyId, ...data.policyIds])}
          value={policyId ?? null}
          onChange={(option) => onChange({ policyId: option.value })}
        />
      </Field>
      <Field
        label={t('twins.wizard.identity.parent', 'Parent Twin (optional)')}
        description={
          data.twinsFailed
            ? t('twins.wizard.identity.twins-failed', 'Could not load the list of Twins.')
            : undefined
        }
      >
        <Select<string>
          inputId="wizard-parent"
          isClearable
          isLoading={!data.twinIds}
          placeholder={t('twins.wizard.identity.parent-placeholder', 'Search Twins by ID')}
          options={toOptions([draft.parentTwinId, ...(data.twinIds ?? [])])}
          value={draft.parentTwinId ?? null}
          // Clearing the selection passes null despite the declared type.
          onChange={(option) => onChange({ parentTwinId: option?.value })}
        />
      </Field>
    </div>
  );
};
