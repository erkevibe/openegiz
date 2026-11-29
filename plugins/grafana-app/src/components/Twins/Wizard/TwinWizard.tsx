import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { AppEvents } from '@grafana/data';
import { getAppEvents } from '@grafana/runtime';
import { Alert, Button, LinkButton, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { checkIsEditor } from 'utils/auxFunctions/auth';
import { PLUGIN_BASE_URL } from 'utils/data/consts';
import { encodeIdForPath, isValidThingId, planTwinCreation } from 'utils/wizard/twinCreation';
import { executePlan } from 'utils/wizard/twinCreationExecutor';
import { ContentStep } from './ContentStep';
import { IdentityStep } from './IdentityStep';
import { CreationRun, ReviewStep } from './ReviewStep';
import { TypeStep, formatChildTypes } from './TypeStep';
import { WizardDraft, emptyDraft, toCreationInput, withType } from './draft';
import { getWizardStyles } from './styles';
import { useWizardData } from './useWizardData';

const STEPS = ['type', 'identity', 'content', 'review'] as const;
type StepId = (typeof STEPS)[number];

const stepTitle = (step: StepId): string => {
  switch (step) {
    case 'type':
      return t('twins.wizard.steps.type', 'Twin Type');
    case 'identity':
      return t('twins.wizard.steps.identity', 'Identity');
    case 'content':
      return t('twins.wizard.steps.content', 'Attributes and features');
    case 'review':
      return t('twins.wizard.steps.review', 'Review');
  }
};

interface Props {
  parentTwinId?: string;
}

export const TwinWizard = ({ parentTwinId }: Props) => {
  const styles = useStyles2(getWizardStyles);
  const navigate = useNavigate();
  const { search } = useLocation();
  const data = useWizardData();

  const [draft, setDraft] = useState<WizardDraft>(() =>
    emptyDraft(new URLSearchParams(search).get('type') ?? undefined, parentTwinId)
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [run, setRun] = useState<CreationRun>();
  const busy = useRef(false);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    checkIsEditor().then((isEditor) => {
      if (!isEditor && isMounted.current) {
        navigate(`${PLUGIN_BASE_URL}/twins`, { replace: true });
      }
    });
    return () => {
      isMounted.current = false;
    };
  }, [navigate]);

  const step = STEPS[stepIndex];
  const type = data.types?.find((candidate) => candidate.thingId === draft.typeId);
  const creation = type && toCreationInput(type, draft);
  // Once a run has started, show exactly what is being executed.
  const plan = run?.plan ?? (type && creation?.isValid ? planTwinCreation(type, creation.input) : undefined);
  // After the Twin exists, the inputs can no longer change.
  const isCreated = Boolean(run && run.completed > 0);
  const isRunning = Boolean(run?.running);

  const isStepValid: Record<StepId, boolean> = {
    type: Boolean(type),
    identity: Boolean(type) && isValidThingId(draft.namespace, draft.name),
    content: Boolean(creation?.isValid),
    review: Boolean(plan),
  };

  const update = (patch: Partial<WizardDraft>) => setDraft((previous) => ({ ...previous, ...patch }));

  const goTo = (index: number) => {
    setRun(undefined);
    setStepIndex(index);
  };

  const twinPath = (twinId: string) => `${PLUGIN_BASE_URL}/twins/${encodeIdForPath(twinId)}`;

  /** Runs the plan from `startAt`; used both by Create (0) and by the retry button. */
  const hierarchyFailure = useRef<string | undefined>(undefined);

  const execute = async (operations: CreationRun['plan'], startAt: number) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setRun({ plan: operations, completed: startAt, running: true });

    const result = await executePlan(operations, startAt, undefined, (completed) =>
      setRun({ plan: operations, completed, running: true })
    );
    busy.current = false;
    if (!isMounted.current) {
      return;
    }

    if (result.hierarchyIncomplete) {
      hierarchyFailure.current = result.error;
    }
    setRun({
      plan: operations,
      completed: result.completed,
      error: result.error,
      failedIndex: result.hierarchyIncomplete ? result.completed - 1 : result.completed,
      running: false,
    });
    if (result.error === undefined) {
      // A child Twin Type failed during instantiation in an earlier attempt:
      // the Twin exists but its hierarchy may be incomplete, so do not report
      // plain success.
      getAppEvents().publish(
        hierarchyFailure.current === undefined
          ? { type: AppEvents.alertSuccess.name, payload: [t('twins.wizard.created', 'Twin created')] }
          : {
              type: AppEvents.alertWarning.name,
              payload: [
                t('twins.wizard.created-incomplete', 'Twin created, but some child Twins may be missing'),
                hierarchyFailure.current,
              ],
            }
      );
      navigate(`${twinPath(operations[0].twinId)}?connect=1`);
    }
  };

  const renderStep = () => {
    if (step === 'type' || !type) {
      return (
        <TypeStep
          types={data.types}
          selectedTypeId={draft.typeId}
          onSelect={(typeId) => setDraft((previous) => withType(previous, typeId))}
        />
      );
    }
    switch (step) {
      case 'identity':
        return <IdentityStep type={type} draft={draft} data={data} onChange={update} />;
      case 'content':
        return <ContentStep type={type} draft={draft} onChange={update} />;
      case 'review':
        return plan ? (
          <ReviewStep plan={plan} childTypes={formatChildTypes(type.thingId, data.types ?? [])} run={run} />
        ) : null;
    }
  };

  const hasFailed = run?.error !== undefined;

  return (
    <div className={styles.wrapper}>
      <div className={styles.panel} data-testid="twin-wizard">
        <div className={styles.header}>
          <h2>{t('twins.wizard.title', 'New Twin from Twin Type')}</h2>
          <LinkButton variant="secondary" fill="outline" icon="times" href={`${PLUGIN_BASE_URL}/twins`}>
            {t('common.cancel', 'Cancel')}
          </LinkButton>
        </div>

        <ol className={styles.steps} aria-label={t('twins.wizard.steps.label', 'Wizard steps')}>
          {STEPS.map((id, index) => (
            <li key={id} aria-current={index === stepIndex ? 'step' : undefined}>
              <span>{index + 1}</span> {stepTitle(id)}
            </li>
          ))}
        </ol>
        <div className={styles.muted}>
          {t('twins.wizard.step-of', 'Step {{step}} of {{total}}', { step: stepIndex + 1, total: STEPS.length, interpolation: { escapeValue: false } })}
        </div>

        {data.typesError !== undefined ? (
          <Alert severity="error" title={t('twins.wizard.type.load-failed', 'Could not load Twin Types')}>
            {data.typesError}
          </Alert>
        ) : (
          <div data-testid={`wizard-step-${step}`}>{renderStep()}</div>
        )}

        <div className={styles.footer}>
          {isCreated && hasFailed ? (
            <>
              <LinkButton variant="secondary" href={twinPath(run!.plan[0].twinId)}>
                {t('twins.wizard.open-created', 'Open the created Twin')}
              </LinkButton>
              {run!.completed < run!.plan.length && (
                <Button icon="repeat" onClick={() => execute(run!.plan, run!.completed)}>
                  {t('twins.wizard.retry', 'Retry remaining steps')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                icon="angle-left"
                data-testid="wizard-back"
                disabled={stepIndex === 0 || isRunning || isCreated}
                onClick={() => goTo(stepIndex - 1)}
              >
                {t('common.back', 'Back')}
              </Button>
              {step === 'review' ? (
                <Button
                  icon={isRunning ? 'spinner' : 'plus'}
                  data-testid="wizard-create"
                  disabled={!plan || isRunning || isCreated}
                  onClick={() => execute(plan!, 0)}
                >
                  {t('common.create', 'Create')}
                </Button>
              ) : (
                <Button data-testid="wizard-next" disabled={!isStepValid[step]} onClick={() => goTo(stepIndex + 1)}>
                  {t('common.next', 'Next')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
