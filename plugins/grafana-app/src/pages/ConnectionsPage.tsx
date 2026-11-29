import React from 'react';
import { css } from '@emotion/css';
import { useParams } from 'react-router';
import { GrafanaTheme2, AppPluginMeta, PageLayoutType } from '@grafana/data';
import { useStyles2, Alert } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { PluginPage } from '@grafana/runtime';

// Components
import { ConnectionForm } from 'components/Connections/Form/ConnectionForm';
import { ConnectionsList } from 'components/Connections/List/ConnectionsList';

// --- Types & Enums ---

// Exportamos el Enum para poder usarlo en App.tsx si fuera necesario, 
// o simplemente usamos strings literales en las props.
export enum ConnectionPageMode {
  List = 'list',
  Create = 'create',
  Edit = 'edit',
}

interface ConnectionsPageProps {
  meta: AppPluginMeta;
  pageMode?: ConnectionPageMode;
}

// --- Component ---

export const ConnectionsPage = ({ meta, pageMode = ConnectionPageMode.List }: ConnectionsPageProps) => {
  const styles = useStyles2(getStyles);
  
  const { id } = useParams();
  
  const BASE_PATH = "connections";

  const renderContent = () => {
    // 1. Modo CREATE
    if (pageMode === ConnectionPageMode.Create) {
      return <ConnectionForm path={BASE_PATH} />;
    }

    // 2. Modo EDIT
    if (pageMode === ConnectionPageMode.Edit) {
      if (!id) {
        // Validación de seguridad
        return <Alert title={t('common.error', 'Error')}>{t('connections.page.id-required', 'Connection ID is required for editing.')}</Alert>;
      }
      return <ConnectionForm path={BASE_PATH} existingConnectionId={id} />;
    }

    // 3. Default: Listado
    return <ConnectionsList path={BASE_PATH} />;
  };

  return (
    <PluginPage layout={PageLayoutType.Canvas}>
      <div className={styles.container}>
        {renderContent()}
      </div>
    </PluginPage>
  );
};

// --- Styles ---

const getStyles = (theme: GrafanaTheme2) => ({
  container: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    width: 100%;
  `,
});
