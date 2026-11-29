import { AppPluginMeta, KeyValue } from '@grafana/data';
import { Alert, Spinner } from '@grafana/ui';
import { ThingForm } from 'components/Things/Form/ThingForm';
import React, { useEffect, useState, useCallback } from 'react';
import { createOrUpdateTypeToBeChildService } from 'services/TypesCompositionService';
import { createOrUpdateTypeService, getTypeService } from 'services/TypesService';
import { IDittoThing, IDittoThingData } from 'utils/interfaces/dittoThing';

interface TypeFormProps {
  meta: AppPluginMeta<KeyValue<any>>;
  typeId?: string;
  parentId?: string;
}

export const TypeForm = ({ meta, typeId, parentId }: TypeFormProps) => {
  const [typeInfo, setTypeInfo] = useState<IDittoThing | undefined>();
  const [loadedTypeId, setLoadedTypeId] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(typeId));
  const [loadError, setLoadError] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    setTypeInfo(undefined);
    setLoadedTypeId(undefined);
    setLoadError(undefined);

    if (!typeId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    getTypeService(typeId)
      .then((info: IDittoThing) => {
        if (!cancelled) {
          setTypeInfo(info);
          setLoadedTypeId(typeId);
        }
      })
      .catch((err) => {
        console.error('Error fetching type data', err);
        if (!cancelled) {
          setLoadError(`Failed to load twin type "${typeId}".`);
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
  }, [typeId]);

  const handleOperation = useCallback(
    (id: string, data: IDittoThingData, num?: number) => {
      if (typeId) {
        return createOrUpdateTypeService(typeId, data);
      }

      if (parentId) {
        const cardinality = num !== undefined ? num : 1;
        return createOrUpdateTypeToBeChildService(parentId, id, cardinality, data);
      }

      return createOrUpdateTypeService(id, data);
    },
    [typeId, parentId]
  );

  if (isLoading || (typeId && !loadError && loadedTypeId !== typeId)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 40 }}>
        <Spinner size={20} />
      </div>
    );
  }

  if (typeId && (loadError || !typeInfo)) {
    return <Alert title="Error loading twin type">{loadError || `Twin type "${typeId}" could not be loaded.`}</Alert>;
  }

  return (
    <ThingForm
      key={typeId ? `edit:${typeId}` : `new:${parentId || 'root'}`}
      meta={meta}
      thingToEdit={typeId ? typeInfo : undefined}
      parentId={parentId}
      isType={true}
      funcFromZero={handleOperation}
    />
  );
};
