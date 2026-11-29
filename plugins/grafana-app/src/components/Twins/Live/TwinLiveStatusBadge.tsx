import React from 'react';
import { Badge, BadgeColor } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { TwinLiveStatus } from 'live/twinLiveUpdates';

export function TwinLiveStatusBadge({ status }: { status: TwinLiveStatus }) {
  const badges: Record<TwinLiveStatus, { text: string; color: BadgeColor }> = {
    connecting: { text: t('twins.live.status-connecting', 'Connecting…'), color: 'blue' },
    live: { text: t('twins.live.status-live', 'Live'), color: 'green' },
    polling: { text: t('twins.live.status-polling', 'Polling'), color: 'orange' },
    offline: { text: t('twins.live.status-offline', 'Offline'), color: 'red' },
  };

  return (
    <span data-testid="twin-live-status" data-status={status} role="status">
      <Badge {...badges[status]} />
    </span>
  );
}
