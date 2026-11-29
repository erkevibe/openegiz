// src/components/ConnectionForm/ConnectionForm.tsx
import { AppEvents, SelectableValue, GrafanaTheme2 } from '@grafana/data'
import { getAppEvents } from '@grafana/runtime'
import { css } from '@emotion/css'
import { Alert, Button, Form, FormAPI, RadioButtonGroup, Spinner, useStyles2 } from '@grafana/ui'
import { t } from '@grafana/i18n';
import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import { checkIsEditor } from 'utils/auxFunctions/auth'
import { PLUGIN_BASE_URL } from 'utils/data/consts'
import { useConnectionForm } from './useConnectionForm'
import { defaultOtherConnection, getProtocolOptions, initConnectionData, initProtocol } from './utils/constants'
import { Protocols } from './ConnectionForm.types'
import { createConnectionWithIdService, createConnectionWithoutIdService, getConnectionByIdService } from 'services/ConnectionsService'
import { buildConnectionPayload } from './utils/payloadBuilder'
import { MqttForm } from './MqttForm'
import { OtherConnectionForm } from './OtherConnectionForm'
import logger from 'utils/logger'
import { transformApiDataToFormState } from './utils/transformApiToForm'

interface Parameters {
    path: string
    existingConnectionId?: string
}

