import React, { useEffect, useState } from 'react';
import { AppEvents, GrafanaTheme2 } from '@grafana/data';
import { Button, Field, Form, Input, useStyles2, Spinner } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { getAppEvents } from '@grafana/runtime';
import { css } from '@emotion/css';
import { duplicateTwinService } from 'services/TwinsService';
import { useNavigate } from 'react-router';
import { checkIsEditor } from 'utils/auxFunctions/auth';
import { PLUGIN_BASE_URL } from 'utils/data/consts';
import logger from 'utils/logger';

// --- Interfaces ---
interface TwinCopyProps {
    id: string;
}

interface DuplicateForm {
    id: string;
    namespace: string;
}

// --- Custom Hook (Lógica) ---
// Puedes mover esto a un archivo separado 'useTwinCopy.ts' si prefieres
const useTwinCopy = (sourceId: string) => {
    const appEvents = getAppEvents();
    const [isLoading, setIsLoading] = useState(false);
    const navigate = useNavigate();

    const handleDuplicateTwin = async (data: DuplicateForm) => {
        setIsLoading(true);

        try {
            // La lógica original concatenaba namespace + id
            await duplicateTwinService(sourceId, `${data.namespace}:${data.id}`);

            appEvents.publish({
                type: AppEvents.alertSuccess.name,
                payload: [t('twins.copy.done', 'The Twin has been duplicated successfully. You can access it from the Twins tab.')]
            });
        } catch (error) {
            appEvents.publish({
                type: AppEvents.alertError.name,
                payload: [t('twins.copy.failed', 'The Twin could not be duplicated. Check the fields entered and the API connection.')]
            });
        } finally {
            setIsLoading(false);
        }
    };

    const goBackToList = (replace = false) => {
        navigate(`${PLUGIN_BASE_URL}/twins/${sourceId}`, { replace });
    };

    return {
        isLoading,
        handleDuplicateTwin,
        goBackToList
    };
};

// --- Componente Principal ---
export function TwinCopy({ id }: TwinCopyProps) {
    const styles = useStyles2(getStyles);
    const { isLoading, handleDuplicateTwin, goBackToList } = useTwinCopy(id);

    const descriptionDuplicate = t('twins.copy.help', 'Enter the ID and namespace you want the duplicate Twin to have. Note that all its children will also be copied.');

    useEffect(() => {
        checkIsEditor().then((res) => {
            if (!res) {
                logger.warn("[Auth] User lacks permissions. Redirecting.");
                goBackToList(true);
            }
        })
    }, [])

    return (
        <div className={styles.centeredWrapper}>
            <div className={styles.formPanel}>

                {/* Header Section */}
                <div className={styles.header}>
                    <div>
                        <h2>{t('twins.copy.title', 'Duplicate Twin')}</h2>
                        <p className={styles.subHeader}>{descriptionDuplicate}</p>
                    </div>
                    <Button variant="secondary" fill="outline" icon="arrow-left" onClick={() => goBackToList()}>
                        {t('common.back', 'Back')}
                    </Button>
                </div>

                {/* Form Section */}
                <Form onSubmit={handleDuplicateTwin} className={styles.formContainer} maxWidth="none">
                    {({ register, errors }) => (
                        <>
                            <Field
                                label={t('common.namespace', 'Namespace')}
                                required
                                disabled={isLoading}
                                invalid={!!errors.namespace}
                                error={errors.namespace?.message}
                            >
                                <Input
                                    {...register("namespace", { required: t('twins.copy.namespace-required', 'Namespace is required') })}
                                    placeholder={t('things.common.example', 'e.g. {{value}}', { value: 'production', interpolation: { escapeValue: false } })}
                                    disabled={isLoading}
                                />
                            </Field>

                            <Field
                                label="ID"
                                required
                                disabled={isLoading}
                                invalid={!!errors.id}
                                error={errors.id?.message}
                            >
                                <Input
                                    {...register("id", { required: t('twins.copy.id-required', 'ID is required') })}
                                    placeholder={t('things.common.example', 'e.g. {{value}}', { value: 'my-new-twin-01', interpolation: { escapeValue: false } })}
                                    disabled={isLoading}
                                />
                            </Field>

                            <div className={styles.buttonGroup}>
                                {isLoading && <Spinner size={20} style={{ marginRight: '10px' }} />}
                                <Button
                                    type="submit"
                                    variant="primary"
                                    disabled={isLoading}
                                >
                                    {isLoading
                                        ? t('twins.copy.duplicating', 'Duplicating...')
                                        : t('twins.copy.duplicate', 'Duplicate')}
                                </Button>
                            </div>
                        </>
                    )}
                </Form>
            </div>
        </div>
    );
}

const getStyles = (theme: GrafanaTheme2) => ({
    centeredWrapper: css`
        display: flex;
        justify-content: center;
        width: 100%;
        padding-bottom: ${theme.spacing(4)};
    `,
    formPanel: css`
        background-color: ${theme.colors.background.primary};
        border: 1px solid ${theme.colors.border.weak};
        border-radius: ${theme.shape.borderRadius()};
        padding: ${theme.spacing(4)};
        box-shadow: ${theme.shadows.z1};
        width: 100%;
        max-width: 600px;
        display: flex;
        flex-direction: column;
    `,
    header: css`
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        margin-bottom: ${theme.spacing(3)};
        border-bottom: 1px solid ${theme.colors.border.weak};
        padding-bottom: ${theme.spacing(2)};
        
        h2 {
            margin: 0;
            font-size: ${theme.typography.h3.fontSize};
        }
    `,
    subHeader: css`
        color: ${theme.colors.text.secondary};
        margin-top: ${theme.spacing(1)};
        font-size: ${theme.typography.bodySmall.fontSize};
    `,
    formContainer: css`
        display: flex;
        flex-direction: column;
        flex-grow: 1;
    `,
    buttonGroup: css`
        display: flex;
        justify-content: flex-end;
        align-items: center;
        gap: ${theme.spacing(2)};
        margin-top: ${theme.spacing(4)};
        padding-top: ${theme.spacing(2)};
        border-top: 1px solid ${theme.colors.border.weak};
    `
});
