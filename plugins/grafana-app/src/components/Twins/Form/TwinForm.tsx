import { AppPluginMeta, KeyValue } from '@grafana/data';
import { Alert, Spinner } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { ThingForm } from 'components/Things/Form/ThingForm';
import React, { useEffect, useState, useCallback } from 'react';
import { createOrUpdateTwinToBeChildService } from 'services/TwinsCompositionService';
import { createOrUpdateTwinService, getTwinService } from 'services/TwinsService';
import { createTwinFromTypeService } from 'services/TypesService';
import { IDittoThing, IDittoThingData } from 'utils/interfaces/dittoThing';

interface TwinFormProps {
  meta: AppPluginMeta<KeyValue<any>>;
  twinId?: string;
  parentId?: string;
}

export const TwinForm = ({ meta, twinId, parentId }: TwinFormProps) => {
  const [twinInfo, setTwinInfo] = useState<IDittoThing | undefined>();
  const [loadedTwinId, setLoadedTwinId] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(twinId));
  const [loadError, setLoadError] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    setTwinInfo(undefined);
    setLoadedTwinId(undefined);
    setLoadError(undefined);

    if (!twinId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    getTwinService(twinId)
      .then((info: IDittoThing) => {
        if (!cancelled) {
          setTwinInfo(info);
          setLoadedTwinId(twinId);
        }
      })
      .catch((err) => {
        console.error('Error fetching twin data', err);
        if (!cancelled) {
          setLoadError(t('twins.form.load-failed', 'Failed to load Twin "{{id}}".', { id: twinId, interpolation: { escapeValue: false } }));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [twinId]);

  const handleZeroOperation = useCallback(
    (id: string, data?: IDittoThingData) => {
      if (twinId) {
        return createOrUpdateTwinService(twinId, data!);
      }
      if (parentId) {
        return createOrUpdateTwinToBeChildService(parentId, id, data);
      }
      return createOrUpdateTwinService(id, data!);
    },
    [twinId, parentId]
  );

  const handleTypeOperation = useCallback(
    (thingId: string, typeId: string, data?: IDittoThingData) => {
      const creationPromise = createTwinFromTypeService(thingId, typeId, data);

      if (!twinId && parentId) {
        return creationPromise.then(() => createOrUpdateTwinToBeChildService(parentId, thingId));
      }

      return creationPromise;
    },
    [parentId, twinId]
  );

  if (isLoading || (twinId && !loadError && loadedTwinId !== twinId)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 40 }}>
        <Spinner size={20} />
      </div>
    );
  }

  if (twinId && (loadError || !twinInfo)) {
    return (
      <Alert title={t('twins.form.load-error-title', 'Error loading Twin')}>
        {loadError ||
          t('twins.form.not-loaded', 'Twin "{{id}}" could not be loaded.', { id: twinId, interpolation: { escapeValue: false } })}
      </Alert>
    );
  }

  return (
    <ThingForm
      key={twinId ? `edit:${twinId}` : `new:${parentId || 'root'}`}
      meta={meta}
      thingToEdit={twinId ? twinInfo : undefined}
      parentId={parentId}
      isType={false}
      funcFromZero={handleZeroOperation}
      funcFromType={handleTypeOperation}
    />
  );
};
