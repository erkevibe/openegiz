import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

export const getWizardStyles = (theme: GrafanaTheme2) => ({
  wrapper: css`
    display: flex;
    justify-content: center;
    width: 100%;
    padding-bottom: ${theme.spacing(4)};
  `,
  panel: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    width: 100%;
    max-width: 900px;
    padding: ${theme.spacing(3)};
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
  `,
  header: css`
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: ${theme.spacing(2)};

    h2 {
      margin: 0;
      font-size: ${theme.typography.h3.fontSize};
    }
  `,
  steps: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    margin: 0;
    padding: 0;
    list-style: none;

    li {
      flex: 1;
      padding-bottom: ${theme.spacing(1)};
      border-bottom: 2px solid ${theme.colors.border.weak};
      color: ${theme.colors.text.secondary};
    }

    li[aria-current='step'] {
      border-bottom-color: ${theme.colors.primary.main};
      color: ${theme.colors.text.primary};
      font-weight: ${theme.typography.fontWeightMedium};
    }
  `,
  footer: css`
    display: flex;
    justify-content: space-between;
    gap: ${theme.spacing(2)};
    padding-top: ${theme.spacing(2)};
    border-top: 1px solid ${theme.colors.border.weak};
  `,
  column: css`
    display: flex;
    flex-direction: column;
  `,
  row: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(2)};
  `,
  grow: css`
    flex: 1;
    min-width: 220px;
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  typeList: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    max-height: 420px;
    margin-top: ${theme.spacing(1)};
    overflow-y: auto;
  `,
  typeItem: css`
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: ${theme.spacing(0.5)};
    padding: ${theme.spacing(1.5)};
    text-align: left;
    overflow-wrap: anywhere;
    color: ${theme.colors.text.primary};
    background: ${theme.colors.background.secondary};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};

    &:hover {
      border-color: ${theme.colors.border.strong};
    }

    &[aria-pressed='true'] {
      border-color: ${theme.colors.primary.main};
      box-shadow: inset 0 0 0 1px ${theme.colors.primary.main};
    }
  `,
  feature: css`
    margin-bottom: ${theme.spacing(2)};
    padding: ${theme.spacing(1, 2, 0)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};

    legend {
      width: auto;
      margin: 0;
      padding: ${theme.spacing(0, 1)};
      border: 0;
      font-size: ${theme.typography.body.fontSize};
    }
  `,
  operations: css`
    padding-left: ${theme.spacing(3)};
  `,
  operationTitle: css`
    margin-bottom: ${theme.spacing(1)};
    overflow-wrap: anywhere;
  `,
  json: css`
    max-height: 320px;
    overflow: auto;
  `,
});
