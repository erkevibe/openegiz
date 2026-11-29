import React, { useEffect, useState } from 'react';
import { Select, TextArea, Button, Icon, ConfirmModal, useStyles2, Spinner, Alert } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { Roles, getCurrentUserRole, hasAuth } from 'utils/auxFunctions/auth';
import { usePolicyLogic } from './usePolicyLogic';
import { PoliciesListProps } from './PoliciesList.types';
import { getStyles } from './PoliciesList.styles';

export const PoliciesList = ({ path }: PoliciesListProps) => {
    const styles = useStyles2(getStyles);
    const [userRole, setUserRole] = useState<string>(Roles.VIEWER);
    
    const {
        policies,
        selectedId,
        setSelectedId,
        selectedPolicyContent,
        newPolicyJson,
        setNewPolicyJson,
        isLoading,
        isProcessing,
        showDeleteModal,
        setShowDeleteModal,
        onDeleteConfirm,
        onSavePolicy,
        onEditPolicy
    } = usePolicyLogic();

    useEffect(() => {
        getCurrentUserRole().then((role: string) => setUserRole(role));
    }, []);

    if (!hasAuth(userRole, Roles.EDITOR)) {
        return (
            <div className={styles.noPermission}>
                <Icon name="lock" size="xxl" style={{ marginBottom: '10px' }} />
                <h3>{t('policies.list.access-denied', 'Access denied')}</h3>
                <p>{t('policies.list.access-denied-help', 'You need editor privileges to manage policies.')}</p>
            </div>
        );
    }

    return (
        <div className={styles.container}>
            <div className={styles.mainLayout}>
                
                {/* --- LEFT PANEL: VIEW & MANAGE --- */}
                <div className={styles.panel}>
                    <div className={styles.panelHeader}>
                        <span className={styles.panelTitle}>{t('app.nav.policies', 'Policies')}</span>
                        {isLoading && <Spinner size={14} />}
                    </div>
                    
                    {/* Toolbar: Select + Action Buttons */}
                    <div className={styles.toolbar}>
                        <div style={{ flexGrow: 1 }}>
                            <Select
                                options={policies}
                                value={selectedId}
                                onChange={(v) => setSelectedId(v)}
                                prefix={<Icon name="search" />}
                                placeholder={t('policies.list.select', 'Select policy...')}
                                isClearable
                            />
                        </div>
                        
                        {/* Edit Button */}
                        <Button 
                            variant="secondary" 
                            icon="pen" 
                            disabled={!selectedId || isProcessing}
                            onClick={onEditPolicy}
                            tooltip={t('policies.list.edit-tooltip', 'Copy JSON to create/update panel')}
                        >
                            {t('common.edit', 'Edit')}
                        </Button>

                        {/* Delete Button (Full Text) */}
                        <Button 
                            variant="destructive" 
                            icon="trash-alt" 
                            disabled={!selectedId || isProcessing}
                            onClick={() => setShowDeleteModal(true)}
                        >
                            {t('common.delete', 'Delete')}
                        </Button>
                    </div>

                    {/* Read-Only View */}
                    <div className={styles.editorContainer}>
                        <TextArea 
                            className={styles.codeTextArea}
                            value={selectedPolicyContent ? JSON.stringify(selectedPolicyContent, undefined, 4) : ""} 
                            readOnly 
                            placeholder={`// ${t('policies.list.content-placeholder', 'Select a policy to view its content')}`}
                        />
                    </div>
                </div>

                {/* --- RIGHT PANEL: CREATE / UPDATE --- */}
                <div className={styles.panel}>
                    <div className={styles.panelHeader}>
                        <span className={styles.panelTitle}>{t('policies.list.editor-title', 'Create or update policy')}</span>
                        <Icon name="plus-circle" />
                    </div>

                    {/* Disclaimer Alert */}
                    <div className={styles.disclaimerBox}>
                        <Alert
                            title={t('policies.list.disclaimer-title', 'Important configuration')}
                            severity="info"
                            className={styles.disclaimerBox}
                        >
                            {t('policies.list.disclaimer', 'Make sure the default user (set in the plugin configuration) is included in the "entries" list. Otherwise, you will not be able to query this policy or its Twins.')}
                        </Alert>
                    </div>

                    <div className={styles.editorContainer}>
                        <TextArea 
                            className={styles.codeTextArea}
                            value={newPolicyJson}
                            onChange={(e) => setNewPolicyJson(e.currentTarget.value)}
                            placeholder={'{\n  "policyId": "example:my-policy",\n  "entries": []\n}'}
                        />
                    </div>

                    <div className={styles.actionsRow}>
                        <Button 
                            variant="primary" 
                            icon={isProcessing ? "spinner" : "save"}
                            onClick={onSavePolicy}
                            disabled={isProcessing || !newPolicyJson}
                        >
                            {isProcessing ? t('common.saving', 'Saving...') : t('policies.list.save', 'Save policy')}
                        </Button>
                    </div>
                </div>
            </div>

            {/* Confirm Modal */}
            <ConfirmModal
                isOpen={showDeleteModal}
                title={t('policies.list.delete-title', 'Delete policy')}
                body={t('policies.list.delete-body', 'Are you sure you want to delete "{{id}}"? This action cannot be undone.', { id: selectedId?.value, interpolation: { escapeValue: false } })}
                confirmText={t('common.delete', 'Delete')}
                dismissText={t('common.cancel', 'Cancel')}
                icon="trash-alt"
                onConfirm={onDeleteConfirm}
                onDismiss={() => setShowDeleteModal(false)}
            />
        </div>
    );
};

