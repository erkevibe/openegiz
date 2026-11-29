import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { useParams } from 'react-router';
import { GrafanaTheme2, AppPluginMeta, PageLayoutType } from '@grafana/data';
import { useStyles2, Alert } from '@grafana/ui';
import { PluginPage } from '@grafana/runtime';

import { Context, StaticContext } from 'utils/context/staticContext';
import { fromMetaToValues } from 'utils/auxFunctions/dittoThing';

import { TwinInfo } from 'components/Twins/Info/TwinInfo';
import { TwinsList } from 'components/Twins/List/TwinsList';
import { TwinForm } from 'components/Twins/Form/TwinForm';
import { TwinCopy } from 'components/Twins/Info/subcomponents/TwinCopy';

export enum TwinsPageMode {
  List = 'list',
  Check = 'check',
  Create = 'create',
  Edit = 'edit',
  Copy = 'copy',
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
        return <Alert title="Error">Missing Twin ID for check mode.</Alert>;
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
        return <Alert title="Error">Missing Twin ID for copy mode.</Alert>;
      }
      return <TwinCopy id={id} />;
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
