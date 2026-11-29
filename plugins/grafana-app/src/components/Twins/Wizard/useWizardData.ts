import { useEffect, useState } from 'react';

import { getAllPoliciesService } from 'services/PoliciesService';
import { getAllTwinsIdsService } from 'services/TwinsService';
import { getAllTypesService } from 'services/TypesService';
import { IDittoThing } from 'utils/interfaces/dittoThing';
import { errorMessage } from 'utils/wizard/twinCreationExecutor';

/** The Extended API returns a plain list, or `{ items, cursor }` while more pages exist. */
async function loadAllTypes(): Promise<IDittoThing[]> {
  const types: IDittoThing[] = [];
  let cursor: string | undefined;
  do {
    const page = await getAllTypesService(cursor);
    types.push(...(Array.isArray(page) ? page : page?.items ?? []));
    cursor = Array.isArray(page) ? undefined : page?.cursor;
  } while (cursor);
  return types;
}

export interface WizardData {
  types?: IDittoThing[];
  typesError?: string;
  /** Policy IDs and Twin IDs are optional helpers: a failure only shortens the lists. */
  policyIds: string[];
  policiesFailed: boolean;
  twinIds?: string[];
  twinsFailed: boolean;
}

export function useWizardData(): WizardData {
  const [data, setData] = useState<WizardData>({ policyIds: [], policiesFailed: false, twinsFailed: false });

  useEffect(() => {
    let alive = true;
    const merge = (patch: Partial<WizardData>) => alive && setData((previous) => ({ ...previous, ...patch }));

    loadAllTypes().then(
      (types) => merge({ types }),
      (error) => merge({ typesError: errorMessage(error) })
    );
    getAllPoliciesService().then(
      (policyIds: string[]) => merge({ policyIds }),
      () => merge({ policiesFailed: true })
    );
    getAllTwinsIdsService().then(
      (twinIds) => merge({ twinIds }),
      () => merge({ twinIds: [], twinsFailed: true })
    );

    return () => {
      alive = false;
    };
  }, []);

  return data;
}
