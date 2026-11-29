import { useEffect, useState } from 'react';
import { getTwinService } from 'services/TwinsService';
import { IDittoThing } from 'utils/interfaces/dittoThing';
import { subscribeTwinChanges, TwinLiveStatus } from './twinLiveUpdates';

const EMPTY_TWIN: IDittoThing = { thingId: '', policyId: '' };

/** A Twin that is loaded once and then kept current by the live subscription. */
export function useLiveTwin(thingId: string): { twin: IDittoThing; status: TwinLiveStatus } {
  const [twin, setTwin] = useState<IDittoThing>(EMPTY_TWIN);
  const [status, setStatus] = useState<TwinLiveStatus>('connecting');

  useEffect(() => {
    let active = true;
    let hasLiveSnapshot = false;
    setTwin(EMPTY_TWIN);

    // Initial load does not wait for the stream to open.
    getTwinService(thingId)
      .then((res) => {
        // A slow initial response must not overwrite a newer live snapshot.
        if (active && !hasLiveSnapshot) {
          setTwin(res);
        }
      })
      .catch((err) => console.error('Error fetching twin:', err));

    const unsubscribe = subscribeTwinChanges(thingId, {
      onSnapshot: (snapshot) => {
        hasLiveSnapshot = true;
        setTwin(snapshot);
      },
      onStatus: setStatus,
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [thingId]);

  return { twin, status };
}
