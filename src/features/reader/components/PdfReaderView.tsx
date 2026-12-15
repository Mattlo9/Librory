import './pdf-reader.css';
import { localEngine } from '@embedpdf/engine';
import {
  actionsPlugin,
  useActionsUiAdapter,
} from '@embedpdf/react/actions';
import { interactionPlugin } from '@embedpdf/react/interaction';
import { linkPlugin, LinkLayer } from '@embedpdf/react/link';
import { outlinePlugin, useOutline, useOutlineState } from '@embedpdf/react/outline';
import { RenderLayer, renderPlugin } from '@embedpdf/react/render';
import {
  DocumentGate,
  type PageContextValue,
  Viewer,
  usePageList,
} from '@embedpdf/react/runtime';
import {
  SearchLayer,
  searchPlugin,
  useSearch,
  useSearchState,
} from '@embedpdf/react/search';
import {
  SelectionClipboard,
  SelectionLayer,
  selectionPlugin,
  useSelection,
  useSelectionEvent,
  useSelectionState,
} from '@embedpdf/react/selection';
import {
  Scrollbar,
  Stage,
  stagePlugin,
  useStage,
  useStageEvent,
  useStageState,
} from '@embedpdf/react/stage';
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
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useCreateHighlight,
  useItemHighlights,
} from '@/features/highlights/hooks/useHighlights';
import { useOpenBookExternally } from '@/features/library/hooks/useLibraryMutations';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import { useItemNotesCount } from '@/features/notes/hooks/useNotes';
import {
  createHighlightDraftId,
  type ReaderHighlightDraft,
} from '@/features/reader/components/ReaderHighlightsPanel';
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
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { isPdfReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import { isSafeHttpUrl, isSafeStoredBookPath } from '@/lib/validation';
import {
  buildBookProtocolUrl,
  openExternalUrl,
} from '@/services/fileService';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type { Highlight, HighlightColor, LibraryItem } from '@/types/domain';

interface PdfReaderViewProps {
  itemId: string;
  initialPage?: number;
  initialSearchQuery?: string;
  onClose: () => void;
}

interface ParsedPageHighlight {
  entry: Highlight;
  anchor: PdfHighlightAnchor;
}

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

function PdfDocumentSession({
  item,
  bookUrl,
  initialPage,
  initialSearchQuery,
  highlights,
  notesCount,
  onClose,
}: {
  item: LibraryItem;
  bookUrl: string;
  initialPage?: number;
  initialSearchQuery?: string;
  highlights: Highlight[];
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
      linkPlugin(),
    ],
    [],
  );

  const initialDocuments = useMemo(
    () => [
      {
        source: { kind: 'url' as const, url: bookUrl, id: item.id },
        name: item.title,
        active: true,
      },
    ],
    [bookUrl, item.id, item.title],
  );

  const engineFactory = useCallback(
    () =>
      localEngine({
        defaultFallbackFonts: false,
        encoderWorker: false,
      }),
    [],
  );

  const accent = theme === 'dark' ? '#818cf8' : '#4f46e5';

  return (
    <Viewer
      engine={engineFactory}
      plugins={plugins}
      initialDocuments={initialDocuments}
      accent={accent}
      page={{ background: '#ffffff' }}
      fallback={
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-background p-8">
          <Skeleton className="h-[74vh] w-[520px] max-w-full rounded-md" />
          <p className="font-mono text-xs text-muted-foreground">
            Inicializando motor PDF...
          </p>
        </div>
      }
      renderError={(err) => (
        <div className="flex h-screen w-screen flex-col bg-background">
          <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
            <Button type="button" variant="ghost" size="xs" onClick={onClose}>
              <ArrowLeft className="size-3.5" />
              Biblioteca
            </Button>
          </header>
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<BookOpen className="size-5" />}
              title="No se pudo inicializar el visor PDF"
              description={
                err instanceof Error ? err.message : 'Error inesperado al cargar PDFium.'
              }
              actions={
                <Button type="button" size="sm" onClick={onClose}>
                  Volver a la biblioteca
                </Button>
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
        highlights={highlights}
        notesCount={notesCount}
        onClose={onClose}
      />
    </Viewer>
  );
}

function PdfViewerController({
  item,
  initialPage,
  initialSearchQuery,
  highlights,
  notesCount,
  onClose,
}: {
  item: LibraryItem;
  initialPage?: number;
  initialSearchQuery?: string;
  highlights: Highlight[];
  notesCount: number;
  onClose: () => void;
}) {
  const createHighlight = useCreateHighlight();
  const openBookExternally = useOpenBookExternally();

  const stage = useStage();
  const stageState = useStageState();
  const pageList = usePageList();
  const selection = useSelection();
  const selectionState = useSelectionState();
  const search = useSearch();
  const searchState = useSearchState();
  const outline = useOutline();
  const outlineState = useOutlineState();

  useActionsUiAdapter({
    openUri(uri) {
      if (isSafeHttpUrl(uri)) {
        void openExternalUrl(uri).catch(() => {});
      }
    },
    print() {
      // Suppress PDF-triggered automatic print dialogs.
    },
    alert() {
      // Suppress AcroJS alert popups.
    },
  });

  const numPages =
    stageState.pageCount > 0 ? stageState.pageCount : item.page_count;
  const currentPage =
    numPages > 0
      ? clampPage(stageState.currentPageIndex + 1, numPages)
      : item.current_page > 0
        ? item.current_page
        : 1;
  const documentReady = stageState.pageCount > 0;
  const zoomPercent = Math.round(stageState.zoomLevel * 100);

  const [sidePanelTab, setSidePanelTab] =
    useState<ReaderSidePanelTab | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(() =>
    Boolean(initialSearchQuery?.trim()),
  );
  const [searchInput, setSearchInput] = useState(
    () => initialSearchQuery?.trim() ?? '',
  );
  const [composerDraft, setComposerDraft] =
    useState<ReaderHighlightDraft | null>(null);
  const [pendingNoteQuote, setPendingNoteQuote] =
    useState<ReaderNoteQuoteInsert | null>(null);
  const [selectionPrompt, setSelectionPrompt] =
    useState<ReaderSelectionPromptState | null>(null);
  const [quickToast, setQuickToast] = useState<string | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(
    null,
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const activeHighlightTimerRef = useRef<number | null>(null);
  const selectionSeqRef = useRef(0);
  const initialRestoreDoneRef = useRef(false);
  const lastInitialPageRef = useRef<number | undefined>(initialPage);
  const lastAutoSearchRef = useRef<string>('');
  const composerDraftRef = useRef<ReaderHighlightDraft | null>(null);
  composerDraftRef.current = composerDraft;

  const { isSavingProgress, flushPendingProgress, toggleFinished } =
    useReaderProgress({
      item,
      enabled: true,
      ready: documentReady && initialRestoreDoneRef.current,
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

  // Restore initial page once document layout is ready.
  useEffect(() => {
    if (!documentReady || initialRestoreDoneRef.current) return;
    const startPage = clampPage(
      initialPage ?? (item.current_page > 0 ? item.current_page : 1),
      numPages,
    );
    initialRestoreDoneRef.current = true;
    lastInitialPageRef.current = initialPage;
    if (startPage > 1) {
      stage.goToPage(startPage - 1, { behavior: 'instant' });
    }
  }, [documentReady, initialPage, item.current_page, numPages, stage]);

  // Follow subsequent `initialPage` changes when jumping from Book Search or Flashcards.
  useEffect(() => {
    if (
      !documentReady ||
      !initialRestoreDoneRef.current ||
      initialPage === undefined ||
      initialPage === lastInitialPageRef.current
    ) {
      return;
    }
    lastInitialPageRef.current = initialPage;
    stage.goToPage(clampPage(initialPage, numPages) - 1, {
      behavior: 'smooth',
    });
  }, [documentReady, initialPage, numPages, stage]);

  // Run initial in-document search when opened from full-text search results.
  useEffect(() => {
    const trimmed = initialSearchQuery?.trim() ?? '';
    if (!documentReady || !trimmed || lastAutoSearchRef.current === trimmed) {
      return;
    }
    lastAutoSearchRef.current = trimmed;
    setSearchOpen(true);
    setSearchInput(trimmed);
    void search.search({ text: trimmed }).catch(() => {});
  }, [documentReady, initialSearchQuery, search]);

  useStageEvent(
    (cap) => cap.onPageChanged,
    () => {
      // Keep React state reactive cleanly through useStageState above.
    },
  );

  // Extract selected quote + normalized bounding rects when a selection settles.
  const captureCurrentSelection = useCallback(() => {
    if (!documentReady) return;
    const seq = ++selectionSeqRef.current;

    if (selectionState.isSelecting || !selectionState.hasSelection) {
      setSelectionPrompt(null);
      return;
    }

    const selectedPages = selectionState.pages;
    const firstRef = selectedPages[0];
    const pageInfo =
      firstRef !== undefined
        ? pageList.find((p) => p.ref.objectNumber === firstRef.objectNumber)
        : undefined;
    const pageNumber = pageInfo ? pageInfo.index + 1 : currentPage;

    const rects =
      firstRef !== undefined ? selection.listRects(firstRef) : [];
    const locationCfi =
      pageInfo && rects.length > 0
        ? serializePdfHighlightAnchor(pageNumber, rects, pageInfo.size)
        : null;

    void selection
      .readText()
      .then((raw) => {
        if (selectionSeqRef.current !== seq) return;
        const normalized = raw.replace(/\s+/g, ' ').trim();
        setSelectionPrompt(
          normalized.length >= 2
            ? { quote: normalized, pageNumber, locationCfi }
            : null,
        );
      })
      .catch(() => {
        if (selectionSeqRef.current === seq) {
          setSelectionPrompt(null);
        }
      });
  }, [
    documentReady,
    selectionState.isSelecting,
    selectionState.hasSelection,
    selectionState.pages,
    pageList,
    currentPage,
    selection,
  ]);

  useSelectionEvent(
    (cap) => cap.onCommitted,
    () => {
      captureCurrentSelection();
    },
  );

  useEffect(() => {
    if (!selectionState.hasSelection) {
      selectionSeqRef.current += 1;
      setSelectionPrompt(null);
    } else if (!selectionState.isSelecting) {
      captureCurrentSelection();
    }
  }, [
    selectionState.hasSelection,
    selectionState.isSelecting,
    captureCurrentSelection,
  ]);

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

  const showToastMessage = useCallback((message: string) => {
    setQuickToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setQuickToast(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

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
      const pageInfo = pageList[pageIndex];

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
    [currentPage, documentReady, flashHighlight, numPages, pageList, stage],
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
        showToastMessage(
          err instanceof Error ? err.message : 'No se pudo guardar el subrayado.',
        );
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
      setPendingNoteQuote({
        id: Date.now(),
        quote: prompt.quote,
        pageNumber: prompt.pageNumber,
      });
      setSidePanelTab('notes');
    },
    [selection],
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

  // Keyboard shortcuts (`Ctrl/Cmd+F`, `Escape`, `H`, `N`, `T`).
  useEffect(() => {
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
        if (event.key === 'Escape' && searchOpen) {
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
        event.preventDefault();
        handleClose();
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key.toLowerCase() === 'h') {
        event.preventDefault();
        setSidePanelTab((prev) =>
          prev === 'highlights' ? null : 'highlights',
        );
      } else if (event.key.toLowerCase() === 'n') {
        event.preventDefault();
        setSidePanelTab((prev) => (prev === 'notes' ? null : 'notes'));
      } else if (event.key.toLowerCase() === 't') {
        event.preventDefault();
        setOutlineOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose, handleDismissSelection, search, searchOpen, selectionPrompt]);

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
              pdfLink.target.kind === 'uri' ? pdfLink.target.uri : null;
            if (!targetUri) return undefined;
            return (
              <span
                onClickCapture={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (isSafeHttpUrl(targetUri)) {
                    void openExternalUrl(targetUri).catch(() => {});
                  }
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

      <Button
        type="button"
        variant={outlineOpen ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={outlineOpen}
        title="Índice del documento (T)"
        onClick={() => setOutlineOpen((prev) => !prev)}
        className="gap-1"
      >
        <List className="size-3.5" />
        <span className="hidden xl:inline">Índice</span>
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

  const leftDrawer = outlineOpen ? (
    <aside
      aria-label="Índice del PDF"
      className="flex h-full w-68 shrink-0 flex-col border-r border-border bg-sidebar"
    >
      <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
        <span className="text-xs font-semibold tracking-tight text-foreground">
          Índice del PDF ({outlineState.rows.length})
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Cerrar índice"
          onClick={() => setOutlineOpen(false)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {outlineState.rows.length === 0 ? (
          <p className="px-4 py-6 text-xs text-muted-foreground">
            Este documento no incluye marcadores de índice.
          </p>
        ) : (
          <ul className="space-y-0.5 p-2">
            {outlineState.rows.map((row) => {
              const isCurrent =
                outlineState.current?.objectNumber ===
                row.item.ref.objectNumber;
              return (
                <li key={row.item.ref.objectNumber}>
                  <button
                    type="button"
                    onClick={() => {
                      const activation = outline.activate(row.item.ref);
                      if (
                        activation.status === 'uri' &&
                        isSafeHttpUrl(activation.uri)
                      ) {
                        void openExternalUrl(activation.uri).catch(() => {});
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
        )}
      </ScrollArea>
    </aside>
  ) : null;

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
      quickToast={quickToast}
      onDismissQuickToastToPanel={() => {
        setSidePanelTab('highlights');
        setQuickToast(null);
      }}
      isSavingProgress={isSavingProgress}
      onToggleFinished={toggleFinished}
      onOpenExternal={() => void openBookExternally.mutateAsync(item)}
      externalActionLabel="Abrir PDF en aplicación externa"
      onClose={handleClose}
    >
      <div className="librory-pdf-stage relative min-h-0 flex-1 overflow-hidden">
        {searchOpen ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleRunSearch(searchInput);
            }}
            className="absolute top-3 right-4 z-30 flex items-center gap-1.5 rounded-lg border border-border bg-popover/95 px-2.5 py-1.5 shadow-xl backdrop-blur-md"
          >
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Buscar en el PDF..."
              className="h-7 w-44 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
            />
            {searchState.hitCount > 0 ? (
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {searchState.activeHitIndex + 1}/{searchState.hitCount}
              </span>
            ) : searchState.status === 'complete' && searchState.query ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                0
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Coincidencia anterior"
              disabled={searchState.hitCount === 0}
              onClick={() => search.previousHit()}
            >
              <ChevronUp className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Siguiente coincidencia"
              disabled={searchState.hitCount === 0}
              onClick={() => search.nextHit()}
            >
              <ChevronDown className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Cerrar búsqueda"
              onClick={() => {
                setSearchOpen(false);
                search.clear();
              }}
            >
              <X className="size-3.5" />
            </Button>
          </form>
        ) : null}

        <DocumentGate
          fallback={
            <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8">
              <Skeleton className="h-[74vh] w-[520px] max-w-full rounded-md" />
              <p className="font-mono text-xs text-muted-foreground">
                Cargando PDF local...
              </p>
            </div>
          }
          error={(failed) => (
            <div className="flex h-full w-full items-center justify-center p-6">
              <EmptyState
                icon={<BookOpen className="size-5" />}
                title="No se pudo abrir el archivo PDF"
                description={
                  failed.error.message || 'El documento PDF parece dañado o protegido.'
                }
                actions={
                  <>
                    <Button type="button" size="sm" onClick={handleClose}>
                      Volver
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void openBookExternally.mutateAsync(item)}
                    >
                      <ExternalLink className="size-4" />
                      Abrir externo
                    </Button>
                  </>
                }
              />
            </div>
          )}
        >
          <SelectionClipboard />
          <Stage
            className="h-full w-full"
            overlay={<Scrollbar axis="y" />}
          >
            {renderPageLayers}
          </Stage>
        </DocumentGate>
      </div>
    </ReaderShell>
  );
}

export function PdfReaderView({
  itemId,
  initialPage,
  initialSearchQuery,
  onClose,
}: PdfReaderViewProps) {
  const detailQuery = useItemDetail(itemId);
  const highlightsQuery = useItemHighlights(itemId);
  const notesCountQuery = useItemNotesCount(itemId);
  const openBookExternally = useOpenBookExternally();

  const item = detailQuery.data ?? null;
  const isReadablePdf = Boolean(
    item && isPdfReadableLocally(item.file_path, item.file_format),
  );
  const bookUrl =
    isReadablePdf && item ? buildBookProtocolUrl(item.file_path) : null;

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-screen w-screen flex-col bg-background">
        <div className="flex h-11 items-center justify-between border-b border-border bg-sidebar px-4">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-6 w-28" />
        </div>
        <div className="flex flex-1 items-center justify-center p-8">
          <Skeleton className="h-[78vh] w-[540px] rounded-md" />
        </div>
      </div>
    );
  }

  if (!item || !isReadablePdf || !bookUrl) {
    const isRealEpub =
      item &&
      item.file_format === 'epub' &&
      isSafeStoredBookPath(item.file_path);

    return (
      <div className="flex h-screen w-screen flex-col bg-background">
        <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
          <Button type="button" variant="ghost" size="xs" onClick={onClose}>
            <ArrowLeft className="size-3.5" />
            Volver a la biblioteca
          </Button>
        </header>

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
                <Button type="button" size="sm" onClick={onClose}>
                  <ArrowLeft className="size-4" />
                  Volver a la biblioteca
                </Button>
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
      key={`${item.id}:${bookUrl}`}
      item={item}
      bookUrl={bookUrl}
      initialPage={initialPage}
      initialSearchQuery={initialSearchQuery}
      highlights={highlightsQuery.data ?? []}
      notesCount={notesCountQuery.data ?? 0}
      onClose={onClose}
    />
  );
}