export function ConnectionForm({ path, existingConnectionId }: Parameters) {
    const styles = useStyles2(getStyles);
    const appEvents = getAppEvents()
    const navigate = useNavigate()

    const [isSaving, setIsSaving] = useState(false)
    const [selectedProtocol, setSelectedProtocol] = useState<SelectableValue<Protocols>>(initProtocol)
    const [jsonOtherConnection, setJsonOtherConnection] = useState<any>(defaultOtherConnection)
    const [isLoading, setIsLoading] = useState(Boolean(existingConnectionId))
    const [loadedConnectionId, setLoadedConnectionId] = useState<string | undefined>()
    const [loadError, setLoadError] = useState<string | undefined>()
    const [isEditMode, setIsEditMode] = useState(Boolean(existingConnectionId))

    const { currentConnection, setCurrentConnection, handlers } = useConnectionForm(initConnectionData)

    const goBackToList = () => {
        navigate(`${PLUGIN_BASE_URL}/connections`);
    }

    useEffect(() => {
        checkIsEditor().then((res) => {
            if (!res) {
                logger.warn("[Auth] User lacks permissions. Redirecting.");
                navigate(`${PLUGIN_BASE_URL}/twins`, { replace: true });
            }
        })
    }, [])

    useEffect(() => {
        let cancelled = false;
        setLoadError(undefined);
        setLoadedConnectionId(undefined);
        setCurrentConnection(initConnectionData);
        setJsonOtherConnection(defaultOtherConnection);
        setSelectedProtocol(initProtocol);
        setIsEditMode(Boolean(existingConnectionId));

        if (!existingConnectionId) {
            setIsLoading(false);
            return;
        }

        logger.info(`[ConnectionForm] Edit mode enabled. Loading ID: ${existingConnectionId}`)
        setIsLoading(true)

        getConnectionByIdService(existingConnectionId)
            .then(apiData => {
                if (cancelled) { return; }
                const protocol = apiData.connectionType === 'mqtt-5' ? Protocols.MQTT5 : Protocols.OTHERS;
                if (protocol === Protocols.OTHERS) {
                    setCurrentConnection({ ...initConnectionData, id: existingConnectionId });
                    setJsonOtherConnection({ ...apiData, id: undefined })
                } else {
                    const formData = transformApiDataToFormState(apiData);
                    setCurrentConnection(formData);
                }
                setSelectedProtocol({ label: protocol, value: protocol });
                setLoadedConnectionId(existingConnectionId);
            })
            .catch(e => {
                if (cancelled) { return; }
                const msg = t('connections.form.load-failed', 'Failed to load connection data: {{message}}', { message: e.message, interpolation: { escapeValue: false } });
                setLoadError(msg);
                appEvents.publish({ type: AppEvents.alertError.name, payload: [msg] });
            })
            .finally(() => {
                if (!cancelled) { setIsLoading(false); }
            })

        return () => {
            cancelled = true;
        };
    }, [existingConnectionId])


    const handleOnSubmitFinal = () => {
        logger.info("[ConnectionForm] Submitting connection form...");
        setIsSaving(true);

        let submitPromise: Promise<any>;

        if (selectedProtocol.value === Protocols.OTHERS) {
            if (isEditMode) {
                const payload = { ...jsonOtherConnection, id: existingConnectionId };
                submitPromise = createConnectionWithoutIdService(payload);
            } else {
                submitPromise = createConnectionWithoutIdService(jsonOtherConnection);
            }
        } else {
            const payload = buildConnectionPayload(currentConnection, selectedProtocol.value!);
            submitPromise = createConnectionWithIdService(currentConnection.id, payload);
        }

        submitPromise
            .then(() => {
                logger.info(`[ConnectionForm] Connection ${isEditMode ? 'updated' : 'created'} successfully.`);
                appEvents.publish({
                    type: AppEvents.alertSuccess.name,
                    payload: [
                        isEditMode
                            ? t('connections.form.updated', 'Connection updated')
                            : t('connections.form.created', 'Connection created'),
                    ],
                });
                goBackToList();
            })
            .catch((e: Error) => {
                logger.error("[ConnectionForm] Request failed:", e);
                let msg = ""
                try {
                    const response = JSON.parse(e.message)
                    msg = response.message + ". " + response.description
                } catch (e) { }
                appEvents.publish({
                    type: AppEvents.alertError.name,
                    payload: [
                        `${
                            isEditMode
                                ? t('connections.form.update-failed', 'Connection has not been updated.')
                                : t('connections.form.create-failed', 'Connection has not been created.')
                        } ${msg}`,
                    ]
                });
            })
            .finally(() => {
                setIsSaving(false);
            });
    }

    const renderFormByProtocol = () => {
        switch (selectedProtocol.value) {
            case Protocols.MQTT5:
                return <MqttForm
                    connectionData={currentConnection}
                    handlers={handlers}
                    protocol={selectedProtocol.value}
                    isEditMode={isEditMode}
                />
            default:
                return <OtherConnectionForm
                    jsonOtherConnection={jsonOtherConnection}
                    setJsonOtherConnection={setJsonOtherConnection}
                />
        }
    }

    if (
        isLoading ||
        (existingConnectionId && !loadError && loadedConnectionId !== existingConnectionId) ||
        (!existingConnectionId && isEditMode)
    ) {
        return <div style={{ display: 'flex', justifyContent: 'center', padding: 50 }}><Spinner size={20} /></div>
    }

    if (existingConnectionId && loadError) {
        return (
            <div className={styles.centeredWrapper}>
                <div className={styles.formPanel}>
                    <Alert title={t('connections.form.load-error-title', 'Error loading connection')}>{loadError}</Alert>
                    <div>
                        <Button variant="secondary" fill="outline" icon="arrow-left" onClick={goBackToList}>
                            {t('common.back-to-list', 'Back to list')}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    const buttonText = isSaving
        ? (isEditMode ? t('common.updating', 'Updating...') : t('common.creating', 'Creating...'))
        : (isEditMode
            ? t('connections.form.update-button', 'Update connection')
            : t('connections.form.create-button', 'Create connection'));

    const buttonIcon = isSaving ? "spinner" : undefined;

    return (
        <div className={styles.centeredWrapper}>
            <div className={styles.formPanel}>

                {/* Header Section */}
                <div className={styles.header}>
                    <h2>
                        {isEditMode
                            ? t('connections.form.edit-title', 'Edit connection: {{id}}', { id: currentConnection.id, interpolation: { escapeValue: false } })
                            : t('connections.form.create-title', 'Create new connection')}
                    </h2>
                    <Button variant="secondary" fill="outline" icon="arrow-left" onClick={goBackToList}>
                        {t('common.back-to-list', 'Back to list')}
                    </Button>
                </div>

                {/* Protocol Selector */}
                <div className={styles.radioGroupContainer}>
                    <RadioButtonGroup
                        options={getProtocolOptions()}
                        value={selectedProtocol.value}
                        onChange={(v) => setSelectedProtocol({ label: v, value: v })}
                        disabled={isEditMode}
                    />
                </div>

                {/* Main Form Area */}
                <Form id="finalForm" onSubmit={handleOnSubmitFinal} className={styles.formContainer}>
                    {({ register, errors, control }: FormAPI<any>) => {
                        return (
                            <>
                                {renderFormByProtocol()}
                            </>
                        )
                    }}
                </Form>

                {/* Action Buttons Section (OUTSIDE Form, but visually connected) */}
                <div className={styles.buttonGroup}>
                    <Button 
                        variant="primary" 
                        type="submit" 
                        form="finalForm" // Importante: vincula este botón al form de arriba
                        disabled={isSaving} 
                        icon={buttonIcon}
                    >
                        {buttonText}
                    </Button>
                </div>
            </div>
        </div>
    )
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
        max-width: 900px;
        display: flex;
        flex-direction: column;
    `,
    header: css`
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: ${theme.spacing(3)};
        border-bottom: 1px solid ${theme.colors.border.weak};
        padding-bottom: ${theme.spacing(2)};
        
        h2 {
            margin: 0;
            font-size: ${theme.typography.h3.fontSize};
        }
    `,
    radioGroupContainer: css`
        display: flex;
        justify-content: center;
        width: 100%;
        margin-bottom: ${theme.spacing(3)};
    `,
    formContainer: css`
        display: flex;
        flex-direction: column;
        flex-grow: 1;
        width: 100%;
    `,
    buttonGroup: css`
        display: flex;
        justify-content: flex-end;
        gap: ${theme.spacing(2)};
        margin-top: ${theme.spacing(4)};
        padding-top: ${theme.spacing(2)};
        border-top: 1px solid ${theme.colors.border.weak};
    `
});
