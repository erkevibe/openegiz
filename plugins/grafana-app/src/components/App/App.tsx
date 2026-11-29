import React from 'react';
import { Route, Routes } from 'react-router';
import { AppRootProps, OrgRole } from '@grafana/data';
import { config, PluginPage } from '@grafana/runtime';
import { t } from '@grafana/i18n';

import { ConnectionPageMode, ConnectionsPage } from 'pages/ConnectionsPage';
import { TwinsPage, TwinsPageMode } from 'pages/TwinsPage';
import { PoliciesPage, PoliciesPageMode } from 'pages/PoliciesPage';
import { TypesPage, TypesPageMode } from 'pages/TypesPage';
import { configureProxyRoutes } from 'services/FetchService';
import { AppHeader } from './AppHeader';

export const App = ({ meta }: AppRootProps) => {
  configureProxyRoutes(meta.jsonData);
  const canManageConnections = config.bootData.user.orgRole === OrgRole.Admin;
  const basePath = `/a/${meta.id}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
      <AppHeader basePath={basePath} canManageConnections={canManageConnections} />
      <Routes>
        {canManageConnections && (
          <>
            <Route path="connections/new" element={<ConnectionsPage meta={meta} pageMode={ConnectionPageMode.Create} />} />
            <Route path="connections/:id/edit" element={<ConnectionsPage meta={meta} pageMode={ConnectionPageMode.Edit} />} />
            <Route path="connections" element={<ConnectionsPage meta={meta} pageMode={ConnectionPageMode.List} />} />
          </>
        )}

        {/* TWINS */}
        <Route path="twins/new" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Create} />} />
        <Route path="twins/:id/new" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Create} />} />
        <Route path="twins/wizard" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Wizard} />} />
        <Route path="twins/:id/wizard" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Wizard} />} />
        <Route path="twins/:id/edit" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Edit} />} />
        <Route path="twins/:id/copy" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Copy} />} />
        <Route path="twins/:id/:section" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Check} />} />
        <Route path="twins/:id" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.Check} />} />
        <Route path="twins" element={<TwinsPage meta={meta} pageMode={TwinsPageMode.List} />} />

        {/* TYPES */}
        <Route path="types/new" element={<TypesPage meta={meta} pageMode={TypesPageMode.Create} />} />
        <Route path="types/:id/new" element={<TypesPage meta={meta} pageMode={TypesPageMode.Create} />} />
        <Route path="types/:id/edit" element={<TypesPage meta={meta} pageMode={TypesPageMode.Edit} />} />
        <Route path="types/:id/:section" element={<TypesPage meta={meta} pageMode={TypesPageMode.Check} />} />
        <Route path="types/:id" element={<TypesPage meta={meta} pageMode={TypesPageMode.Check} />} />
        <Route path="types" element={<TypesPage meta={meta} pageMode={TypesPageMode.List} />} />

        {/* POLICIES */}
        <Route path="policies" element={<PoliciesPage pageMode={PoliciesPageMode.List} />} />

        {/* DEFAULT & 404 */}
        <Route index element={<TwinsPage meta={meta} />} />
        <Route
          path="*"
          element={
            <PluginPage>
              <div className="page-center">
                <h3>{t('app.not-found', 'Page not found')}</h3>
              </div>
            </PluginPage>
          }
        />
      </Routes>
    </div>
  );
};

export default App;
