import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  Columns2,
  NotebookPen,
  Plus,
  X,
} from 'lucide-react';
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ThemeMenu } from '@/components/ui/theme-menu';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import { PomodoroWidget } from '@/features/pomodoro/components/PomodoroWidget';
import { BookReaderView } from '@/features/reader/components/BookReaderView';
import { ReaderBookPickerPopover } from '@/features/reader/components/ReaderBookPickerPopover';
import type { ReaderSelectionPromptState } from '@/features/reader/components/ReaderShell';
import { ReaderSplitNotePane } from '@/features/reader/components/ReaderSplitNotePane';
import { hasOpenModalDialog } from '@/lib/dom';
import { cn } from '@/lib/utils';
import { useNavigationStore } from '@/store/navigationStore';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type ReaderDocumentTab,
  useReaderWorkspaceStore,
} from '@/store/readerWorkspaceStore';
import type { FileFormat } from '@/types/domain';

const MAX_KEEP_ALIVE_TABS = 3;

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.min(
    MAX_SPLIT_RATIO,
    Math.max(MIN_SPLIT_RATIO, Math.round(ratio * 1000) / 1000),
  );
}

interface ReaderWorkspaceViewProps {
  onClose: () => void;
}

const ReaderTabButton = memo(function ReaderTabButton({
  tab,
  isActive,
  onSelect,
  onCloseTab,
  onSyncMeta,
}: {
  tab: ReaderDocumentTab;
  isActive: boolean;
  onSelect: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onSyncMeta: (
    tabId: string,
    meta: { title?: string; fileFormat?: FileFormat },
  ) => void;
}) {
  const hasSnapshot = Boolean(tab.title);
  // Skip parallel useItemDetail IPCs on workspace restore when metadata snapshot exists.
  const detailQuery = useItemDetail(hasSnapshot ? null : tab.itemId);
  const item = detailQuery.data ?? null;

  useEffect(() => {
    if (!hasSnapshot && item) {
      onSyncMeta(tab.id, {
        title: item.title,
        fileFormat: item.file_format,
      });
    }
  }, [hasSnapshot, item, onSyncMeta, tab.id]);

  const label = tab.title ?? item?.title ?? 'Documento';
  const format = (tab.fileFormat ?? item?.file_format)?.toUpperCase() ?? null;

  return (
    <div
      role="tab"
      aria-selected={isActive}
      tabIndex={isActive ? 0 : -1}
      title={label}
      onClick={() => onSelect(tab.id)}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onCloseTab(tab.id);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(tab.id);
        }
      }}
      className={cn(
        'group flex h-7 max-w-[210px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isActive
          ? 'border-border bg-background font-medium text-foreground shadow-xs'
          : 'border-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
      )}
    >
      <BookOpen
        className={cn(
          'size-3 shrink-0',
          isActive ? 'text-accent-brand' : 'text-muted-foreground/70',
        )}
      />
      <span className="truncate">{label}</span>
      {format ? (
        <span className="hidden shrink-0 font-mono text-[9px] uppercase text-muted-foreground/75 xl:inline">
          {format}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={`Cerrar pestaña ${label}`}
        onClick={(e) => {
          e.stopPropagation();
          onCloseTab(tab.id);
        }}
        className="ml-0.5 rounded p-0.5 text-muted-foreground/70 opacity-70 transition-opacity hover:bg-secondary hover:text-foreground group-hover:opacity-100"
      >
        <X className="size-3" />
      </button>
    </div>
  );
});

