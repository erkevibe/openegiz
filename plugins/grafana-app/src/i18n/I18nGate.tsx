import React, { useEffect, useState } from 'react';
import { LoadingPlaceholder } from '@grafana/ui';

import { initI18n } from './init';

/** Renders children once the plugin translations are registered. */
export const I18nGate = ({ children }: { children: React.ReactNode }) => {
  const [isReady, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    initI18n()
      .catch(() => undefined)
      .finally(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);
  return isReady ? <>{children}</> : <LoadingPlaceholder text="" />;
};
