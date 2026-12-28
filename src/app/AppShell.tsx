import { Check, FolderPlus, Globe, Library, Sparkles, Terminal, Upload } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BackgroundEngines } from '@/app/BackgroundEngines';
import {
  GlobalModalsHost,
  preloadCommandPalette,
  preloadItemInspectorModal,
  type ShelfDialogState,
  type TagDialogState,
} from '@/app/GlobalModalsHost';
import { ImportHost, useImportTrigger } from '@/app/ImportHost';
import { isSecondarySection, type BuiltinSectionId } from '@/app/sections';
import { ViewErrorBoundary } from '@/app/ViewErrorBoundary';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Skeleton } from '@/components/ui/skeleton';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { BookItemActions } from '@/features/library/components/BookItemMenu';
import { BookShelfGrid } from '@/features/library/components/BookShelfGrid';
import { LibraryHeader } from '@/features/library/components/LibraryHeader';
import { TypeFilterBar } from '@/features/library/components/TypeFilterBar';
import { useGlobalShortcuts } from '@/features/library/hooks/useGlobalShortcuts';
import {
  useOpenBookExternally,
  useToggleItemFavorite,
  useUpdateItem,
} from '@/features/library/hooks/useLibraryMutations';
import {
  useIsTauriRuntime,
  useLibraryBootstrap,
  useLibraryViewSnapshot,
  useNavigationCounts,
} from '@/features/library/hooks/useLibraryQueries';
import { useSeedSampleLibrary } from '@/features/library/hooks/useSampleLibrary';
import {
  getSectionHeading,
  groupItemsByShelf,
  shouldGroupByShelf,
} from '@/features/library/lib/libraryGrouping';
import { Sidebar } from '@/features/shelves/components/Sidebar';
import { useShelves, useTags } from '@/features/shelves/hooks/useShelvesAndTags';
import { CITATION_FORMAT_LABELS, copyTextToClipboard, formatCitation } from '@/lib/citations';
import { getNavigationSectionKey, useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useSelectionStore } from '@/store/selectionStore';
import type {
  ItemStatus,
  ItemType,
  LibraryItemWithRelations,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

const loadHighlightsView = () =>
  import('@/features/highlights/components/HighlightsView').then((m) => ({
    default: m.HighlightsView,
  }));
const loadBookListView = () =>
  import('@/features/library/components/BookListView').then((m) => ({
    default: m.BookListView,
  }));
const loadBulkActionBar = () =>
  import('@/features/library/components/BulkActionBar').then((m) => ({
    default: m.BulkActionBar,
  }));
const loadReaderWorkspaceView = () =>
  import('@/features/reader/components/ReaderWorkspaceView').then((m) => ({
    default: m.ReaderWorkspaceView,
  }));
const loadStatsView = () =>
  import('@/features/stats/components/StatsView').then((m) => ({
    default: m.StatsView,
  }));
const loadNotesView = () =>
  import('@/features/notes/components/NotesView').then((m) => ({
    default: m.NotesView,
  }));
const loadReviewView = () =>
  import('@/features/flashcards/components/ReviewView').then((m) => ({
    default: m.ReviewView,
  }));
const loadBookSearchView = () =>
  import('@/features/search/components/BookSearchView').then((m) => ({
    default: m.BookSearchView,
  }));
const loadSettingsView = () =>
  import('@/features/settings/components/SettingsView').then((m) => ({
    default: m.SettingsView,
  }));

const SECTION_PRELOADERS: Partial<Record<BuiltinSectionId, () => Promise<unknown>>> = {
  highlights: loadHighlightsView,
  review: loadReviewView,
  search: loadBookSearchView,
  notes: loadNotesView,
  stats: loadStatsView,
  settings: loadSettingsView,
};

function preloadSectionView(section: BuiltinSectionId): void {
  const loader = SECTION_PRELOADERS[section];
  if (loader) {
    void loader();
  }
}

export function preloadReaderWorkspaceView(): void {
  void loadReaderWorkspaceView();
}

export function preloadBookListView(): void {
  void loadBookListView();
}

const LazyHighlightsView = lazy(loadHighlightsView);
const LazyBookListView = lazy(loadBookListView);
const LazyBulkActionBar = lazy(loadBulkActionBar);
const LazyReaderWorkspaceView = lazy(loadReaderWorkspaceView);
const LazyStatsView = lazy(loadStatsView);
const LazyNotesView = lazy(loadNotesView);
const LazyReviewView = lazy(loadReviewView);
const LazyBookSearchView = lazy(loadBookSearchView);
const LazySettingsView = lazy(loadSettingsView);

function ConnectedSidebarProvider({ children }: { children: ReactNode }) {
  const sidebarOpen = usePreferencesStore((s) => s.sidebarOpen);
  const setSidebarOpen = usePreferencesStore((s) => s.setSidebarOpen);

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      className="h-screen overflow-hidden"
    >
      {children}
    </SidebarProvider>
  );
}

