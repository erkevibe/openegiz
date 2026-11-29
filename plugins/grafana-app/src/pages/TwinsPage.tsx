import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { useParams } from 'react-router';
import { GrafanaTheme2, AppPluginMeta, PageLayoutType } from '@grafana/data';
import { useStyles2, Alert } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { PluginPage } from '@grafana/runtime';

import { Context, StaticContext } from 'utils/context/staticContext';
import { fromMetaToValues } from 'utils/auxFunctions/dittoThing';

import { TwinInfo } from 'components/Twins/Info/TwinInfo';
import { TwinsList } from 'components/Twins/List/TwinsList';
import { TwinForm } from 'components/Twins/Form/TwinForm';
import { TwinCopy } from 'components/Twins/Info/subcomponents/TwinCopy';
import { TwinWizard } from 'components/Twins/Wizard/TwinWizard';

export enum TwinsPageMode {
  List = 'list',
  Check = 'check',
  Create = 'create',
  Edit = 'edit',
  Copy = 'copy',
  Wizard = 'wizard',
}

interface TwinsPageProps {
  meta: AppPluginMeta;
  pageMode?: TwinsPageMode;
}

export const TwinsPage = ({ meta, pageMode = TwinsPageMode.List }: TwinsPageProps) => {
  const styles = useStyles2(getStyles);
  const BASE_PATH = 'twins';
  const { id, section } = useParams();

  const valueMeta: Context = useMemo(() => fromMetaToValues(meta), [meta]);

  const renderContent = () => {
    if (pageMode === TwinsPageMode.Check) {
      if (!id) {
        return <Alert title={t('common.error', 'Error')}>{t('twins.page.id-missing-view', 'A Twin ID is required to view a Twin.')}</Alert>;
      }
      return <TwinInfo path={BASE_PATH} id={id} meta={meta} section={section} />;
    }

    if (pageMode === TwinsPageMode.Create) {
      return <TwinForm meta={meta} parentId={id} />;
    }

    if (pageMode === TwinsPageMode.Edit) {
      if (!id) {
        return <TwinsList />;
      }
      return <TwinForm meta={meta} twinId={id} />;
    }

    if (pageMode === TwinsPageMode.Copy) {
      if (!id) {
        return <Alert title={t('common.error', 'Error')}>{t('twins.page.id-missing-copy', 'A Twin ID is required to duplicate a Twin.')}</Alert>;
      }
      return <TwinCopy id={id} />;
    }

    if (pageMode === TwinsPageMode.Wizard) {
      return <TwinWizard key={id ?? ''} parentTwinId={id} />;
    }

    return <TwinsList />;
  };

  return (
    <PluginPage layout={PageLayoutType.Canvas}>
      <div className={styles.container}>
        <StaticContext.Provider value={valueMeta}>{renderContent()}</StaticContext.Provider>
      </div>
    </PluginPage>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  container: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    width: 100%;
    min-height: 100%;
  `,
});
