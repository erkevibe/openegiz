import React, { useState } from 'react';
import { Input, Icon, LoadingPlaceholder, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { IDittoThing } from 'utils/interfaces/dittoThing';
import { countTypeFeatures, getChildTypes } from 'utils/wizard/twinCreation';
import { getWizardStyles } from './styles';

interface Props {
  types?: IDittoThing[];
  selectedTypeId?: string;
  onSelect: (typeId: string) => void;
}

export const formatChildTypes = (typeId: string, types: IDittoThing[]): string =>
  getChildTypes(typeId, types)
    .map((child) => `${child.typeId} × ${child.count}`)
    .join(', ');

export const TypeStep = ({ types, selectedTypeId, onSelect }: Props) => {
  const styles = useStyles2(getWizardStyles);
  const [query, setQuery] = useState('');

  if (!types) {
    return <LoadingPlaceholder text={t('twins.wizard.type.loading', 'Loading Twin Types…')} />;
  }
  if (types.length === 0) {
    return <p>{t('twins.wizard.type.none', 'There are no Twin Types yet. Create a Twin Type first.')}</p>;
  }

  const needle = query.trim().toLowerCase();
  const visible = types.filter((type) =>
    [type.thingId, type.attributes?.name, type.attributes?.description].some((text) =>
      String(text ?? '')
        .toLowerCase()
        .includes(needle)
    )
  );

  return (
    <div className={styles.column}>
      <Input
        aria-label={t('twins.wizard.type.search-label', 'Search Twin Types')}
        placeholder={t('twins.wizard.type.search-placeholder', 'Search by name, ID or description')}
        prefix={<Icon name="search" />}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {visible.length === 0 && <p>{t('twins.wizard.type.no-match', 'No Twin Type matches your search.')}</p>}
      <div className={styles.typeList}>
        {visible.map((type) => {
          const children = formatChildTypes(type.thingId, types);
          return (
            <button
              key={type.thingId}
              type="button"
              className={styles.typeItem}
              aria-pressed={type.thingId === selectedTypeId}
              data-testid={`wizard-type-${type.thingId}`}
              onClick={() => onSelect(type.thingId)}
            >
              <strong>{type.attributes?.name || type.thingId}</strong>
              <code>{type.thingId}</code>
              {type.attributes?.description && <span>{type.attributes.description}</span>}
              <span className={styles.muted}>
                {t('twins.wizard.type.feature-count', 'Features: {{total}}', { total: countTypeFeatures(type), interpolation: { escapeValue: false } })}
              </span>
              {children && (
                <span className={styles.muted}>
                  {t('twins.wizard.type.child-types', 'Child Twin Types: {{list}}', {
                    list: children,
                    interpolation: { escapeValue: false },
                  })}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