const READER_LOADING_SKELETON = (
  <div className="flex h-screen w-screen flex-col bg-background">
    <div className="flex h-12 items-center justify-between border-b border-border bg-sidebar px-4">
      <Skeleton className="h-6 w-36" />
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-6 w-28" />
    </div>
    <div className="flex flex-1 items-center justify-center p-8">
      <Skeleton className="h-[78vh] w-[540px] rounded-md" />
    </div>
  </div>
);

const EMPTY_NAV_COUNTS = {
  inbox: 0,
  all: 0,
  favorites: 0,
  recent: 0,
  highlights: 0,
  notes: 0,
  due_flashcards: 0,
};

const EMPTY_TYPE_COUNTS: Record<ItemType | 'all', number> = {
  all: 0,
  book: 0,
  summary: 0,
  article: 0,
  paper: 0,
  course: 0,
  unsorted: 0,
};

const EMPTY_STATUS_COUNTS: Record<ItemStatus | 'all', number> = {
  all: 0,
  inbox: 0,
  to_read: 0,
  reading: 0,
  reference: 0,
  finished: 0,
};

const EMPTY_SHELVES: ShelfWithCount[] = [];
const EMPTY_TAGS: TagWithCount[] = [];
const EMPTY_ITEMS: LibraryItemWithRelations[] = [];

const LIBRARY_LOADING_SKELETON = (
  <div
    role="status"
    aria-label="Cargando biblioteca"
    className="grid grid-cols-[repeat(auto-fill,minmax(158px,158px))] gap-x-6 gap-y-8 px-6 py-6"
  >
    {Array.from({ length: 8 }, (_, idx) => (
      <div key={idx} className="space-y-2.5">
        <Skeleton className="aspect-[2/3] w-full rounded-md" />
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </div>
    ))}
  </div>
);