const SecondaryBookPickerLabel = memo(function SecondaryBookPickerLabel({
  itemId,
  isSameAsPrimary,
  className,
  ...triggerProps
}: {
  itemId: string;
  isSameAsPrimary: boolean;
} & React.ComponentProps<'button'>) {
  const detailQuery = useItemDetail(itemId);
  const title = detailQuery.data?.title ?? 'Documento';
  return (
    <button
      type="button"
      {...triggerProps}
      className={cn(
        'flex min-w-0 max-w-[260px] items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none transition-colors hover:border-accent-brand/50 focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <BookOpen className="size-3 shrink-0 text-accent-brand" />
      <span className="truncate">
        {isSameAsPrimary ? `${title} (copia)` : title}
      </span>
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </button>
  );
});

/**
 * Full-screen parallel reader workspace featuring a persistent document tab bar
 * and an optional resizable 2-pane split view (Document + Document or Document + Full Note).
 */
export function ReaderWorkspaceView({ onClose }: ReaderWorkspaceViewProps) {
  const tabs = useReaderWorkspaceStore((s) => s.tabs);
  const activeTabId = useReaderWorkspaceStore((s) => s.activeTabId);
  const splitOpen = useReaderWorkspaceStore((s) => s.splitOpen);
  const splitPane = useReaderWorkspaceStore((s) => s.splitPane);
  const splitRatio = useReaderWorkspaceStore((s) => s.splitRatio);
  const focusedPane = useReaderWorkspaceStore((s) => s.focusedPane);

  const openTab = useReaderWorkspaceStore((s) => s.openTab);
  const setActiveTab = useReaderWorkspaceStore((s) => s.setActiveTab);
  const cycleTab = useReaderWorkspaceStore((s) => s.cycleTab);
  const closeTab = useReaderWorkspaceStore((s) => s.closeTab);
  const openSplitBook = useReaderWorkspaceStore((s) => s.openSplitBook);
  const openSplitNote = useReaderWorkspaceStore((s) => s.openSplitNote);
  const closeSplit = useReaderWorkspaceStore((s) => s.closeSplit);
  const toggleSplit = useReaderWorkspaceStore((s) => s.toggleSplit);
  const swapPanes = useReaderWorkspaceStore((s) => s.swapPanes);
  const setSplitRatio = useReaderWorkspaceStore((s) => s.setSplitRatio);
  const setFocusedPane = useReaderWorkspaceStore((s) => s.setFocusedPane);
  const updateTabMeta = useReaderWorkspaceStore((s) => s.updateTabMeta);
  const sendQuoteToSplitNote = useReaderWorkspaceStore(
    (s) => s.sendQuoteToSplitNote,
  );

  const setSelectedItemId = useNavigationStore((s) => s.setSelectedItemId);

  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dragRatioRef = useRef(splitRatio);
  const dragRafRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null,
    [activeTabId, tabs],
  );

  // Keep a bounded LRU of up to 3 mounted primary book tabs for instant 0ms tab switching.
  const [lruTabIds, setLruTabIds] = useState<string[]>(() =>
    activeTab ? [activeTab.id] : [],
  );

  useEffect(() => {
    const validIds = new Set(tabs.map((t) => t.id));
    setLruTabIds((prev) => {
      const next = prev.filter((id) => validIds.has(id) && id !== activeTab?.id);
      if (activeTab) {
        next.push(activeTab.id);
      }
      const trimmed =
        next.length > MAX_KEEP_ALIVE_TABS
          ? next.slice(next.length - MAX_KEEP_ALIVE_TABS)
          : next;
      if (
        trimmed.length === prev.length &&
        trimmed.every((id, idx) => id === prev[idx])
      ) {
        return prev;
      }
      return trimmed;
    });
  }, [activeTab, tabs]);

  const mountedTabs = useMemo(() => {
    const byId = new Map(tabs.map((t) => [t.id, t]));
    const out: ReaderDocumentTab[] = [];
    for (const id of lruTabIds) {
      const found = byId.get(id);
      if (found) out.push(found);
    }
    if (activeTab && !out.some((t) => t.id === activeTab.id)) {
      out.push(activeTab);
    }
    return out;
  }, [activeTab, lruTabIds, tabs]);

  useEffect(() => {
    if (!isDraggingRef.current) {
      dragRatioRef.current = splitRatio;
      workspaceRef.current?.style.setProperty(
        '--split-ratio',
        `${splitRatio * 100}%`,
      );
    }
  }, [splitRatio]);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
    };
  }, []);

  const primaryItemQuery = useItemDetail(activeTab?.itemId ?? null);
  const secondaryItemQuery = useItemDetail(
    splitOpen && splitPane?.kind === 'book' ? splitPane.itemId : null,
  );

  // Keep active tab metadata snapshot fresh when its detail query loads or updates.
  const primaryTitle = primaryItemQuery.data?.title;
  const primaryFormat = primaryItemQuery.data?.file_format;
  useEffect(() => {
    if (activeTab && primaryTitle) {
      updateTabMeta(activeTab.id, {
        title: primaryTitle,
        fileFormat: primaryFormat,
      });
    }
  }, [activeTab, primaryFormat, primaryTitle, updateTabMeta]);

  const openItemIds = useMemo(() => tabs.map((t) => t.itemId), [tabs]);

  // Keep Pomodoro linked centrally to whichever pane/book currently has focus.
  const focusedBookItem =
    splitOpen &&
    focusedPane === 'secondary' &&
    splitPane?.kind === 'book' &&
    secondaryItemQuery.data
      ? secondaryItemQuery.data
      : primaryItemQuery.data ?? null;

  useEffect(() => {
    if (focusedBookItem) {
      usePomodoroSessionStore.getState().setReaderBook({
        id: focusedBookItem.id,
        title: focusedBookItem.title,
      });
    } else {
      usePomodoroSessionStore.getState().setReaderBook(null);
    }
  }, [focusedBookItem]);

  useEffect(() => {
    return () => {
      usePomodoroSessionStore.getState().setReaderBook(null);
    };
  }, []);

  // Ensure reader exits if no tabs remain.
  useEffect(() => {
    if (tabs.length === 0) {
      onClose();
    }
  }, [onClose, tabs.length]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const nextActive = closeTab(tabId);
      if (!nextActive) {
        onClose();
      } else {
        useNavigationStore.setState({
          readerTarget: { itemId: nextActive.itemId },
        });
      }
    },
    [closeTab, onClose],
  );

  const handleSelectTab = useCallback(
    (tabId: string) => {
      setActiveTab(tabId);
      const target = useReaderWorkspaceStore
        .getState()
        .tabs.find((t) => t.id === tabId);
      if (target) {
        useNavigationStore.setState({
          readerTarget: { itemId: target.itemId },
        });
      }
    },
    [setActiveTab],
  );

  // Workspace-level keyboard shortcuts: Ctrl+\ (split), Ctrl+W (close tab), Ctrl+Tab (cycle tabs).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (useNavigationStore.getState().commandPaletteOpen) return;
      if (hasOpenModalDialog()) return;

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key === '\\'
      ) {
        event.preventDefault();
        toggleSplit();
        return;
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'w'
      ) {
        if (activeTab) {
          event.preventDefault();
          handleCloseTab(activeTab.id);
        }
        return;
      }

      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
        if (tabs.length >= 2) {
          event.preventDefault();
          cycleTab(event.shiftKey ? -1 : 1);
          const next = useReaderWorkspaceStore.getState();
          const nextTab = next.tabs.find((t) => t.id === next.activeTabId);
          if (nextTab) {
            useNavigationStore.setState({
              readerTarget: { itemId: nextTab.itemId },
            });
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, cycleTab, handleCloseTab, tabs.length, toggleSplit]);

  const handleDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      isDraggingRef.current = true;
      dragRatioRef.current = splitRatio;
      setIsDraggingSplit(true);
    },
    [splitRatio],
  );

  const handleDividerPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDraggingRef.current || !workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      dragRatioRef.current = clampRatio((event.clientX - rect.left) / rect.width);
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          workspaceRef.current?.style.setProperty(
            '--split-ratio',
            `${dragRatioRef.current * 100}%`,
          );
        });
      }
    },
    [],
  );

  const handleDividerPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDraggingRef.current) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      isDraggingRef.current = false;
      const committed = dragRatioRef.current;
      workspaceRef.current?.style.setProperty(
        '--split-ratio',
        `${committed * 100}%`,
      );
      setSplitRatio(committed);
      setIsDraggingSplit(false);
    },
    [setSplitRatio],
  );

  const isSplitNoteActive = splitOpen && splitPane?.kind === 'note';

  const handleSendSelectionToSplitNote = useCallback(
    (
      prompt: ReaderSelectionPromptState,
      unitLabel: 'pág.' | 'cap.',
      itemTitle: string,
    ): boolean => {
      if (!isSplitNoteActive) return false;
      sendQuoteToSplitNote({
        quote: prompt.quote,
        pageNumber: prompt.pageNumber,
        unitLabel,
        itemTitle,
      });
      return true;
    },
    [isSplitNoteActive, sendQuoteToSplitNote],
  );

  const handleOpenBookInPrimary = useCallback(
    (itemId: string, meta?: { title?: string; fileFormat?: FileFormat }) => {
      const opened = openTab(itemId, meta);
      useNavigationStore.setState({ readerTarget: { itemId: opened.itemId } });
    },
    [openTab],
  );

  const handleOpenItemInInspector = useCallback(
    (itemId: string) => {
      setSelectedItemId(itemId);
    },
    [setSelectedItemId],
  );

  if (!activeTab) {
    return null;
  }

  const secondarySameAsPrimary = Boolean(
    splitPane?.kind === 'book' && splitPane.itemId === activeTab.itemId,
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background">
      {/* Top workspace tab bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClose}
            title="Volver a la biblioteca (conserva tus pestañas)"
            className="shrink-0 gap-1 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            <span className="hidden sm:inline">Biblioteca</span>
          </Button>

          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />

          <div
            role="tablist"
            aria-label="Pestañas de documentos abiertos"
            className="scrollbar-subtle flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
          >
            {tabs.map((tab) => (
              <ReaderTabButton
                key={tab.id}
                tab={tab}
                isActive={tab.id === activeTab.id}
                onSelect={handleSelectTab}
                onCloseTab={handleCloseTab}
                onSyncMeta={updateTabMeta}
              />
            ))}
          </div>

          <ReaderBookPickerPopover
            heading="Abrir documento en pestaña"
            openItemIds={openItemIds}
            onSelect={(selected) =>
              handleOpenBookInPrimary(selected.id, {
                title: selected.title,
                fileFormat: selected.file_format,
              })
            }
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Abrir documento en nueva pestaña"
                title="Abrir documento en nueva pestaña"
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3.5" />
              </Button>
            }
          />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant={splitOpen ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={splitOpen}
            title="Alternar vista dividida (Ctrl+\)"
            onClick={toggleSplit}
            className={cn(
              'gap-1',
              splitOpen &&
                'border-accent-brand/40 bg-accent-brand/12 text-accent-brand hover:bg-accent-brand/20',
            )}
          >
            <Columns2 className="size-3.5" />
            <span className="hidden md:inline">Dividir</span>
          </Button>

          <PomodoroWidget variant="reader" />
          <ThemeMenu variant="ghost" size="icon-xs" />
        </div>
      </div>

      {/* Main single or dual split panes */}
      <div
        ref={workspaceRef}
        style={
          {
            '--split-ratio': `${splitRatio * 100}%`,
          } as React.CSSProperties
        }
        className="relative flex min-h-0 flex-1 overflow-hidden"
      >
        {/* Primary pane */}
        <section
          aria-label="Panel principal del lector"
          onPointerDown={() => setFocusedPane('primary')}
          style={splitOpen ? { width: 'var(--split-ratio)' } : undefined}
          className={cn(
            'relative flex min-h-0 min-w-0 flex-col overflow-hidden',
            splitOpen ? 'shrink-0' : 'flex-1',
          )}
        >
          {splitOpen ? (
            <div
              aria-hidden="true"
              className={cn(
                'h-[2px] w-full shrink-0 transition-colors',
                focusedPane === 'primary'
                  ? 'bg-accent-brand'
                  : 'bg-transparent',
              )}
            />
          ) : null}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {mountedTabs.map((mountedTab) => {
              const isTabActive = mountedTab.id === activeTab.id;
              return (
                <div
                  key={`primary:${mountedTab.itemId}`}
                  className={cn(
                    'min-h-0 flex-1 flex-col overflow-hidden',
                    isTabActive ? 'flex' : 'hidden',
                  )}
                >
                  <BookReaderView
                    itemId={mountedTab.itemId}
                    initialPage={mountedTab.page}
                    initialSearchQuery={mountedTab.searchQuery}
                    jumpNonce={mountedTab.jumpNonce}
                    paneRole="primary"
                    isFocused={
                      isTabActive && (!splitOpen || focusedPane === 'primary')
                    }
                    embedded
                    compact={splitOpen}
                    syncReadingProgress
                    onSendSelectionToSplitNote={
                      isSplitNoteActive
                        ? handleSendSelectionToSplitNote
                        : undefined
                    }
                    onClose={onClose}
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Resizable split divider & secondary pane */}
        {splitOpen && splitPane ? (
          <>
            <div
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Interactive resizable split separator with ARIA value range (hr is unsuitable).
              role="separator"
              aria-orientation="vertical"
              aria-label="Redimensionar paneles del lector"
              aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
              aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
              aria-valuenow={Math.round(splitRatio * 100)}
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Interactive focusable separator supporting keyboard arrow resize.
              tabIndex={0}
              title="Arrastra para ajustar · Doble clic para restablecer al 50%"
              onPointerDown={handleDividerPointerDown}
              onPointerMove={handleDividerPointerMove}
              onPointerUp={handleDividerPointerUp}
              onPointerCancel={handleDividerPointerUp}
              onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setSplitRatio(splitRatio - 0.04);
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setSplitRatio(splitRatio + 0.04);
                } else if (e.key === 'Enter' || e.key === 'Home') {
                  e.preventDefault();
                  setSplitRatio(DEFAULT_SPLIT_RATIO);
                }
              }}
              className={cn(
                'group relative flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-border/60 transition-colors outline-none hover:bg-accent-brand/50 focus-visible:bg-accent-brand',
                isDraggingSplit && 'bg-accent-brand',
              )}
            >
              <span
                aria-hidden="true"
                className="h-8 w-0.5 rounded-full bg-muted-foreground/40 group-hover:bg-background"
              />
            </div>

            <section
              aria-label="Panel secundario paralelo"
              onPointerDown={() => setFocusedPane('secondary')}
              className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <div
                aria-hidden="true"
                className={cn(
                  'h-[2px] w-full shrink-0 transition-colors',
                  focusedPane === 'secondary'
                    ? 'bg-accent-brand'
                    : 'bg-transparent',
                )}
              />

              {/* Secondary pane mode switcher & controls */}
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    role="tablist"
                    aria-label="Tipo de contenido en panel secundario"
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/70 bg-secondary/50 p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={splitPane.kind === 'book'}
                      onClick={() => {
                        if (splitPane.kind !== 'book') {
                          const otherTab = tabs.find(
                            (t) => t.id !== activeTab.id,
                          );
                          openSplitBook(otherTab?.itemId ?? activeTab.itemId);
                        }
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                        splitPane.kind === 'book'
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <BookOpen className="size-3" />
                      <span>Doc.</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={splitPane.kind === 'note'}
                      onClick={() => {
                        if (splitPane.kind !== 'note') {
                          openSplitNote(null);
                        }
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                        splitPane.kind === 'note'
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <NotebookPen className="size-3" />
                      <span>Nota</span>
                    </button>
                  </div>

                  {splitPane.kind === 'book' ? (
                    <ReaderBookPickerPopover
                      heading="Abrir en panel secundario"
                      openItemIds={openItemIds}
                      sameDocumentOption={
                        primaryItemQuery.data
                          ? {
                              itemId: primaryItemQuery.data.id,
                              title: primaryItemQuery.data.title,
                            }
                          : null
                      }
                      onSelect={(selected) => openSplitBook(selected.id)}
                      trigger={
                        <SecondaryBookPickerLabel
                          itemId={splitPane.itemId}
                          isSameAsPrimary={secondarySameAsPrimary}
                        />
                      }
                    />
                  ) : (
                    <Badge
                      variant="secondary"
                      className="hidden h-5 rounded px-1.5 text-[10px] font-normal text-muted-foreground xl:inline-flex"
                    >
                      Editor completo
                    </Badge>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {splitPane.kind === 'book' && !secondarySameAsPrimary ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Intercambiar paneles"
                      title="Intercambiar documento principal y secundario"
                      onClick={swapPanes}
                    >
                      <ArrowLeftRight className="size-3.5" />
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Cerrar vista dividida"
                    title="Cerrar vista dividida (Ctrl+\)"
                    onClick={closeSplit}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
                {splitPane.kind === 'book' ? (
                  <BookReaderView
                    key={`secondary:${splitPane.itemId}`}
                    itemId={splitPane.itemId}
                    initialPage={splitPane.page}
                    initialSearchQuery={splitPane.searchQuery}
                    jumpNonce={splitPane.jumpNonce}
                    paneRole="secondary"
                    isFocused={focusedPane === 'secondary'}
                    embedded
                    compact
                    syncReadingProgress={!secondarySameAsPrimary}
                    onClose={closeSplit}
                  />
                ) : (
                  <ReaderSplitNotePane
                    noteId={splitPane.noteId}
                    primaryItemId={activeTab.itemId}
                    primaryItemTitle={primaryItemQuery.data?.title ?? null}
                    onSelectNoteId={(nextNoteId) => openSplitNote(nextNoteId)}
                    onOpenBookInPrimary={handleOpenBookInPrimary}
                    onOpenItemInInspector={handleOpenItemInInspector}
                  />
                )}
              </div>
            </section>
          </>
        ) : null}

        {/* Drag overlay shield prevents PDF/WebView layers from swallowing pointer events while resizing */}
        {isDraggingSplit ? (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-50 cursor-col-resize select-none"
          />
        ) : null}
      </div>
    </div>
  );
}
