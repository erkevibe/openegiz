/**
 * Runs a Twin creation plan and records how far it got, so that a partial
 * failure resumes at the failed operation. Succeeded operations never run again:
 * instantiating twice would fail because the Twin already exists.
 */
import { createOrUpdateTwinToBeChildService } from 'services/TwinsCompositionService';
import { getTwinService, patchTwinService } from 'services/TwinsService';
import { createTwinFromTypeService } from 'services/TypesService';
import { t } from '@grafana/i18n';
import { CreationOperation, encodeIdForPath } from './twinCreation';

export interface CreationServices {
  instantiate: typeof createTwinFromTypeService;
  patch: typeof patchTwinService;
  linkChild: typeof createOrUpdateTwinToBeChildService;
  /** Whether the Twin exists; used after a failed instantiation. */
  exists: (twinId: string) => Promise<boolean>;
}

export const defaultCreationServices: CreationServices = {
  instantiate: (twinId, typeId, data) =>
    createTwinFromTypeService(encodeIdForPath(twinId), encodeIdForPath(typeId), data),
  patch: (twinId, patch) => patchTwinService(encodeIdForPath(twinId), patch),
  linkChild: (parentId, childId) =>
    createOrUpdateTwinToBeChildService(encodeIdForPath(parentId), encodeIdForPath(childId)),
  exists: (twinId) =>
    getTwinService(encodeIdForPath(twinId)).then(
      () => true,
      () => false
    ),
};

export interface ExecutionResult {
  /** Number of operations that have succeeded; also the index to resume from. */
  completed: number;
  /** Message of the failure that stopped the run at index `completed`. */
  error?: string;
  /**
   * Instantiation failed after the root Twin was stored: child Twins of the
   * Twin Type may be missing. Retrying the remaining steps cannot repair that.
   */
  hierarchyIncomplete?: boolean;
}

/**
 * The Extended API answers errors with a JSON string body; the Grafana proxy and
 * Ditto answer with `{ message }`.
 */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  const { data, message, statusText, status } = (error ?? {}) as {
    data?: string | { message?: string };
    message?: string;
    statusText?: string;
    status?: number;
  };
  const fromBody = typeof data === 'string' ? data : data?.message;
  return fromBody || message || [status, statusText].filter(Boolean).join(' ') || String(error);
}

function run(operation: CreationOperation, services: CreationServices): Promise<unknown> {
  switch (operation.kind) {
    case 'instantiate':
      return services.instantiate(operation.twinId, operation.typeId, operation.body);
    case 'set-feature-values':
      return services.patch(operation.twinId, operation.patch);
    case 'link-parent':
      return services.linkChild(operation.parentTwinId, operation.twinId);
  }
}

export async function executePlan(
  plan: CreationOperation[],
  startAt = 0,
  services: CreationServices = defaultCreationServices,
  onProgress?: (completed: number) => void
): Promise<ExecutionResult> {
  for (let index = startAt; index < plan.length; index++) {
    const pending = plan[index];
    if (pending.kind === 'instantiate' && (await services.exists(pending.twinId).catch(() => false))) {
      return {
        completed: index,
        error: t('twins.wizard.error.exists', 'A Twin with the ID {{id}} already exists', { id: pending.twinId, interpolation: { escapeValue: false } }),
      };
    }
    try {
      await run(plan[index], services);
    } catch (error) {
      const operation = plan[index];
      // The Extended API instantiates child Twin Types after storing the root
      // Twin, so a failed instantiation may still have created it. Then the
      // run counts the instantiation as done: retrying must not re-create it.
      if (operation.kind === 'instantiate' && (await services.exists(operation.twinId).catch(() => false))) {
        onProgress?.(index + 1);
        return { completed: index + 1, error: errorMessage(error), hierarchyIncomplete: true };
      }
      return { completed: index, error: errorMessage(error) };
    }
    onProgress?.(index + 1);
  }
  return { completed: plan.length };
}