function AppShellInner() {
  const tauriActive = useIsTauriRuntime();
  const { isImporting, importFromDialog } = useImportTrigger();

  const activeSection = useNavigationStore((s) => s.activeSection);
  const isSecondaryView = isSecondarySection(activeSection);
  const sectionKey = getNavigationSectionKey(activeSection);
  const navigate = useNavigationStore((s) => s.navigate);
  const activeTypeFilter = useNavigationStore((s) => s.activeTypeFilter);
  const setActiveTypeFilter = useNavigationStore((s) => s.setActiveTypeFilter);
  const activeStatusFilter = useNavigationStore((s) => s.activeStatusFilter);
  const setActiveStatusFilter = useNavigationStore((s) => s.setActiveStatusFilter);
  const setSaveArticleDialogOpen = useNavigationStore((s) => s.setSaveArticleDialogOpen);
  const setSelectedItemId = useNavigationStore((s) => s.setSelectedItemId);
  const readerTarget = useNavigationStore((s) => s.readerTarget);
  const openReader = useNavigationStore((s) => s.openReader);
  const openReaderInSplit = useNavigationStore((s) => s.openReaderInSplit);
  const closeReader = useNavigationStore((s) => s.closeReader);

  const viewMode = usePreferencesStore((s) => s.viewMode);
  const sortBy = usePreferencesStore((s) => s.sortBy);
  const groupByShelf = usePreferencesStore((s) => s.groupByShelf);

  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const selectedItemIds = useSelectionStore((s) => s.selectedItemIds);
  const toggleItemSelection = useSelectionStore((s) => s.toggleItemSelection);
  const selectItemRange = useSelectionStore((s) => s.selectItemRange);
  const selectAllItems = useSelectionStore((s) => s.selectAllItems);
  const clearSelection = useSelectionStore((s) => s.clearSelection);

  const [shelfDialogState, setShelfDialogState] = useState<ShelfDialogState>({
    open: false,
    editingShelf: null,
    parentId: null,
  });
  const [tagDialogState, setTagDialogState] = useState<TagDialogState>({
    open: false,
    editingTag: null,
  });
  const [itemPendingDelete, setItemPendingDelete] = useState<LibraryItemWithRelations | null>(null);
  const [citationToast, setCitationToast] = useState<string | null>(null);
  const citationToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (citationToastTimerRef.current !== null) {
        window.clearTimeout(citationToastTimerRef.current);
      }
    };
  }, []);

  const showCitationToast = useCallback((message: string) => {
    setCitationToast(message);
    if (citationToastTimerRef.current !== null) {
      window.clearTimeout(citationToastTimerRef.current);
    }
    citationToastTimerRef.current = window.setTimeout(() => {
      setCitationToast(null);
      citationToastTimerRef.current = null;
    }, 2200);
  }, []);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const libraryQueriesEnabled = !readerTarget;
  const bootstrapQuery = useLibraryBootstrap(
    activeSection,
    activeTypeFilter,
    activeStatusFilter,
    sortBy,
    libraryQueriesEnabled,
  );
  const bootstrapSettled = bootstrapQuery.isSuccess || bootstrapQuery.isError;
  const sidebarQueriesEnabled = libraryQueriesEnabled && bootstrapSettled;

  const shelvesQuery = useShelves(sidebarQueriesEnabled);
  const tagsQuery = useTags(sidebarQueriesEnabled);
  const navCountsQuery = useNavigationCounts(sidebarQueriesEnabled);
  const seedSample = useSeedSampleLibrary();
  const updateItem = useUpdateItem();
  const toggleItemFavorite = useToggleItemFavorite();
  const openBookExternally = useOpenBookExternally();

  const updateItemMutate = updateItem.mutate;
  const toggleItemFavoriteMutate = toggleItemFavorite.mutate;
  const openBookExternallyMutateAsync = openBookExternally.mutateAsync;

  const shelves = shelvesQuery.data ?? EMPTY_SHELVES;
  const tags = tagsQuery.data ?? EMPTY_TAGS;
  const navCounts = navCountsQuery.data ?? EMPTY_NAV_COUNTS;
  const shelvesReady = bootstrapSettled || shelvesQuery.isFetched;

  const viewSnapshotQuery = useLibraryViewSnapshot(
    activeSection,
    shelves,
    activeTypeFilter,
    activeStatusFilter,
    sortBy,
    sidebarQueriesEnabled,
    shelvesReady,
  );

  const typeCounts = viewSnapshotQuery.data?.counts_by_type ?? EMPTY_TYPE_COUNTS;
  const statusCounts = viewSnapshotQuery.data?.counts_by_status ?? EMPTY_STATUS_COUNTS;
  const items = viewSnapshotQuery.data?.items ?? EMPTY_ITEMS;
  const isLibraryLoading =
    viewSnapshotQuery.isLoading || (bootstrapQuery.isLoading && !viewSnapshotQuery.data);

  const isGroupedGrid =
    viewMode === 'grid' && shouldGroupByShelf(activeSection, groupByShelf, shelves);

  const shelfGroups = useMemo(
    () => (isGroupedGrid ? groupItemsByShelf(items, shelves, activeSection) : null),
    [isGroupedGrid, items, shelves, activeSection],
  );

  const orderedItemIds = useMemo(() => {
    if (!shelfGroups) {
      return items.map((item) => item.id);
    }
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const group of shelfGroups) {
      for (const item of group.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          ids.push(item.id);
        }
      }
    }
    return ids;
  }, [items, shelfGroups]);

  const orderedItemIdsRef = useRef(orderedItemIds);
  useEffect(() => {
    orderedItemIdsRef.current = orderedItemIds;
  }, [orderedItemIds]);

  const selectedIdsSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);
  const selectedItems = useMemo(
    () => items.filter((item) => selectedIdsSet.has(item.id)),
    [items, selectedIdsSet],
  );
  const selectionActive = selectionMode || selectedItems.length > 0;

  useLayoutEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [sectionKey]);

  const pruneSelection = useSelectionStore((s) => s.pruneSelection);
  useEffect(() => {
    if (isSecondaryView || isLibraryLoading || selectedItemIds.length === 0) return;
    const visibleSet = new Set(items.map((entry) => entry.id));
    const missingIds = selectedItemIds.filter((id) => !visibleSet.has(id));
    if (missingIds.length > 0) {
      pruneSelection(missingIds);
    }
  }, [isLibraryLoading, isSecondaryView, items, pruneSelection, selectedItemIds]);

  const handleSelectAllVisible = useCallback(() => {
    selectAllItems(orderedItemIdsRef.current);
  }, [selectAllItems]);

  useGlobalShortcuts(tauriActive, importFromDialog, handleSelectAllVisible);

  const bookActions = useMemo<BookItemActions>(
    () => ({
      onSelect: setSelectedItemId,
      onPrefetchItem: (_id, canReadLocally) => {
        preloadItemInspectorModal();
        if (canReadLocally) {
          preloadReaderWorkspaceView();
        }
      },
      onOpenReader: openReader,
      onOpenReaderInSplit: (itemId) => openReaderInSplit({ kind: 'book', itemId }),
      onOpenExternally: (item) => {
        void openBookExternallyMutateAsync(item).catch((err) => {
          if (import.meta.env.DEV) {
            console.error('Error abriendo recurso externamente:', err);
          }
        });
      },
      onEditCover: (item) => {
        useNavigationStore.getState().setCoverEditorItemId(item.id);
      },
      onChangeStatus: (item, status) => {
        updateItemMutate({ id: item.id, patch: { status } });
      },
      onChangeRating: (item, rating) => {
        updateItemMutate({ id: item.id, patch: { rating } });
      },
      onCopyCitation: (item, format) => {
        const text = formatCitation(item, format);
        void copyTextToClipboard(text).then((ok) => {
          showCitationToast(
            ok
              ? `Cita ${CITATION_FORMAT_LABELS[format]} copiada al portapapeles`
              : 'No se pudo copiar la cita al portapapeles',
          );
        });
      },
      onToggleFavorite: (item) => {
        toggleItemFavoriteMutate({
          id: item.id,
          isFavorite: item.is_favorite !== 1,
        });
      },
      onRequestDelete: (item) => {
        setItemPendingDelete(item);
      },
      onToggleSelect: (id, shiftKey) => {
        if (shiftKey) {
          selectItemRange(orderedItemIdsRef.current, id);
        } else {
          toggleItemSelection(id);
        }
      },
    }),
    [
      openBookExternallyMutateAsync,
      openReader,
      openReaderInSplit,
      selectItemRange,
      setSelectedItemId,
      showCitationToast,
      toggleItemFavoriteMutate,
      toggleItemSelection,
      updateItemMutate,
    ],
  );

  const heading = useMemo(
    () => getSectionHeading(activeSection, shelves, tags),
    [activeSection, shelves, tags],
  );

  const handleCreateShelf = useCallback((parentId: string | null = null) => {
    setShelfDialogState({
      open: true,
      editingShelf: null,
      parentId,
    });
  }, []);

  const handleEditShelf = useCallback((shelf: ShelfWithCount) => {
    setShelfDialogState({
      open: true,
      editingShelf: shelf,
      parentId: shelf.parent_id,
    });
  }, []);

  const handleCreateTag = useCallback(() => {
    setTagDialogState({ open: true, editingTag: null });
  }, []);

  const handleEditTag = useCallback((tag: TagWithCount) => {
    setTagDialogState({ open: true, editingTag: tag });
  }, []);

  const handleSelectShelf = useCallback(
    (shelfId: string) => navigate({ kind: 'shelf', shelfId }),
    [navigate],
  );

  const handleShelfDialogOpenChange = useCallback((open: boolean) => {
    setShelfDialogState((prev) => ({ ...prev, open }));
  }, []);

  const handleTagDialogOpenChange = useCallback((open: boolean) => {
    setTagDialogState((prev) => ({ ...prev, open }));
  }, []);

  const handleClearPendingDelete = useCallback(() => {
    setItemPendingDelete(null);
  }, []);

  const handleCreateRootShelf = useCallback(() => {
    handleCreateShelf(null);
  }, [handleCreateShelf]);

  const handleOpenSaveArticle = useCallback(() => {
    setSaveArticleDialogOpen(true);
  }, [setSaveArticleDialogOpen]);

  const handleImportFiles = useCallback(() => {
    void importFromDialog();
  }, [importFromDialog]);

  const handleClearFilters = useCallback(() => {
    setActiveTypeFilter('all');
    setActiveStatusFilter('all');
  }, [setActiveStatusFilter, setActiveTypeFilter]);

  const handleGoAll = useCallback(() => {
    navigate('all');
  }, [navigate]);

  const handleSeedSample = useCallback(() => {
    seedSample.mutate();
  }, [seedSample]);

  const handleBulkDeletedIds = useCallback(
    (ids: string[]) => {
      const currentSelected = useNavigationStore.getState().selectedItemId;
      if (currentSelected && ids.includes(currentSelected)) {
        setSelectedItemId(null);
      }
    },
    [setSelectedItemId],
  );

  if (!tauriActive) {
    return (
      <>
        <BackgroundEngines tauriActive={false} />
        <div className="flex h-screen items-center justify-center bg-background p-6">
          <EmptyState
            icon={<Terminal className="size-5" />}
            title="Ejecuta Librory en el runtime de escritorio"
            description="La base de datos SQLite local y el sistema de archivos requieren Tauri v2. Inicia la aplicación con 'bun run tauri dev'."
          />
        </div>
      </>
    );
  }

  const isHighlightsView = activeSection === 'highlights';
  const isReviewView = activeSection === 'review';
  const isSearchView = activeSection === 'search';
  const isNotesView = activeSection === 'notes';
  const isStatsView = activeSection === 'stats';
  const isSettingsView = activeSection === 'settings';
  const hasActiveFilters =
    activeTypeFilter !== 'all' || (activeSection !== 'inbox' && activeStatusFilter !== 'all');
  const showEmptyLibraryActions = navCounts.all === 0 && !hasActiveFilters;

  return (
    <>
      <BackgroundEngines tauriActive={tauriActive} />

      {readerTarget ? (
        <div className="h-screen w-screen overflow-hidden bg-background">
          <Suspense fallback={READER_LOADING_SKELETON}>
            <LazyReaderWorkspaceView onClose={closeReader} />
          </Suspense>
        </div>
      ) : (
        <ConnectedSidebarProvider>
          <Sidebar
            navCounts={navCounts}
            shelves={shelves}
            tags={tags}
            onCreateShelf={handleCreateShelf}
            onEditShelf={handleEditShelf}
            onCreateTag={handleCreateTag}
            onEditTag={handleEditTag}
            onPreloadCommandPalette={preloadCommandPalette}
            onPreloadSection={preloadSectionView}
          />

          <SidebarInset className="flex h-screen min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <LibraryHeader
              segments={heading.segments}
              showViewControls={!isSecondaryView}
              isImporting={isImporting}
              onImportFiles={importFromDialog}
              onSaveWebArticle={handleOpenSaveArticle}
              onPreloadCommandPalette={preloadCommandPalette}
              onPreloadListView={preloadBookListView}
            />

            {!isSecondaryView ? (
              <TypeFilterBar
                activeType={activeTypeFilter}
                counts={typeCounts}
                activeStatus={activeStatusFilter}
                statusCounts={statusCounts}
                showStatusFilter={activeSection !== 'inbox'}
                onSelectType={setActiveTypeFilter}
                onSelectStatus={setActiveStatusFilter}
              />
            ) : null}

            <div
              ref={scrollContainerRef}
              className={
                isNotesView
                  ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                  : 'scrollbar-subtle flex-1 overflow-y-auto'
              }
            >
              <ViewErrorBoundary sectionKey={sectionKey}>
                {isHighlightsView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyHighlightsView
                      onOpenItem={setSelectedItemId}
                      onOpenInReader={openReader}
                      scrollContainerRef={scrollContainerRef}
                    />
                  </Suspense>
                ) : isReviewView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyReviewView onOpenItem={setSelectedItemId} onOpenInReader={openReader} />
                  </Suspense>
                ) : isSearchView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyBookSearchView
                      onOpenItem={setSelectedItemId}
                      onOpenInReader={openReader}
                    />
                  </Suspense>
                ) : isNotesView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyNotesView onOpenItem={setSelectedItemId} onOpenReader={openReader} />
                  </Suspense>
                ) : isStatsView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyStatsView
                      onOpenItem={setSelectedItemId}
                      onOpenReader={openReader}
                      onSelectShelf={handleSelectShelf}
                      onNavigateSection={navigate}
                      onImportFiles={handleImportFiles}
                    />
                  </Suspense>
                ) : isSettingsView ? (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazySettingsView />
                  </Suspense>
                ) : isLibraryLoading ? (
                  LIBRARY_LOADING_SKELETON
                ) : items.length === 0 ? (
                  <div className="px-6 py-16">
                    {showEmptyLibraryActions ? (
                      <EmptyState
                        icon={<Library className="size-5" />}
                        title="Tu biblioteca local está vacía"
                        description="Arrastra archivos PDF o EPUB a esta ventana o usa el selector nativo para guardarlos en tu biblioteca local con metadatos y miniatura."
                        actions={
                          <>
                            <Button
                              type="button"
                              size="sm"
                              disabled={isImporting}
                              onClick={handleImportFiles}
                            >
                              <Upload className="size-4" />
                              Importar PDF / EPUB
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleOpenSaveArticle}
                            >
                              <Globe className="size-4" />
                              Guardar artículo web
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleCreateRootShelf}
                            >
                              <FolderPlus className="size-4" />
                              Nueva estantería
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={seedSample.isPending}
                              onClick={handleSeedSample}
                            >
                              <Sparkles className="size-4" />
                              {seedSample.isPending
                                ? 'Cargando ejemplo...'
                                : 'Cargar colección de ejemplo'}
                            </Button>
                          </>
                        }
                      />
                    ) : (
                      <EmptyState
                        icon={<Library className="size-5" />}
                        title={
                          activeSection === 'favorites'
                            ? 'Aún no tienes recursos en Favoritos'
                            : 'No hay recursos en esta vista'
                        }
                        description={
                          hasActiveFilters
                            ? 'Prueba limpiando los filtros de tipo y estado para ver todos los elementos de esta sección.'
                            : activeSection === 'favorites'
                              ? 'Marca cualquier libro con la estrella para acceder rápido desde aquí.'
                              : 'Aún no hay elementos asignados a esta estantería o etiqueta.'
                        }
                        actions={
                          hasActiveFilters ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleClearFilters}
                            >
                              Limpiar filtros
                            </Button>
                          ) : (
                            <Button type="button" variant="outline" size="sm" onClick={handleGoAll}>
                              Volver a All Books
                            </Button>
                          )
                        }
                      />
                    )}
                  </div>
                ) : viewMode === 'grid' ? (
                  <BookShelfGrid
                    items={items}
                    shelves={shelves}
                    section={activeSection}
                    groupByShelf={groupByShelf}
                    precomputedGroups={shelfGroups}
                    bookActions={bookActions}
                    selectedIdsSet={selectedIdsSet}
                    selectionActive={selectionActive}
                    onSelectShelf={handleSelectShelf}
                    scrollContainerRef={scrollContainerRef}
                  />
                ) : (
                  <Suspense fallback={LIBRARY_LOADING_SKELETON}>
                    <LazyBookListView
                      items={items}
                      shelves={shelves}
                      tags={tags}
                      bookActions={bookActions}
                      selectedIdsSet={selectedIdsSet}
                      selectionActive={selectionActive}
                      scrollContainerRef={scrollContainerRef}
                    />
                  </Suspense>
                )}
              </ViewErrorBoundary>
            </div>
          </SidebarInset>

          {!isSecondaryView && selectedItems.length > 0 ? (
            <Suspense fallback={null}>
              <LazyBulkActionBar
                selectedItems={selectedItems}
                totalVisibleCount={items.length}
                shelves={shelves}
                onSelectAll={handleSelectAllVisible}
                onClear={clearSelection}
                onDeletedIds={handleBulkDeletedIds}
              />
            </Suspense>
          ) : null}
        </ConnectedSidebarProvider>
      )}

      <GlobalModalsHost
        shelves={shelves}
        tags={tags}
        libraryQueriesEnabled={sidebarQueriesEnabled}
        shelfDialogState={shelfDialogState}
        onShelfDialogOpenChange={handleShelfDialogOpenChange}
        tagDialogState={tagDialogState}
        onTagDialogOpenChange={handleTagDialogOpenChange}
        itemPendingDelete={itemPendingDelete}
        onClearPendingDelete={handleClearPendingDelete}
        onCreateShelf={handleCreateRootShelf}
        onCreateTag={handleCreateTag}
      />

      {citationToast ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-lg border border-border bg-popover px-3.5 py-2 text-xs font-medium text-popover-foreground shadow-lg"
        >
          <Check className="size-3.5 text-emerald-500" />
          <span>{citationToast}</span>
        </div>
      ) : null}
    </>
  );
}

export function AppShell() {
  const tauriActive = useIsTauriRuntime();
  const readerTarget = useNavigationStore((s) => s.readerTarget);

  return (
    <TooltipProvider delayDuration={300}>
      <ImportHost enabled={tauriActive && !readerTarget}>
        <AppShellInner />
      </ImportHost>
    </TooltipProvider>
  );
}
