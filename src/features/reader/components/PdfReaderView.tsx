import './pdf-reader.css';
import { actionsPlugin, useActionsUiAdapter } from '@embedpdf/react/actions';
import { interactionPlugin } from '@embedpdf/react/interaction';
import { linkPlugin, LinkLayer } from '@embedpdf/react/link';
import { outlinePlugin, useOutline, useOutlineState } from '@embedpdf/react/outline';
import { RenderLayer, renderPlugin } from '@embedpdf/react/render';
import {
  DocumentGate,
  type DocumentGateProps,
  type PageContextValue,
  Viewer,
  usePageList,
} from '@embedpdf/react/runtime';
import { SearchLayer, searchPlugin, useSearch, useSearchState } from '@embedpdf/react/search';
import {
  SelectionClipboard,
  SelectionLayer,
  selectionPlugin,
  useSelection,
  useSelectionEvent,
  useSelectionState,
} from '@embedpdf/react/selection';
import { Scrollbar, Stage, stagePlugin, useStage, useStageState } from '@embedpdf/react/stage';
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  List,
  Maximize2,
  Minus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useCreateBookmark,
  useDeleteBookmark,
  useItemBookmarks,
} from '@/features/bookmarks/hooks/useBookmarks';
import { useCreateHighlight, useItemHighlights } from '@/features/highlights/hooks/useHighlights';
import { useOpenBookExternally } from '@/features/library/hooks/useLibraryMutations';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import { useItemNotesCount } from '@/features/notes/hooks/useNotes';
import {
  createHighlightDraftId,
  type ReaderHighlightDraft,
} from '@/features/reader/components/ReaderHighlightsPanel';
import {
  type ReaderLeftDrawerTab,
  ReaderNavigationDrawer,
} from '@/features/reader/components/ReaderNavigationDrawer';
import type { ReaderNoteQuoteInsert } from '@/features/reader/components/ReaderNotesSection';
import {
  ReaderShell,
  type ReaderSelectionPromptState,
} from '@/features/reader/components/ReaderShell';
import type { ReaderSidePanelTab } from '@/features/reader/components/ReaderSidePanel';
import { useReaderProgress } from '@/features/reader/hooks/useReaderProgress';
import {
  type PdfHighlightAnchor,
  parsePdfHighlightAnchor,
  serializePdfHighlightAnchor,
} from '@/features/reader/lib/highlightAnchors';
import { getSharedPdfEngine } from '@/features/reader/lib/pdfEnginePool';
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { isPdfReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import { isSafeHttpUrl, isSafeStoredBookPath } from '@/lib/validation';
import { buildBookProtocolUrl } from '@/services/fileService';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type { Bookmark, Highlight, HighlightColor, LibraryItem } from '@/types/domain';

interface PdfReaderViewProps {
  itemId: string;
  initialPage?: number;
  initialSearchQuery?: string;
  jumpNonce?: number;
  paneRole?: 'primary' | 'secondary';
  isFocused?: boolean;
  embedded?: boolean;
  compact?: boolean;
  syncReadingProgress?: boolean;
  onSendSelectionToSplitNote?: (
    prompt: ReaderSelectionPromptState,
    unitLabel: 'pág.' | 'cap.',
    itemTitle: string,
  ) => boolean;
  onClose: () => void;
}

interface ParsedPageHighlight {
  entry: Highlight;
  anchor: PdfHighlightAnchor;
}

const EMPTY_HIGHLIGHTS: Highlight[] = [];
const EMPTY_BOOKMARKS: Bookmark[] = [];

function clampPage(page: number, numPages: number): number {
  if (numPages <= 0) return 1;
  return Math.min(numPages, Math.max(1, Math.floor(page)));
}

const PdfSavedHighlightsLayer = memo(function PdfSavedHighlightsLayer({
  pageNumber,
  highlightsByPage,
  activeHighlightId,
  onSelectHighlight,
}: {
  pageNumber: number;
  highlightsByPage: ReadonlyMap<number, ParsedPageHighlight[]>;
  activeHighlightId: string | null;
  onSelectHighlight: (entry: Highlight) => void;
}) {
  const entries = highlightsByPage.get(pageNumber);
  if (!entries || entries.length === 0) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0">
      {entries.map(({ entry, anchor }) =>
        anchor.rects.map((rect, idx) => (
          <button
            key={`${entry.id}-${idx}`}
            type="button"
            aria-label={`Subrayado guardado: ${entry.quote_text.slice(0, 60)}`}
            title={entry.quote_text}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onSelectHighlight(entry);
            }}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.w * 100}%`,
              height: `${rect.h * 100}%`,
            }}
            className={cn(
              'librory-pdf-highlight',
              `librory-pdf-highlight-${entry.color}`,
              activeHighlightId === entry.id && 'librory-pdf-highlight-active',
            )}
          />
        )),
      )}
    </div>
  );
});

function createSafeLinkPlugin() {
  const base = linkPlugin();
  return {
    ...base,
    create(ctx: Parameters<typeof base.create>[0]) {
      const built = base.create(ctx);
      built.api.registerUriOpener((uri) => {
        if (isSafeHttpUrl(uri)) {
          useNavigationStore.getState().requestOpenExternalUrl(uri);
        }
        // Always swallow the event so @embedpdf/web's openExternalUri / window.open never executes.
        return true;
      });
      return {
        ...built,
        api: {
          ...built.api,
          // Prevent LinkLayer's internal useUriOpener() from registering window.open on page mounts.
          registerUriOpener: () => () => {},
        },
      };
    },
  };
}

function PdfDocumentSession({
  paneRole,
  item,
  bookUrl,
  initialPage,
  initialSearchQuery,
  jumpNonce,
  isFocused,
  embedded,
  compact,
  syncReadingProgress,
  onSendSelectionToSplitNote,
  highlights,
  bookmarks,
  notesCount,
  onClose,
}: {
  paneRole: 'primary' | 'secondary';
  item: LibraryItem;
  bookUrl: string;
  initialPage?: number;
  initialSearchQuery?: string;
  jumpNonce?: number;
  isFocused: boolean;
  embedded: boolean;
  compact: boolean;
  syncReadingProgress: boolean;
  onSendSelectionToSplitNote?: (
    prompt: ReaderSelectionPromptState,
    unitLabel: 'pág.' | 'cap.',
    itemTitle: string,
  ) => boolean;
  highlights: Highlight[];
  bookmarks: Bookmark[];
  notesCount: number;
  onClose: () => void;
}) {
  const theme = usePreferencesStore((s) => s.theme);

  const plugins = useMemo(
    () => [
      actionsPlugin({
        javascript: { enabled: false },
        openSequence: 'off',
        triggers: { document: false, page: false, annotation: false },
      }),
      interactionPlugin(),
      stagePlugin({
        flow: 'continuous',
        zoom: { mode: 'automatic' },
        interaction: true,
        panFallback: true,
      }),
      renderPlugin(),
      selectionPlugin(),
      searchPlugin(),
      outlinePlugin(),
      createSafeLinkPlugin(),
    ],
    [],
  );

  const initialDocuments = useMemo(
    () => [
      {
        source: {
          kind: 'url' as const,
          url: bookUrl,
          id: `${paneRole}:${item.id}`,
        },
        name: item.title,
        active: true,
      },
    ],
    [bookUrl, item.id, item.title, paneRole],
  );

  const sharedEngine = useMemo(() => getSharedPdfEngine(), []);

  const accent = theme === 'dark' ? '#818cf8' : '#4f46e5';

  return (
    <Viewer
      engine={sharedEngine}
      plugins={plugins}
      initialDocuments={initialDocuments}
      accent={accent}
      page={{ background: '#ffffff' }}
      fallback={
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-background p-8">
          <Skeleton className="h-[74%] w-[520px] max-w-full rounded-md" />
          <p className="font-mono text-xs text-muted-foreground">Inicializando motor PDF...</p>
        </div>
      }
      renderError={(err) => (
        <div className="flex h-full w-full flex-col bg-background">
          {!embedded ? (
            <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
              <Button type="button" variant="ghost" size="xs" onClick={onClose}>
                <ArrowLeft className="size-3.5" />
                Biblioteca
              </Button>
            </header>
          ) : null}
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<BookOpen className="size-5" />}
              title="No se pudo inicializar el visor PDF"
              description={
                err instanceof Error ? err.message : 'Error inesperado al cargar PDFium.'
              }
              actions={
                !embedded ? (
                  <Button type="button" size="sm" onClick={onClose}>
                    Volver a la biblioteca
                  </Button>
                ) : undefined
              }
            />
          </div>
        </div>
      )}
    >
      <PdfViewerController
        item={item}
        initialPage={initialPage}
        initialSearchQuery={initialSearchQuery}
        jumpNonce={jumpNonce}
        isFocused={isFocused}
        embedded={embedded}
        compact={compact}
        syncReadingProgress={syncReadingProgress}
        onSendSelectionToSplitNote={onSendSelectionToSplitNote}
        highlights={highlights}
        bookmarks={bookmarks}
        notesCount={notesCount}
        onClose={onClose}
      />
    </Viewer>
  );
}

const PdfZoomControls = memo(function PdfZoomControls({
  documentReady,
}: {
  documentReady: boolean;
}) {
  const stage = useStage();
  const zoomLevel = useStageState((s) => s.zoomLevel);
  const zoomPercent = Math.round(zoomLevel * 100);

  return (
    <div className="hidden items-center rounded-md border border-border bg-background/70 px-1 py-0.5 lg:flex">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Alejar zoom"
        disabled={!documentReady || !stage.canZoomOut()}
        onClick={() => stage.zoomOut()}
      >
        <Minus className="size-3" />
      </Button>
      <span className="min-w-[42px] text-center font-mono text-[10.5px] tabular-nums text-muted-foreground">
        {documentReady ? `${zoomPercent}%` : '—'}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Acercar zoom"
        disabled={!documentReady || !stage.canZoomIn()}
        onClick={() => stage.zoomIn()}
      >
        <Plus className="size-3" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Ajustar al ancho"
        title="Ajustar al ancho"
        disabled={!documentReady}
        onClick={() => stage.fitWidth()}
      >
        <Maximize2 className="size-3" />
      </Button>
    </div>
  );
});

const PdfSearchBar = memo(function PdfSearchBar({
  searchInput,
  searchInputRef,
  onSearchInputChange,
  onSubmitSearch,
  onCloseSearch,
}: {
  searchInput: string;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSearchInputChange: (value: string) => void;
  onSubmitSearch: (queryText: string) => void;
  onCloseSearch: () => void;
}) {
  const search = useSearch();
  const hitCount = useSearchState((s) => s.hitCount);
  const activeHitIndex = useSearchState((s) => s.activeHitIndex);
  const status = useSearchState((s) => s.status);
  const query = useSearchState((s) => s.query);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmitSearch(searchInput);
      }}
      className="absolute top-3 right-4 z-30 flex items-center gap-1.5 rounded-lg border border-border bg-popover/95 px-2.5 py-1.5 shadow-xl backdrop-blur-md"
    >
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={searchInputRef}
        value={searchInput}
        onChange={(event) => onSearchInputChange(event.target.value)}
        placeholder="Buscar en el PDF..."
        className="h-7 w-44 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
      />
      {hitCount > 0 ? (
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {activeHitIndex + 1}/{hitCount}
        </span>
      ) : status === 'complete' && query ? (
        <span className="font-mono text-[11px] text-muted-foreground">0</span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Coincidencia anterior"
        disabled={hitCount === 0}
        onClick={() => search.previousHit()}
      >
        <ChevronUp className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Siguiente coincidencia"
        disabled={hitCount === 0}
        onClick={() => search.nextHit()}
      >
        <ChevronDown className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Cerrar búsqueda"
        onClick={onCloseSearch}
      >
        <X className="size-3.5" />
      </Button>
    </form>
  );
});

const PdfTocContent = memo(function PdfTocContent() {
  const outline = useOutline();
  const rows = useOutlineState((s) => s.rows);
  const current = useOutlineState((s) => s.current);

  if (rows.length === 0) {
    return (
      <p className="px-4 py-6 text-xs text-muted-foreground">
        Este documento no incluye marcadores de índice.
      </p>
    );
  }

  return (
    <ul className="space-y-0.5 p-2">
      {rows.map((row) => {
        const isCurrent = current?.objectNumber === row.item.ref.objectNumber;
        return (
          <li key={row.item.ref.objectNumber}>
            <button
              type="button"
              onClick={() => {
                if (row.item.action?.incomplete) {
                  return;
                }
                const actionRoot = row.item.action?.root;
                if (actionRoot?.type === 'uri') {
                  if (isSafeHttpUrl(actionRoot.uri)) {
                    useNavigationStore.getState().requestOpenExternalUrl(actionRoot.uri);
                  }
                  return;
                }
                if (row.item.target?.kind === 'uri') {
                  if (isSafeHttpUrl(row.item.target.uri)) {
                    useNavigationStore.getState().requestOpenExternalUrl(row.item.target.uri);
                  }
                  return;
                }
                const activation = outline.activate(row.item.ref);
                if (activation.status === 'uri' && isSafeHttpUrl(activation.uri)) {
                  useNavigationStore.getState().requestOpenExternalUrl(activation.uri);
                }
              }}
              style={{
                paddingLeft: `${10 + Math.min(4, row.depth) * 12}px`,
              }}
              className={cn(
                'w-full truncate rounded-md py-1.5 pr-2.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isCurrent
                  ? 'bg-sidebar-accent font-medium text-accent-brand'
                  : 'text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
              )}
            >
              {row.item.title || 'Sección'}
            </button>
          </li>
        );
      })}
    </ul>
  );
});

const PdfOutlineBridge = memo(function PdfOutlineBridge({
  defaultTitleRef,
  onRowCountChange,
}: {
  defaultTitleRef: React.MutableRefObject<string | null>;
  onRowCountChange: (count: number) => void;
}) {
  const rows = useOutlineState((s) => s.rows);
  const current = useOutlineState((s) => s.current);

  useEffect(() => {
    onRowCountChange(rows.length);
  }, [rows.length, onRowCountChange]);

  useEffect(() => {
    const matched = current
      ? rows.find((row) => row.item.ref.objectNumber === current.objectNumber)
      : undefined;
    defaultTitleRef.current = matched?.item.title?.trim() || null;
  }, [current, defaultTitleRef, rows]);

  return null;
});

const PdfSelectionBridge = memo(function PdfSelectionBridge({
  documentReady,
  currentPageRef,
  pageListRef,
  selectionSeqRef,
  onSelectionPromptChange,
}: {
  documentReady: boolean;
  currentPageRef: React.MutableRefObject<number>;
  pageListRef: React.MutableRefObject<ReturnType<typeof usePageList>>;
  selectionSeqRef: React.MutableRefObject<number>;
  onSelectionPromptChange: (prompt: ReaderSelectionPromptState | null) => void;
}) {
  const pageList = usePageList();
  const selection = useSelection();
  const hasSelection = useSelectionState((s) => s.hasSelection);
  const isSelecting = useSelectionState((s) => s.isSelecting);
  const selectedPages = useSelectionState((s) => s.pages);

  useEffect(() => {
    pageListRef.current = pageList;
  }, [pageList, pageListRef]);

  const captureCurrentSelection = useCallback(() => {
    if (!documentReady) return;
    const seq = ++selectionSeqRef.current;

    if (isSelecting || !hasSelection) {
      onSelectionPromptChange(null);
      return;
    }

    const firstRef = selectedPages[0];
    const pageInfo =
      firstRef !== undefined
        ? pageList.find((p) => p.ref.objectNumber === firstRef.objectNumber)
        : undefined;
    const pageNumber = pageInfo ? pageInfo.index + 1 : currentPageRef.current;

    const rects = firstRef !== undefined ? selection.listRects(firstRef) : [];
    const locationCfi =
      pageInfo && rects.length > 0
        ? serializePdfHighlightAnchor(pageNumber, rects, pageInfo.size)
        : null;

    void selection
      .readText()
      .then((raw) => {
        if (selectionSeqRef.current !== seq) return;
        const normalized = raw.replace(/\s+/g, ' ').trim();
        onSelectionPromptChange(
          normalized.length >= 2 ? { quote: normalized, pageNumber, locationCfi } : null,
        );
      })
      .catch(() => {
        if (selectionSeqRef.current === seq) {
          onSelectionPromptChange(null);
        }
      });
  }, [
    currentPageRef,
    documentReady,
    hasSelection,
    isSelecting,
    onSelectionPromptChange,
    pageList,
    selectedPages,
    selection,
    selectionSeqRef,
  ]);

  useSelectionEvent(
    (cap) => cap.onCommitted,
    () => {
      captureCurrentSelection();
    },
  );

  useEffect(() => {
    if (!hasSelection) {
      selectionSeqRef.current += 1;
      onSelectionPromptChange(null);
    } else if (!isSelecting) {
      captureCurrentSelection();
    }
  }, [
    captureCurrentSelection,
    hasSelection,
    isSelecting,
    onSelectionPromptChange,
    selectionSeqRef,
  ]);

  return null;
});

function PdfViewerController({
  item,
  initialPage,
  initialSearchQuery,
  jumpNonce,
  isFocused,
  embedded,
  compact,
  syncReadingProgress,
  onSendSelectionToSplitNote,
  highlights,
  bookmarks,
  notesCount,
  onClose,
}: {
  item: LibraryItem;
  initialPage?: number;
  initialSearchQuery?: string;
  jumpNonce?: number;
  isFocused: boolean;
  embedded: boolean;
  compact: boolean;
  syncReadingProgress: boolean;
  onSendSelectionToSplitNote?: (
    prompt: ReaderSelectionPromptState,
    unitLabel: 'pág.' | 'cap.',
    itemTitle: string,
  ) => boolean;
  highlights: Highlight[];
  bookmarks: Bookmark[];
  notesCount: number;
  onClose: () => void;
}) {
  const createHighlight = useCreateHighlight();
  const createBookmark = useCreateBookmark();
  const deleteBookmark = useDeleteBookmark();
  const openBookExternally = useOpenBookExternally();

  const stage = useStage();
  const stagePageCount = useStageState((s) => s.pageCount);
  const currentPageIndex = useStageState((s) => s.currentPageIndex);
  const selection = useSelection();
  const search = useSearch();

  useActionsUiAdapter({
    openUri(uri) {
      if (isSafeHttpUrl(uri)) {
        useNavigationStore.getState().requestOpenExternalUrl(uri);
      }
    },
    print() {
      // Suppress PDF-triggered automatic print dialogs.
    },
    alert() {
      // Suppress AcroJS alert popups.
    },
  });

  const numPages = stagePageCount > 0 ? stagePageCount : item.page_count;
  const currentPage =
    numPages > 0
      ? clampPage(currentPageIndex + 1, numPages)
      : item.current_page > 0
        ? item.current_page
        : 1;
  const documentReady = stagePageCount > 0;

  const [tocCount, setTocCount] = useState(0);
  const [sidePanelTab, setSidePanelTab] = useState<ReaderSidePanelTab | null>(null);
  const [leftDrawerTab, setLeftDrawerTab] = useState<ReaderLeftDrawerTab | null>(null);
  const [searchOpen, setSearchOpen] = useState(() => Boolean(initialSearchQuery?.trim()));
  const [searchInput, setSearchInput] = useState(() => initialSearchQuery?.trim() ?? '');
  const [composerDraft, setComposerDraft] = useState<ReaderHighlightDraft | null>(null);
  const [pendingNoteQuote, setPendingNoteQuote] = useState<ReaderNoteQuoteInsert | null>(null);
  const [selectionPrompt, setSelectionPrompt] = useState<ReaderSelectionPromptState | null>(null);
  const [quickToast, setQuickToast] = useState<{
    message: string;
    action: 'highlights' | 'bookmarks';
  } | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const activeHighlightTimerRef = useRef<number | null>(null);
  const selectionSeqRef = useRef(0);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const pageListRef = useRef<ReturnType<typeof usePageList>>([]);
  const defaultOutlineTitleRef = useRef<string | null>(null);
  const [initialRestoreDone, setInitialRestoreDone] = useState(false);
  const pendingRestoreTargetRef = useRef<number | null>(null);
  const lastInitialPageKeyRef = useRef<string>(`${initialPage ?? ''}:${jumpNonce ?? 0}`);
  const lastAutoSearchRef = useRef<string>('');
  const composerDraftRef = useRef<ReaderHighlightDraft | null>(null);
  composerDraftRef.current = composerDraft;

  const { isSavingProgress, flushPendingProgress, toggleFinished } = useReaderProgress({
    item,
    enabled: syncReadingProgress,
    ready: documentReady && initialRestoreDone,
    currentPage,
    pageCount: numPages,
  });

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (activeHighlightTimerRef.current !== null) {
        window.clearTimeout(activeHighlightTimerRef.current);
      }
    };
  }, []);

  // Restore initial page once document layout is ready and wait for placement before saving progress.
  useEffect(() => {
    if (!documentReady) {
      pendingRestoreTargetRef.current = null;
      setInitialRestoreDone(false);
      return;
    }
    if (initialRestoreDone) return;

    const startPage = clampPage(
      initialPage ?? (item.current_page > 0 ? item.current_page : 1),
      numPages,
    );
    lastInitialPageKeyRef.current = `${initialPage ?? ''}:${jumpNonce ?? 0}`;

    if (startPage <= 1 || currentPage === startPage) {
      pendingRestoreTargetRef.current = null;
      setInitialRestoreDone(true);
      return;
    }

    if (pendingRestoreTargetRef.current !== startPage) {
      pendingRestoreTargetRef.current = startPage;
      stage.goToPage(startPage - 1, { behavior: 'instant' });
    }

    const fallbackTimer = window.setTimeout(() => {
      setInitialRestoreDone(true);
    }, 800);
    return () => window.clearTimeout(fallbackTimer);
  }, [
    currentPage,
    documentReady,
    initialPage,
    initialRestoreDone,
    item.current_page,
    jumpNonce,
    numPages,
    stage,
  ]);

  // Follow subsequent `initialPage` / `jumpNonce` changes when jumping from search, bookmarks, or flashcards.
  useEffect(() => {
    const key = `${initialPage ?? ''}:${jumpNonce ?? 0}`;
    if (
      !documentReady ||
      !initialRestoreDone ||
      initialPage === undefined ||
      key === lastInitialPageKeyRef.current
    ) {
      return;
    }
    lastInitialPageKeyRef.current = key;
    stage.goToPage(clampPage(initialPage, numPages) - 1, {
      behavior: 'smooth',
    });
  }, [documentReady, initialPage, initialRestoreDone, jumpNonce, numPages, stage]);

  // Run initial in-document search when opened from full-text search results.
  useEffect(() => {
    const trimmed = initialSearchQuery?.trim() ?? '';
    if (!trimmed) {
      lastAutoSearchRef.current = '';
      return;
    }
    const autoKey = `${trimmed}:${jumpNonce ?? 0}`;
    if (!documentReady || lastAutoSearchRef.current === autoKey) {
      return;
    }
    lastAutoSearchRef.current = autoKey;
    setSearchOpen(true);
    setSearchInput(trimmed);
    void search.search({ text: trimmed }).catch(() => {});
  }, [documentReady, initialSearchQuery, jumpNonce, search]);

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, ParsedPageHighlight[]>();
    for (const entry of highlights) {
      const parsed = parsePdfHighlightAnchor(entry.location_cfi);
      if (!parsed) continue;
      const pageNum = parsed.page;
      const bucket = map.get(pageNum);
      if (bucket) {
        bucket.push({ entry, anchor: parsed });
      } else {
        map.set(pageNum, [{ entry, anchor: parsed }]);
      }
    }
    return map;
  }, [highlights]);

  const showToastMessage = useCallback(
    (message: string, action: 'highlights' | 'bookmarks' = 'highlights') => {
      setQuickToast({ message, action });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setQuickToast(null);
        toastTimerRef.current = null;
      }, 2400);
    },
    [],
  );

  const currentPageBookmarks = useMemo(
    () => bookmarks.filter((entry) => entry.page_number === currentPage),
    [bookmarks, currentPage],
  );
  const isCurrentPageBookmarked = currentPageBookmarks.length > 0;
  const defaultBookmarkTitle = defaultOutlineTitleRef.current || `Página ${currentPage}`;

  const handleToggleBookmark = useCallback(async () => {
    if (!documentReady) return;
    if (currentPageBookmarks.length === 0) {
      try {
        await createBookmark.mutateAsync({
          item_id: item.id,
          page_number: currentPage,
          title: defaultOutlineTitleRef.current || `Página ${currentPage}`,
        });
        showToastMessage(`Marcador guardado (pág. ${currentPage})`, 'bookmarks');
      } catch (err) {
        showToastMessage(
          err instanceof Error ? err.message : 'No se pudo guardar el marcador.',
          'bookmarks',
        );
      }
      return;
    }

    if (currentPageBookmarks.length === 1) {
      const target = currentPageBookmarks[0]!;
      try {
        await deleteBookmark.mutateAsync({ id: target.id, itemId: item.id });
        showToastMessage('Marcador eliminado', 'bookmarks');
      } catch (err) {
        showToastMessage(
          err instanceof Error ? err.message : 'No se pudo eliminar el marcador.',
          'bookmarks',
        );
      }
      return;
    }

    setLeftDrawerTab('bookmarks');
  }, [
    createBookmark,
    currentPage,
    currentPageBookmarks,
    deleteBookmark,
    documentReady,
    item.id,
    showToastMessage,
  ]);

  const flashHighlight = useCallback((highlightId: string) => {
    setActiveHighlightId(highlightId);
    if (activeHighlightTimerRef.current !== null) {
      window.clearTimeout(activeHighlightTimerRef.current);
    }
    activeHighlightTimerRef.current = window.setTimeout(() => {
      setActiveHighlightId(null);
      activeHighlightTimerRef.current = null;
    }, 2200);
  }, []);

  const handleClose = useCallback(() => {
    flushPendingProgress();
    onClose();
  }, [flushPendingProgress, onClose]);

  const goToPage = useCallback(
    (targetPage: number) => {
      const clamped = clampPage(targetPage, numPages);
      if (documentReady) {
        stage.goToPage(clamped - 1, { behavior: 'smooth' });
      }
    },
    [documentReady, numPages, stage],
  );

  const handleJumpToHighlight = useCallback(
    (entry: Highlight) => {
      const parsed = parsePdfHighlightAnchor(entry.location_cfi);
      const targetPage = parsed?.page ?? entry.page_number ?? currentPage;
      const pageIndex = clampPage(targetPage, numPages) - 1;
      const firstNorm = parsed?.rects[0];
      const pageInfo = pageListRef.current[pageIndex];

      if (documentReady) {
        if (firstNorm && pageInfo && pageInfo.size.width > 0 && pageInfo.size.height > 0) {
          stage.reveal(pageIndex, {
            rect: {
              x: firstNorm.x * pageInfo.size.width,
              y: firstNorm.y * pageInfo.size.height,
              width: firstNorm.w * pageInfo.size.width,
              height: firstNorm.h * pageInfo.size.height,
            },
            zoom: 'keep',
            align: { y: 0.35 },
            behavior: 'smooth',
          });
        } else {
          stage.goToPage(pageIndex, { behavior: 'smooth' });
        }
      }
      flashHighlight(entry.id);
    },
    [currentPage, documentReady, flashHighlight, numPages, stage],
  );

  const handleQuickHighlight = useCallback(
    async (prompt: ReaderSelectionPromptState, color: HighlightColor) => {
      selectionSeqRef.current += 1;
      setSelectionPrompt(null);
      try {
        await createHighlight.mutateAsync({
          item_id: item.id,
          quote_text: prompt.quote,
          color,
          page_number: prompt.pageNumber,
          location_cfi: prompt.locationCfi ?? null,
        });
        selection.clear();
        showToastMessage('Subrayado guardado en Highlights');
      } catch (err) {
        selection.clear();
        showToastMessage(err instanceof Error ? err.message : 'No se pudo guardar el subrayado.');
      }
    },
    [createHighlight, item.id, selection, showToastMessage],
  );

  const handleHighlightWithNote = useCallback(
    (prompt: ReaderSelectionPromptState, color: HighlightColor) => {
      selectionSeqRef.current += 1;
      setSelectionPrompt(null);
      const nextDraft: ReaderHighlightDraft = {
        id: createHighlightDraftId(),
        quote_text: prompt.quote,
        color,
        page_number: prompt.pageNumber,
        location_cfi: prompt.locationCfi ?? null,
        fromSelection: true,
      };
      composerDraftRef.current = nextDraft;
      setComposerDraft(nextDraft);
      setSidePanelTab('highlights');
    },
    [],
  );

  const handleSendSelectionToNote = useCallback(
    (prompt: ReaderSelectionPromptState) => {
      selectionSeqRef.current += 1;
      selection.clear();
      setSelectionPrompt(null);
      if (onSendSelectionToSplitNote?.(prompt, 'pág.', item.title)) {
        showToastMessage('Cita enviada a la nota', 'highlights');
        return;
      }
      setPendingNoteQuote({
        id: Date.now(),
        quote: prompt.quote,
        pageNumber: prompt.pageNumber,
      });
      setSidePanelTab('notes');
    },
    [item.title, onSendSelectionToSplitNote, selection, showToastMessage],
  );

  const handleDraftChange = useCallback(
    (nextDraft: ReaderHighlightDraft | null) => {
      if (composerDraftRef.current?.fromSelection && nextDraft === null) {
        selectionSeqRef.current += 1;
        selection.clear();
      }
      composerDraftRef.current = nextDraft;
      setComposerDraft(nextDraft);
    },
    [selection],
  );

  const handleHighlightCreated = useCallback(
    async (_color: HighlightColor, fromSelection: boolean) => {
      if (fromSelection) {
        selection.clear();
      }
    },
    [selection],
  );

  const handleDismissSelection = useCallback(() => {
    selectionSeqRef.current += 1;
    selection.clear();
    setSelectionPrompt(null);
  }, [selection]);

  // Keyboard shortcuts (`Ctrl/Cmd+F`, `Escape`, `H`, `N`, `T`, `B`, `Shift+B`) scoped to focused pane.
  useEffect(() => {
    if (!isFocused) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (useNavigationStore.getState().commandPaletteOpen) return;
      if (hasOpenModalDialog()) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }

      if (isEditableTarget(event.target)) {
        if (event.key === 'Escape' && searchOpen && event.target === searchInputRef.current) {
          setSearchOpen(false);
          search.clear();
        }
        return;
      }

      if (event.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          search.clear();
          return;
        }
        if (selectionPrompt) {
          handleDismissSelection();
          return;
        }
        if (embedded) {
          if (sidePanelTab) {
            setSidePanelTab(null);
            return;
          }
          if (leftDrawerTab) {
            setLeftDrawerTab(null);
          }
          return;
        }
        event.preventDefault();
        handleClose();
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const lower = event.key.toLowerCase();
      if (lower === 'h') {
        event.preventDefault();
        setSidePanelTab((prev) => (prev === 'highlights' ? null : 'highlights'));
      } else if (lower === 'n') {
        event.preventDefault();
        setSidePanelTab((prev) => (prev === 'notes' ? null : 'notes'));
      } else if (lower === 't') {
        event.preventDefault();
        setLeftDrawerTab((prev) => (prev === 'toc' ? null : 'toc'));
      } else if (lower === 'b' && event.shiftKey) {
        event.preventDefault();
        setLeftDrawerTab((prev) => (prev === 'bookmarks' ? null : 'bookmarks'));
      } else if (lower === 'b') {
        event.preventDefault();
        void handleToggleBookmark();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    embedded,
    handleClose,
    handleDismissSelection,
    handleToggleBookmark,
    isFocused,
    leftDrawerTab,
    search,
    searchOpen,
    selectionPrompt,
    sidePanelTab,
  ]);

  const handleRunSearch = useCallback(
    (queryText: string) => {
      const trimmed = queryText.trim();
      if (!trimmed) {
        search.clear();
        return;
      }
      void search.search({ text: trimmed }).catch(() => {});
    },
    [search],
  );

  const renderPageLayers = useCallback(
    (page: PageContextValue) => (
      <>
        <RenderLayer />
        <PdfSavedHighlightsLayer
          pageNumber={page.pageIndex + 1}
          highlightsByPage={highlightsByPage}
          activeHighlightId={activeHighlightId}
          onSelectHighlight={(entry) => {
            setSidePanelTab('highlights');
            flashHighlight(entry.id);
          }}
        />
        <SearchLayer onHitClick={(hit) => search.goToHit(hit)} />
        <LinkLayer
          renderLink={({ link: pdfLink, native }) => {
            const targetUri =
              pdfLink.target.kind === 'uri'
                ? pdfLink.target.uri
                : pdfLink.activate?.root?.type === 'uri'
                  ? pdfLink.activate.root.uri
                  : null;
            if (!targetUri) return undefined;
            if (!isSafeHttpUrl(targetUri)) {
              return <span aria-hidden="true" />;
            }
            const handleOpenExternal = () => {
              useNavigationStore.getState().requestOpenExternalUrl(targetUri);
            };
            return (
              <span
                onClickCapture={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  handleOpenExternal();
                }}
                onAuxClickCapture={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.button === 1) {
                    handleOpenExternal();
                  }
                }}
                onKeyDownCapture={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    handleOpenExternal();
                  }
                }}
                onDragStartCapture={(event) => {
                  event.preventDefault();
                }}
              >
                {native}
              </span>
            );
          }}
        />
        <SelectionLayer />
      </>
    ),
    [activeHighlightId, flashHighlight, highlightsByPage, search],
  );

  const headerControls = (
    <div className="flex items-center gap-1">
      <div className="hidden items-center rounded-md border border-border bg-background/70 px-1 py-0.5 sm:flex">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Página anterior"
          disabled={!documentReady || currentPage <= 1}
          onClick={() => stage.previousPage({ behavior: 'smooth' })}
        >
          <ChevronLeft className="size-3" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Siguiente página"
          disabled={!documentReady || currentPage >= numPages}
          onClick={() => stage.nextPage({ behavior: 'smooth' })}
        >
          <ChevronRight className="size-3" />
        </Button>
      </div>

      <PdfZoomControls documentReady={documentReady} />

      <Button
        type="button"
        variant={leftDrawerTab !== null ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={leftDrawerTab !== null}
        title="Índice y marcadores (T / Shift+B)"
        onClick={() => setLeftDrawerTab((prev) => (prev !== null ? null : 'toc'))}
        className="gap-1"
      >
        <List className="size-3.5" />
        {!compact ? <span className="hidden xl:inline">Índice</span> : null}
      </Button>

      <Button
        type="button"
        variant={searchOpen ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={searchOpen}
        title="Buscar en el PDF (Ctrl+F)"
        onClick={() => {
          setSearchOpen((prev) => {
            const next = !prev;
            if (next) {
              window.setTimeout(() => searchInputRef.current?.focus(), 0);
            } else {
              search.clear();
            }
            return next;
          });
        }}
        className="gap-1"
      >
        <Search className="size-3.5" />
      </Button>
    </div>
  );

  const leftDrawer = leftDrawerTab ? (
    <ReaderNavigationDrawer
      activeTab={leftDrawerTab}
      onTabChange={setLeftDrawerTab}
      tocCount={tocCount}
      tocContent={leftDrawerTab === 'toc' ? <PdfTocContent /> : null}
      itemId={item.id}
      currentPage={currentPage}
      unitLabel="pág."
      bookmarks={bookmarks}
      defaultBookmarkTitle={defaultBookmarkTitle}
      onJumpToBookmark={(entry) => goToPage(entry.page_number)}
      onClose={() => setLeftDrawerTab(null)}
      compact={compact}
    />
  ) : null;

  const handleCloseSearch = useCallback(() => {
    lastAutoSearchRef.current = '';
    setSearchOpen(false);
    search.clear();
  }, [search]);

  const { mutateAsync: openBookExternallyAsync } = openBookExternally;
  const renderDocumentError = useCallback(
    (failed: Parameters<NonNullable<DocumentGateProps['error']>>[0]) => (
      <PdfDocumentErrorState
        message={failed.error.message}
        embedded={embedded}
        onClose={handleClose}
        onOpenExternal={() => void openBookExternallyAsync(item)}
      />
    ),
    [embedded, handleClose, item, openBookExternallyAsync],
  );

  return (
    <ReaderShell
      item={item}
      unitLabel="pág."
      currentPage={currentPage}
      totalPages={numPages}
      headerControls={headerControls}
      leftDrawer={leftDrawer}
      sidePanelTab={sidePanelTab}
      onSidePanelTabChange={setSidePanelTab}
      highlights={highlights}
      notesCount={notesCount}
      draft={composerDraft}
      onDraftChange={handleDraftChange}
      onHighlightCreated={handleHighlightCreated}
      onJumpToPage={goToPage}
      onJumpToHighlight={handleJumpToHighlight}
      pendingNoteQuote={pendingNoteQuote}
      onConsumeQuoteInsert={() => setPendingNoteQuote(null)}
      selectionPrompt={selectionPrompt}
      onQuickHighlight={handleQuickHighlight}
      onHighlightWithNote={handleHighlightWithNote}
      onSendSelectionToNote={handleSendSelectionToNote}
      onDismissSelection={handleDismissSelection}
      quickToast={quickToast?.message ?? null}
      toastActionLabel={quickToast?.action === 'bookmarks' ? 'Ver marcadores' : 'Ver panel'}
      onDismissQuickToastToPanel={() => {
        if (quickToast?.action === 'bookmarks') {
          setLeftDrawerTab('bookmarks');
        } else {
          setSidePanelTab('highlights');
        }
        setQuickToast(null);
      }}
      isSavingProgress={isSavingProgress}
      onToggleFinished={toggleFinished}
      onOpenExternal={() => void openBookExternally.mutateAsync(item)}
      externalActionLabel="Abrir PDF en aplicación externa"
      onClose={handleClose}
      embedded={embedded}
      compact={compact}
      isCurrentPageBookmarked={isCurrentPageBookmarked}
      bookmarksCount={bookmarks.length}
      onToggleBookmark={() => void handleToggleBookmark()}
    >
      <div className="librory-pdf-stage relative min-h-0 flex-1 overflow-hidden">
        <PdfOutlineBridge defaultTitleRef={defaultOutlineTitleRef} onRowCountChange={setTocCount} />
        <PdfSelectionBridge
          documentReady={documentReady}
          currentPageRef={currentPageRef}
          pageListRef={pageListRef}
          selectionSeqRef={selectionSeqRef}
          onSelectionPromptChange={setSelectionPrompt}
        />
        {searchOpen ? (
          <PdfSearchBar
            searchInput={searchInput}
            searchInputRef={searchInputRef}
            onSearchInputChange={setSearchInput}
            onSubmitSearch={handleRunSearch}
            onCloseSearch={handleCloseSearch}
          />
        ) : null}

        <DocumentGate
          fallback={
            <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8">
              <Skeleton className="h-[74%] w-[520px] max-w-full rounded-md" />
              <p className="font-mono text-xs text-muted-foreground">Cargando PDF local...</p>
            </div>
          }
          error={renderDocumentError}
        >
          {isFocused ? <SelectionClipboard /> : null}
          <Stage className="h-full w-full" overlay={<Scrollbar axis="y" />}>
            {renderPageLayers}
          </Stage>
        </DocumentGate>
      </div>
    </ReaderShell>
  );
}

function PdfDocumentErrorState({
  message,
  embedded,
  onClose,
  onOpenExternal,
}: {
  message?: string;
  embedded: boolean;
  onClose: () => void;
  onOpenExternal: () => void;
}) {
  return (
    <div className="flex h-full w-full items-center justify-center p-6">
      <EmptyState
        icon={<BookOpen className="size-5" />}
        title="No se pudo abrir el archivo PDF"
        description={message || 'El documento PDF parece dañado o protegido.'}
        actions={
          <>
            {!embedded ? (
              <Button type="button" size="sm" onClick={onClose}>
                Volver
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={onOpenExternal}>
              <ExternalLink className="size-4" />
              Abrir externo
            </Button>
          </>
        }
      />
    </div>
  );
}

export function PdfReaderView({
  itemId,
  initialPage,
  initialSearchQuery,
  jumpNonce,
  paneRole = 'primary',
  isFocused = true,
  embedded = false,
  compact = false,
  syncReadingProgress = true,
  onSendSelectionToSplitNote,
  onClose,
}: PdfReaderViewProps) {
  const detailQuery = useItemDetail(itemId);
  const highlightsQuery = useItemHighlights(itemId);
  const bookmarksQuery = useItemBookmarks(itemId);
  const notesCountQuery = useItemNotesCount(itemId);
  const openBookExternally = useOpenBookExternally();

  const item = detailQuery.data ?? null;
  const isReadablePdf = Boolean(item && isPdfReadableLocally(item.file_path, item.file_format));
  const bookUrl = isReadablePdf && item ? buildBookProtocolUrl(item.file_path) : null;

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full w-full flex-col bg-background">
        <div className="flex h-11 items-center justify-between border-b border-border bg-sidebar px-4">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-6 w-28" />
        </div>
        <div className="flex flex-1 items-center justify-center p-8">
          <Skeleton className="h-[78%] w-[540px] max-w-full rounded-md" />
        </div>
      </div>
    );
  }

  if (!item || !isReadablePdf || !bookUrl) {
    const isRealEpub = item && item.file_format === 'epub' && isSafeStoredBookPath(item.file_path);

    return (
      <div className="flex h-full w-full flex-col bg-background">
        {!embedded ? (
          <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
            <Button type="button" variant="ghost" size="xs" onClick={onClose}>
              <ArrowLeft className="size-3.5" />
              Volver a la biblioteca
            </Button>
          </header>
        ) : null}

        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<BookOpen className="size-5" />}
            title={
              !item
                ? 'No se encontró el recurso'
                : isRealEpub
                  ? 'Este elemento es un EPUB'
                  : 'Elemento sin archivo PDF local'
            }
            description={
              !item
                ? 'Es posible que el elemento haya sido eliminado de tu biblioteca.'
                : isRealEpub
                  ? 'Ábrelo desde la vista de lectura EPUB o con tu aplicación externa.'
                  : 'Importa un archivo PDF real para leerlo en el visor integrado y crear subrayados.'
            }
            actions={
              <>
                {!embedded ? (
                  <Button type="button" size="sm" onClick={onClose}>
                    <ArrowLeft className="size-4" />
                    Volver a la biblioteca
                  </Button>
                ) : null}
                {isRealEpub ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={openBookExternally.isPending}
                    onClick={() => void openBookExternally.mutateAsync(item)}
                  >
                    <ExternalLink className="size-4" />
                    Abrir con app externa
                  </Button>
                ) : null}
              </>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <PdfDocumentSession
      key={`${paneRole}:${item.id}:${bookUrl}`}
      paneRole={paneRole}
      item={item}
      bookUrl={bookUrl}
      initialPage={initialPage}
      initialSearchQuery={initialSearchQuery}
      jumpNonce={jumpNonce}
      isFocused={isFocused}
      embedded={embedded}
      compact={compact}
      syncReadingProgress={syncReadingProgress}
      onSendSelectionToSplitNote={onSendSelectionToSplitNote}
      highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
      bookmarks={bookmarksQuery.data ?? EMPTY_BOOKMARKS}
      notesCount={notesCountQuery.data ?? 0}
      onClose={onClose}
    />
  );
}
