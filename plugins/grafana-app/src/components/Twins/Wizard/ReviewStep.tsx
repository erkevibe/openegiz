import React from 'react';
import { Alert, Icon, Spinner, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { CreationOperation } from 'utils/wizard/twinCreation';
import { getWizardStyles } from './styles';

/** State of a run that has been started with the Create button. */
export interface CreationRun {
  plan: CreationOperation[];
  completed: number;
  running: boolean;
  error?: string;
  /** Index of the failed operation; differs from `completed` when the root Twin was stored anyway. */
  failedIndex?: number;
}

interface Props {
  plan: CreationOperation[];
  /** Child Twin Types that are instantiated together with the Twin, already formatted. */
  childTypes: string;
  run?: CreationRun;
}

const describeOperation = (operation: CreationOperation): string => {
  const raw = { interpolation: { escapeValue: false } };
  switch (operation.kind) {
    case 'instantiate':
      return t('twins.wizard.review.op-instantiate', 'Create Twin {{twinId}} from Twin Type {{typeId}}', {
        twinId: operation.twinId,
        typeId: operation.typeId,
        ...raw,
      });
    case 'set-feature-values':
      return t('twins.wizard.review.op-feature-values', 'Set the initial feature values');
    case 'link-parent':
      return t('twins.wizard.review.op-link-parent', 'Link the Twin to parent Twin {{parentId}}', {
        parentId: operation.parentTwinId,
        ...raw,
      });
  }
};

const payloadOf = (operation: CreationOperation): unknown => {
  switch (operation.kind) {
    case 'instantiate':
      return operation.body;
    case 'set-feature-values':
      return operation.patch;
    default:
      return undefined;
  }
};

export const ReviewStep = ({ plan, childTypes, run }: Props) => {
  const styles = useStyles2(getWizardStyles);

  const status = (index: number) => {
    if (!run) {
      return null;
    }
    if (index < run.completed) {
      return <Icon name="check" aria-label={t('twins.wizard.review.status-done', 'Done')} />;
    }
    if (index === run.completed) {
      return run.running ? (
        <Spinner inline />
      ) : (
        <Icon name="exclamation-triangle" aria-label={t('twins.wizard.review.status-failed', 'Failed')} />
      );
    }
    return null;
  };

  return (
    <div className={styles.column}>
      {run?.error !== undefined && (
        <Alert
          severity="error"
          title={
            run.completed === 0
              ? t('twins.wizard.review.create-failed', 'Could not create the Twin')
              : (run.failedIndex ?? run.completed) < run.completed
                ? t('twins.wizard.created-incomplete', 'Twin created, but some child Twins may be missing')
                : t('twins.wizard.review.partial-failure', 'The Twin was created, but a later step failed')
          }
        >
          <div>
            {t('twins.wizard.review.failed-step', 'Failed step: {{step}}', {
              step: describeOperation(run.plan[Math.min(run.failedIndex ?? run.completed, run.plan.length - 1)]),
              interpolation: { escapeValue: false },
            })}
          </div>
          <div>{run.error}</div>
        </Alert>
      )}
      <p className={styles.muted}>
        {t('twins.wizard.review.intro', 'These operations run in this order when you press Create.')}
      </p>
      {childTypes && (
        <p>
          {t('twins.wizard.review.children', 'Child Twins are created too, from these Twin Types: {{list}}', {
            list: childTypes,
            interpolation: { escapeValue: false },
          })}
        </p>
      )}
      <ol className={styles.operations}>
        {plan.map((operation, index) => {
          const payload = payloadOf(operation);
          return (
            <li key={operation.kind}>
              <div className={styles.operationTitle}>
                {describeOperation(operation)} {status(index)}
              </div>
              {payload !== undefined && <pre className={styles.json}>{JSON.stringify(payload, null, 2)}</pre>}
            </li>
          );
        })}
      </ol>
    </div>
  );
};
