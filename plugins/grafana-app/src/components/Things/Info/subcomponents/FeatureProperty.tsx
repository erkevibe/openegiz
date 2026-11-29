import React from 'react';
import { useStyles2 } from '@grafana/ui';
import { Sparkline } from 'components/Twins/History/Sparkline';
import { FeaturePath, pathKey } from 'telemetry/history';
import { TelemetryHistoryState } from 'telemetry/useTelemetryHistory';
import { capitalize } from 'utils/auxFunctions/general';
import { getStyles } from '../ThingInfo.styles';

interface Parameters {
  label: string;
  value: React.ReactNode;
  changed: boolean;
  /** Numeric leaves of this property that get a history sparkline. */
  numericPaths: FeaturePath[];
  history: TelemetryHistoryState;
}

// Must stay a module-level component: the highlight is a CSS transition, which
// needs the DOM node to survive live updates.
export function FeatureProperty({ label, value, changed, numericPaths, history }: Parameters) {
  const styles = useStyles2(getStyles);

  return (
    <div className={styles.kvContainer}>
      <span className={styles.kvLabel}>{capitalize(label)}</span>
      <div className={`${styles.kvValue} ${styles.liveValue}`} data-changed={changed ? 'true' : undefined}>
        {value}
      </div>
      {numericPaths.map((path) => (
        <div key={pathKey(path)}>
          {/* Nested leaves are named by their path below this property. */}
          {path.property.length > 1 && <span className={styles.kvLabel}>{path.property.slice(1).join(' / ')}</span>}
          <Sparkline series={history.series[pathKey(path)]} loading={history.loading} error={history.error} />
        </div>
      ))}
    </div>
  );
}
