import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2, TabsBar, Tab, IconName } from '@grafana/ui';
import { useLocation, useNavigate } from 'react-router';
import logoDarkSrc from '../../img/logo.svg';
import logoLightSrc from '../../img/logo-light.svg';

interface NavItem {
  label: string;
  id: string;
  icon: IconName;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Twins', id: 'twins', icon: 'cube' },
  { label: 'Types', id: 'types', icon: 'sitemap' },
  { label: 'Connections', id: 'connections', icon: 'plug' },
  { label: 'Policies', id: 'policies', icon: 'shield' },
];

interface AppHeaderProps {
  basePath: string;
}

export const AppHeader = ({ basePath }: AppHeaderProps) => {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const navigate = useNavigate();
  const logoSrc = theme.isDark ? logoDarkSrc : logoLightSrc;

  const [activeTabId, setActiveTabId] = useState('twins');

  useEffect(() => {
    const relativePath = location.pathname.startsWith(basePath)
      ? location.pathname.slice(basePath.length)
      : location.pathname;
    const section = relativePath.split('/').filter(Boolean)[0];

    const foundTab = NAV_ITEMS.find((item) => item.id === section);
    setActiveTabId(foundTab ? foundTab.id : 'twins');
  }, [location.pathname, basePath]);

  const onNavigate = (tabId: string) => {
    navigate(`${basePath}/${tabId}`);
  };

  return (
    <header className={styles.header}>
      <div className={styles.logoSection}>
        <img src={logoSrc} alt="OpenEgiz" className={styles.logoImage} />
      </div>

      <div className={styles.navSection}>
        <TabsBar className={styles.tabsBar} hideBorder={true}>
          {NAV_ITEMS.map((item) => (
            <Tab
              key={item.id}
              label={item.label}
              icon={item.icon}
              active={activeTabId === item.id}
              onChangeTab={() => onNavigate(item.id)}
              className={styles.tabItem}
            />
          ))}
        </TabsBar>
      </div>
    </header>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  header: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 56px;
    padding: 0 ${theme.spacing(2)};
    background: ${theme.colors.background.primary};
    border-bottom: 1px solid ${theme.colors.border.weak};
    flex-shrink: 0;
    width: 100%;
    box-sizing: border-box;
    overflow-x: hidden;
    position: sticky;
    top: 40px;
    z-index: 1000;
  `,
  logoSection: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1.5)};
    flex-shrink: 0;
  `,
  logoImage: css`
    height: 44px;
    width: auto;
    display: block;
  `,
  navSection: css`
    height: 100%;
    display: flex;
    align-items: flex-end;
    flex-grow: 1;
    min-width: 0;
    justify-content: flex-end;
  `,
  tabsBar: css`
    margin-bottom: 0 !important;
    border-bottom: none !important;
    max-width: 100%;
    overflow-x: auto;
    &::-webkit-scrollbar {
      display: none;
    }
    scrollbar-width: none;
  `,
  tabItem: css`
    padding-top: ${theme.spacing(1.5)} !important;
    padding-bottom: ${theme.spacing(1)} !important;
    margin-bottom: -1px;
    white-space: nowrap;
  `,
});
