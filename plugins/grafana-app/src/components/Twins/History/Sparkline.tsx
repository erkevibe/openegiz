import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { TelemetrySeries } from 'telemetry/history';

const WIDTH = 160;
const HEIGHT = 32;
const PADDING = 3;

interface SparklineProps {
  series?: TelemetrySeries;
  loading?: boolean;
  error?: boolean;
}

const formatValue = (value: number): string => String(Number(value.toPrecision(Math.abs(value) < 1000 ? 4 : 7)));

/** Dependency-free inline SVG sparkline of one Telemetry series. */
export function Sparkline({ series, loading = false, error = false }: SparklineProps) {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const points = series?.points ?? [];

  if (points.length === 0) {
    let message = t('twins.history.empty', 'No history yet');
    if (error) {
      message = t('twins.history.error', 'History unavailable');
    } else if (loading) {
      message = t('twins.history.loading', 'Loading history…');
    }
    return (
      <div className={styles.container} data-testid="telemetry-sparkline" data-points={0}>
        <span className={styles.text}>{message}</span>
      </div>
    );
  }

  let min = Infinity;
  let max = -Infinity;
  for (const [, value] of points) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const start = points[0][0];
  const duration = points[points.length - 1][0] - start;
  const coordinates = points.map(([time, value]) => [
    duration === 0 ? WIDTH / 2 : PADDING + ((time - start) / duration) * (WIDTH - 2 * PADDING),
    max === min ? HEIGHT / 2 : HEIGHT - PADDING - ((value - min) / (max - min)) * (HEIGHT - 2 * PADDING),
  ]);
  const [lastX, lastY] = coordinates[coordinates.length - 1];
  const unit = series?.unit ? ` ${series.unit}` : '';
  const last = `${formatValue(points[points.length - 1][1])}${unit}`;
  const summary = t('twins.history.range', 'Last hour: min {{min}}, max {{max}}, last {{last}}', {
    min: `${formatValue(min)}${unit}`,
    max: `${formatValue(max)}${unit}`,
    last,
    interpolation: { escapeValue: false },
  });
  const color = theme.visualization.getColorByName('blue');

  return (
    <div className={styles.container} data-testid="telemetry-sparkline" data-points={points.length}>
      <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={summary}>
        <title>{summary}</title>
        <polyline
          points={coordinates.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <circle cx={lastX} cy={lastY} r={2.5} fill={color} />
      </svg>
      <span className={styles.text}>{last}</span>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    min-height: ${HEIGHT}px;
  `,
  text: css`
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
  `,
});
