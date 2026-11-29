import { Button, ConfirmModal, Modal, Spinner } from "@grafana/ui"
import React, { useState, Fragment, useEffect } from "react"
import { useNavigate } from 'react-router';
import { t } from '@grafana/i18n';
import { getCurrentUserRole, isEditor, Roles } from 'utils/auxFunctions/auth';
import { enumNotification } from 'utils/auxFunctions/general';
import { PLUGIN_BASE_URL } from 'utils/data/consts';

interface Parameters {
    thingId: string
    isType: boolean
    enableCopy: boolean
    funcDelete: (id: string) => Promise<any>
    funcDeleteChildren?: (id: string) => Promise<any>
}

export const ButtonsInfo = ({ thingId, isType, funcDelete, funcDeleteChildren, enableCopy }: Parameters) => {
    const navigate = useNavigate();

    const resourceSegment = isType ? 'types' : 'twins';
    const resourceRoot = `${PLUGIN_BASE_URL}/${resourceSegment}`;
    
    const messageDelete = isType
        ? t('things.delete.type-title', 'Delete Twin Type')
        : t('things.delete.twin-title', 'Delete Twin')
    const getDeleteBody = (id: string) => isType
        ? t('things.delete.type-body', 'Are you sure you want to remove the Twin Type with ID {{id}}?', { id, interpolation: { escapeValue: false } })
        : t('things.delete.twin-body', 'Are you sure you want to remove the Twin with ID {{id}}?', { id, interpolation: { escapeValue: false } })
    const descriptionDeleteChildren = t('things.delete.children-help', 'Choose if you want to remove the Twin alone, unlinking its children, or remove the Twin and all its children.')
    const messageSuccess = isType
        ? t('things.delete.type-done', 'The Twin Type has been deleted.')
        : t('things.delete.twin-done', 'The Twin has been deleted.')
    const messageError = isType
        ? t('things.delete.type-failed', 'The Twin Type could not be deleted.')
        : t('things.delete.twin-failed', 'The Twin could not be deleted.')
    const descriptionError = t('things.delete.failed-help', 'Refresh the page or check for errors.')

    const [userRole, setUserRole] = useState<string>(Roles.VIEWER)
    const [showDeleteModal, setShowDeleteModal] = useState<string>()
    const [showNotification, setShowNotification] = useState<string>(enumNotification.HIDE)

    useEffect(() => {
        getCurrentUserRole().then((role: string) => setUserRole(role))
    }, [])

    const hideNotification = (success: boolean) => {
        setShowDeleteModal(undefined)
        setShowNotification(enumNotification.HIDE)
        
        if (success) {
            navigate(resourceRoot);
        }
    }

    const deleteThing = (funcToExecute: any, id: string) => {
        setShowDeleteModal(undefined)
        setShowNotification(enumNotification.LOADING)
        try {
            funcToExecute(id).then(() => {
                console.log("OK")
                setShowNotification(enumNotification.SUCCESS)
            }).catch(() => {
                console.log("error")
                setShowNotification(enumNotification.ERROR)
            })
        } catch (e) {
            console.log("error")
            setShowNotification(enumNotification.ERROR)
        }
    }

    const notification = () => {
        if (showDeleteModal !== undefined) {
            const idToDelete = showDeleteModal
            if (!isType && funcDeleteChildren !== undefined) {
                return (
                    <ConfirmModal 
                        isOpen={true} 
                        title={messageDelete} 
                        body={getDeleteBody(idToDelete)} 
                        description={descriptionDeleteChildren} 
                        confirmationText={idToDelete} 
                        confirmText={t('common.with-children', 'With children')} 
                        alternativeText={t('common.without-children', 'Without children')} 
                        dismissText={t('common.cancel', 'Cancel')} 
                        onAlternative={() => deleteThing(funcDelete, idToDelete)} 
                        onDismiss={() => hideNotification(false)} 
                        onConfirm={() => deleteThing(funcDeleteChildren, idToDelete)} 
                    />
                )
            } else {
                return (
                    <ConfirmModal 
                        isOpen={true} 
                        title={messageDelete} 
                        body={getDeleteBody(idToDelete)} 
                        confirmText={t('common.delete', 'Delete')} 
                        dismissText={t('common.cancel', 'Cancel')} 
                        onConfirm={() => deleteThing(funcDelete, idToDelete)} 
                        onDismiss={() => hideNotification(false)} 
                    />
                )
            }
        }
        
        switch (showNotification) {
            case enumNotification.SUCCESS:
                return <Modal title={messageSuccess} icon='check' isOpen={true} onDismiss={() => hideNotification(true)} />
            case enumNotification.ERROR:
                return <Modal title={messageError} icon='exclamation-triangle' isOpen={true} onDismiss={() => hideNotification(false)}>{descriptionError}</Modal>
            case enumNotification.LOADING:
                return (
                    <div style={{ display: 'flex', justifyItems: 'center', justifyContent: 'center', alignContent: 'center'}}>
                        <Spinner size={30} />
                    </div>
                )
            default:
                return null
        }
    }

    const handleOnDelete = (e: any) => {
        e.preventDefault()
        setShowDeleteModal(thingId)
    }

    const handleOnEdit = () => {
        navigate(`${resourceRoot}/${thingId}/edit`);
    };

    const handleOnCopy = () => {
        navigate(`${resourceRoot}/${thingId}/copy`);
    };

    // Si no es editor, no mostramos nada (o podrías retornar null)
    if (!isEditor(userRole)) {
        return null; 
    }

    return (
        <Fragment>
            {notification()}
            
            <div style={{ display: 'flex', gap: '10px' }}>
                {/* 4. BOTÓN EDITAR */}
                <Button 
                    icon="copy" 
                    tooltip={t('common.copy', 'Copy')} 
                    variant="secondary" 
                    onClick={handleOnCopy}
                    hidden={isType}
                >
                    {t('common.copy', 'Copy')}
                </Button>

                {/* 4. BOTÓN EDITAR */}
                <Button 
                    icon="pen" 
                    tooltip={t('common.edit', 'Edit')} 
                    variant="secondary" 
                    onClick={handleOnEdit}
                >
                    {t('common.edit', 'Edit')}
                </Button>

                {/* 5. BOTÓN ELIMINAR */}
                <Button 
                    icon="trash-alt" 
                    tooltip={t('common.delete', 'Delete')} 
                    variant="destructive" 
                    onClick={handleOnDelete}
                >
                    {t('common.delete', 'Delete')}
                </Button>
            </div>
        </Fragment>
    )
}
