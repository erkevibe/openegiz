import { useEffect, useRef, useState } from 'react';
import { pathKey } from 'telemetry/history';
import { IDittoThing } from 'utils/interfaces/dittoThing';

export const CHANGE_HIGHLIGHT_MS = 1500;

const propertyValues = (thing: IDittoThing): Map<string, string> => {
  const values = new Map<string, string>();
  for (const [feature, data] of Object.entries<any>(thing.features ?? {})) {
    for (const [property, value] of Object.entries(data?.properties || data || {})) {
      values.set(pathKey({ feature, property: [property] }), JSON.stringify(value));
    }
  }
  return values;
};

/**
 * Keys (`feature/property`) of the feature properties that changed recently
 * between two snapshots of the same Thing.
 */
export function useChangedProperties(thing: IDittoThing): ReadonlySet<string> {
  const previous = useRef<{ thingId: string; values: Map<string, string> }>();
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [changed, setChanged] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const values = propertyValues(thing);
    const before = previous.current;
    previous.current = { thingId: thing.thingId, values };

    // The first snapshot of a Thing is not a change.
    if (!before || before.thingId !== thing.thingId) {
      timers.current.forEach(clearTimeout);
      timers.current.clear();
      setChanged(new Set());
      return;
    }

    const keys = [...values].filter(([key, value]) => before.values.get(key) !== value).map(([key]) => key);
    if (keys.length === 0) {
      return;
    }
    setChanged((current) => new Set([...current, ...keys]));
    for (const key of keys) {
      clearTimeout(timers.current.get(key));
      timers.current.set(
        key,
        setTimeout(() => {
          timers.current.delete(key);
          setChanged((current) => new Set([...current].filter((k) => k !== key)));
        }, CHANGE_HIGHLIGHT_MS)
      );
    }
  }, [thing]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  return changed;
}
