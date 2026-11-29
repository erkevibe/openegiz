/**
 * Selects the Telemetry history adapter. Swapping storage changes this file
 * and adds an adapter; callers keep using `history.ts` types.
 */
import { TelemetryHistorySource } from './history';
import { createTimescaleHistorySource } from './timescaleHistorySource';

export const DEFAULT_TELEMETRY_DATASOURCE_UID = 'openegiz-telemetry';

export function getTelemetryHistorySource(settings: { telemetryDatasourceUid?: string } = {}): TelemetryHistorySource {
  return createTimescaleHistorySource({ uid: settings.telemetryDatasourceUid || DEFAULT_TELEMETRY_DATASOURCE_UID });
}
