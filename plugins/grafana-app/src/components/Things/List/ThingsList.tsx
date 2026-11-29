import React, { useState, useEffect, useCallback } from 'react';
import { cx } from '@emotion/css';
import { AppEvents } from '@grafana/data';
import {
  LinkButton, Icon, ConfirmModal, Spinner, InlineSwitch,
  useStyles2, Input, Button
} from '@grafana/ui';
import { getAppEvents } from '@grafana/runtime';
import { useNavigate } from 'react-router';
import { t } from '@grafana/i18n';

import { IDittoThing } from 'utils/interfaces/dittoThing';
import { PLUGIN_BASE_URL } from 'utils/data/consts';
import { getCurrentUserRole, isEditor, Roles } from 'utils/auxFunctions/auth';
import { getStyles } from './ThingsList.styles';
import { MainListProps } from './ThingsList.types';
import { ThingCard } from './subcomponents/ThingCard';

// --- Main Component ---

export function ThingsList({
  isType, funcThings, funcDelete, funcDeleteChildren,
  parentId, iniCompactMode = false
}: MainListProps) {

  const styles = useStyles2(getStyles);
  const appEvents = getAppEvents();

  const navigate = useNavigate();
  const resourceSegment = isType ? 'types' : 'twins';
  const resourceRoot = `${PLUGIN_BASE_URL}/${resourceSegment}`;

  // --- ESTADOS DE DATOS ---
  const [things, setThings] = useState<IDittoThing[]>([]);

  // --- ESTADOS DE PAGINACIÓN ---
  const [cursorStack, setCursorStack] = useState<Array<(string | undefined)>>([undefined]);
  const [currentPageIndex, setCurrentPageIndex] = useState<number>(0);
  const [nextCursorFromApi, setNextCursorFromApi] = useState<string | undefined>(undefined);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);

  // --- ESTADOS DE BÚSQUEDA ---
  const [inputValue, setInputValue] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // --- ESTADOS UI ---
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [deleteModalId, setDeleteModalId] = useState<string | undefined>(undefined);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  // Visual filters
  const [compactMode, setCompactMode] = useState<boolean>(iniCompactMode);
  const [userRole, setUserRole] = useState<string>(Roles.VIEWER);

  const newLabel = isType
    ? t('things.list.new-type', 'New Twin Type')
    : t('things.list.new-twin', 'New Twin');
  const userIsEditor = isEditor(userRole);
  const PAGE_SIZE = 12;

  // --- LÓGICA DE CARGA ---
  const fetchPage = useCallback(async (cursor: string | undefined, search: string) => {
    setIsLoading(true);
    try {
      // @ts-ignore
      const res = await funcThings(cursor, PAGE_SIZE, search, parentId);

      let loadedItems: IDittoThing[] = [];
      let loadedCursor: string | undefined = undefined;

      if (res && typeof res === 'object' && 'items' in res) {
        loadedItems = res.items;
        loadedCursor = res.cursor;
      } else if (Array.isArray(res)) {
        loadedItems = res;
      }

      setThings(loadedItems);
      setNextCursorFromApi(loadedCursor);
      setHasNextPage(!!loadedCursor);

    } catch (error) {
      console.error(error);
      appEvents.publish({ type: AppEvents.alertError.name, payload: [t('things.list.fetch-failed', 'Error fetching items')] });
    } finally {
      setIsLoading(false);
    }
  }, [funcThings, appEvents]);

  useEffect(() => {
    const cursorToLoad = cursorStack[currentPageIndex];
    fetchPage(cursorToLoad, searchQuery);
    getCurrentUserRole().then(setUserRole);
  }, [currentPageIndex, searchQuery, fetchPage]);

  const filteredThings = things;

  // --- ACCIONES ---

  const goNext = () => {
    if (hasNextPage && nextCursorFromApi) {
      const newStack = [...cursorStack.slice(0, currentPageIndex + 1), nextCursorFromApi];
      setCursorStack(newStack);
      setCurrentPageIndex(currentPageIndex + 1);
    }
  };

  const goPrev = () => {
    if (currentPageIndex > 0) {
      setCurrentPageIndex(currentPageIndex - 1);
    }
  };

  const triggerSearch = () => {
    setCursorStack([undefined]);
    setCurrentPageIndex(0);
    setSearchQuery(inputValue);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      triggerSearch();
    }
  };

  const handleDelete = async (id: string, withChildren: boolean) => {
    setDeleteModalId(undefined);
    setIsDeleting(true);
    const deleteFunc = withChildren && funcDeleteChildren ? funcDeleteChildren : funcDelete;
    try {
      await deleteFunc(id);
      appEvents.publish({
        type: AppEvents.alertSuccess.name,
        payload: [
          isType
            ? t('things.delete.type-done', 'The Twin Type has been deleted.')
            : t('things.delete.twin-done', 'The Twin has been deleted.'),
        ],
      });
      setThings(prev => prev.filter(thing => thing.thingId !== id));
    } catch (error) {
      console.error(error);
      appEvents.publish({
        type: AppEvents.alertError.name,
        payload: [
          isType
            ? t('things.delete.type-failed', 'The Twin Type could not be deleted.')
            : t('things.delete.twin-failed', 'The Twin could not be deleted.'),
        ],
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCreate = () => {
    if (parentId) {
      navigate(`${resourceRoot}/${parentId}/new`);
    } else {
      navigate(`${resourceRoot}/new`);
    }
  };

  // --- RENDERIZADO AUXILIAR ---

  const wizardPath = parentId ? `${resourceRoot}/${parentId}/wizard` : `${resourceRoot}/wizard`;
  const renderWizardButton = () =>
    !isType && userIsEditor ? (
      <LinkButton icon="layer-group" variant="primary" href={wizardPath} data-testid="twins-new-from-type">
        {t('twins.wizard.list-button', 'New Twin from Twin Type')}
      </LinkButton>
    ) : null;

  const renderPagination = () => {
    // Solo mostrar paginación si hay items o si estamos navegando (no en carga inicial vacía)
    if (things.length === 0 && currentPageIndex === 0) { return null };

    return (
      <div className={styles.paginationBar}>
        <Button
          variant="secondary"
          fill="outline"
          size="sm"
          icon="arrow-left"
          onClick={goPrev}
          disabled={currentPageIndex === 0 || isLoading}
        >
          {t('common.previous', 'Previous')}
        </Button>

        <span className={styles.pageInfo}>
          {t('things.list.page', 'Page {{page}}', { page: currentPageIndex + 1, interpolation: { escapeValue: false } })}
        </span>

        <Button
          variant="secondary"
          fill="outline"
          size="sm"
          onClick={goNext}
          disabled={!hasNextPage || isLoading}
        >
          {t('common.next', 'Next')} <Icon name="arrow-right" style={{ marginLeft: 8 }} />
        </Button>
      </div>
    );
  };

  // --- RENDERIZADO PRINCIPAL ---

  // Loading Inicial pantalla completa
  if (isLoading && things.length === 0 && currentPageIndex === 0) {
    return <div className={styles.loadingContainer}><Spinner size={20} /></div>;
  }

  const getEmptyText = () => {
    if (parentId) {
      return isType
        ? t('things.list.no-type-children', 'There are no children configured for this Twin Type yet.')
        : t('things.list.no-twin-children', 'There are no children configured for this Twin yet.');
    }
    return isType ? t('things.list.no-types', 'There are no Twin Types') : t('things.list.no-twins', 'There are no Twins');
  };

  // Empty State
  if (!isLoading && things.length === 0 && !searchQuery && currentPageIndex === 0) {
    return (
      <div className={styles.centerContent}>
        <h3>
          {isType
            ? t('things.list.no-types-found', 'No Twin Types found')
            : t('things.list.no-twins-found', 'No Twins found')}
        </h3>
        <p>{getEmptyText()}</p>
        <div className="d-flex justify-content-center flex-wrap" style={{ gap: 8 }}>
          {renderWizardButton()}
          <LinkButton icon="plus" hidden={!userIsEditor} variant={isType ? 'primary' : 'secondary'} onClick={handleCreate}>
            {newLabel}
          </LinkButton>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {/* --- TOOLBAR REORGANIZADA --- */}
      <div className={cx('row justify-content-between align-items-center', styles.toolbar)}>

        {/* IZQUIERDA: Buscador + Filtros */}
        <div className="col-12 col-md-9 mb-2 d-flex align-items-center flex-wrap">
          {/* Input Buscador */}
          <div style={{ flexGrow: 1, maxWidth: '400px', marginRight: '20px' }}>
            <Input
              value={inputValue}
              onChange={(e) => setInputValue(e.currentTarget.value)}
              onKeyDown={handleSearchKeyDown}
              prefix={<Icon name="search" />}
              suffix={
                <Icon
                  name="arrow-right"
                  style={{ cursor: 'pointer', opacity: inputValue ? 1 : 0.5 }}
                  onClick={triggerSearch}
                  title={t('things.list.search-hint', 'Press Enter to search')}
                />
              }
              placeholder={t('things.list.search-placeholder', 'Search ID or name...')}
            />
          </div>

          {/* Filtros a la derecha del search */}
          <div className="d-flex align-items-center">
            <InlineSwitch
              value={compactMode}
              onChange={() => setCompactMode(!compactMode)}
              label={t('things.list.compact', 'Compact')}
              showLabel={true}
              className={styles.switchSpacing}
            />
          </div>
        </div>

        {/* DERECHA: Botón Nuevo */}
        <div className="col-12 col-md-3 mb-2 d-flex justify-content-end flex-wrap" style={{ gap: 8 }}>
          {renderWizardButton()}
          <LinkButton icon="plus" hidden={!userIsEditor} variant={isType ? 'primary' : 'secondary'} onClick={handleCreate}>
            {newLabel}
          </LinkButton>
        </div>
      </div>

      {isDeleting && (
        <div className={styles.loadingContainer}><Spinner inline={true} size={20} /></div>
      )}

      {/* --- PAGINACIÓN SUPERIOR --- */}
      {renderPagination()}

      {/* --- GRID DE TARJETAS --- */}
      {isLoading ? (
        <div className={styles.loadingContainer}><Spinner size={32} /></div>
      ) : (
        <div className="row">
          {filteredThings.length > 0 ? (
            filteredThings.map(item => (
              <ThingCard
                key={item.thingId} thing={item} isEditor={userIsEditor}
                isCompact={compactMode} styles={styles} parentId={parentId} isType={isType}
                onDelete={(id: any) => setDeleteModalId(id)} resourceRoot={resourceRoot}
              />
            ))
          ) : (
            <div className={styles.loadingContainer}>
              <h5>{t('things.list.no-results', 'No items found matching "{{query}}"', { query: searchQuery, interpolation: { escapeValue: false } })}</h5>
            </div>
          )}
        </div>
      )}

      {/* MODAL BORRADO */}
      {!!deleteModalId && (
        <ConfirmModal
          isOpen={true}
          title={
            isType
              ? t('things.delete.type-title', 'Delete Twin Type')
              : t('things.delete.twin-title', 'Delete Twin')
          }
          body={
            isType
              ? t('things.delete.type-body', 'Are you sure you want to remove the Twin Type with ID {{id}}?', { id: deleteModalId, interpolation: { escapeValue: false } })
              : t('things.delete.twin-body', 'Are you sure you want to remove the Twin with ID {{id}}?', { id: deleteModalId, interpolation: { escapeValue: false } })
          }
          description={!isType && funcDeleteChildren ? t('things.delete.choose-type', 'Choose removal type.') : undefined}
          confirmText={!isType && funcDeleteChildren ? t('common.with-children', 'With children') : t('common.delete', 'Delete')}
          alternativeText={!isType && funcDeleteChildren ? t('common.without-children', 'Without children') : undefined}
          dismissText={t('common.cancel', 'Cancel')}
          onConfirm={() => handleDelete(deleteModalId, true)}
          onAlternative={!isType && funcDeleteChildren ? () => handleDelete(deleteModalId, false) : undefined}
          onDismiss={() => setDeleteModalId(undefined)}
        />
      )}
    </div>
  );
}
