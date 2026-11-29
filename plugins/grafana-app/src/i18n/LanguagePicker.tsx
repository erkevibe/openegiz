import React from 'react';
import { t } from '@grafana/i18n';
import { Select } from '@grafana/ui';
import type { SelectableValue } from '@grafana/data';

import { LOCALE_NATIVE_NAMES, PluginLocale, SUPPORTED_LOCALES, readLocaleOverride, writeLocaleOverride } from './locale';

const AUTO = 'auto';

/**
 * Plugin-scoped language override. Applying a language reloads the page, the
 * only way to switch every already-rendered string (and Grafana's date
 * formatting) consistently.
 */
export const LanguagePicker = ({ reload = () => window.location.reload() }: { reload?: () => void }) => {
  const current = readLocaleOverride() ?? AUTO;
  const options: Array<SelectableValue<string>> = [
    { value: AUTO, label: t('app.language.auto', 'Auto (Grafana language)') },
    ...SUPPORTED_LOCALES.map((l) => ({ value: l, label: LOCALE_NATIVE_NAMES[l] })),
  ];
  return (
    <Select
      aria-label={t('app.language.label', 'Interface language')}
      data-testid="openegiz-language-picker"
      width={22}
      options={options}
      value={current}
      onChange={(v) => {
        const next = v.value === AUTO ? undefined : (v.value as PluginLocale);
        if ((next ?? AUTO) !== current) {
          writeLocaleOverride(next);
          reload();
        }
      }}
    />
  );
};
