import './epub-reader.css';
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Globe,
  List,
  Minus,
  Plus,
  TextSearch,
  Type,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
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
  extractChapterHeadings,
  getCachedEpubChapter,
  setCachedEpubChapter,
} from '@/features/reader/lib/epubChapterCache';
import {
  captureEpubSelectionAnchor,
  clearEpubCssHighlights,
  paintEpubHighlights,
  parseEpubBookmarkScrollRatio,
  parseEpubHighlightAnchor,
  serializeEpubBookmarkScrollRatio,
  setEpubActiveHighlight,
} from '@/features/reader/lib/highlightAnchors';
import { extractSearchTokens } from '@/features/search/lib/snippet';
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { cn } from '@/lib/utils';
import { isSafeHttpUrl, isSafeItemId, isSafeStoredBookPath } from '@/lib/validation';
import { parseChapterDocument, sanitizeChapterMarkupToHtml } from '@/services/epubSanitizer';
import { buildEpubAssetUrl, epubGetChapter, epubOpenBook } from '@/services/fileService';
import { useNavigationStore } from '@/store/navigationStore';
import type { Bookmark, EpubBookManifest, Highlight, HighlightColor } from '@/types/domain';

interface EpubReaderViewProps {
  itemId: string;
  initialPage?: number;
  initialSearchQuery?: string;
  jumpNonce?: number;
  paneRole?: 'primary' | 'secondary';
  isFocused?: boolean;
  isVisible?: boolean;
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

type EpubFontFamily = 'serif' | 'sans';
type EpubMaxWidth = 'narrow' | 'medium' | 'wide';
type EpubSurface = 'auto' | 'paper' | 'sepia' | 'dark';

interface EpubReaderPrefs {
  fontSize: number;
  fontFamily: EpubFontFamily;
  maxWidth: EpubMaxWidth;
  surface: EpubSurface;
}

interface ScrollSnapshot {
  chapterIndex: number;
  ratio: number;
}

interface RenderedChapterEntry {
  chapterIndex: number;
  version: number;
  title: string;
  html: string;
}

const PREFS_STORAGE_KEY = 'librory-epub-prefs-v1';
const SCROLL_STORAGE_KEY = 'librory-epub-scroll-v1';
const SCROLL_ITEM_KEY_PREFIX = 'librory-epub-scroll-v2:';
const MAX_SCROLL_SNAPSHOTS = 200;
const PREFETCH_FALLBACK_DELAY_MS = 150;
const SCROLL_IDLE_WRITE_FALLBACK_MS = 120;

const EMPTY_HIGHLIGHTS: Highlight[] = [];
const EMPTY_BOOKMARKS: Bookmark[] = [];

const DEFAULT_PREFS: EpubReaderPrefs = {
  fontSize: 18,
  fontFamily: 'serif',
  maxWidth: 'medium',
  surface: 'auto',
};

const WIDTH_CLASS: Record<EpubMaxWidth, string> = {
  narrow: 'max-w-[600px]',
  medium: 'max-w-[720px]',
  wide: 'max-w-[860px]',
};

const SURFACE_CLASS: Record<EpubSurface, string> = {
  auto: 'bg-background text-foreground',
  paper: 'bg-[#fdfdfb] text-[#18181b]',
  sepia: 'bg-[#f4ecd8] text-[#3b2e1e]',
  dark: 'bg-[#121216] text-[#ececf0]',
};

const SURFACE_LABELS: Record<EpubSurface, string> = {
  auto: 'Automático (tema)',
  paper: 'Papel claro',
  sepia: 'Sepia cálido',
  dark: 'Nocturno',
};

const SEARCH_BLOCK_HIGHLIGHT_CLASSES = [
  'ring-2',
  'ring-accent-brand/45',
  'bg-accent-brand/10',
  'rounded-sm',
];

const scrollSnapshotCache = new Map<string, ScrollSnapshot>();
let legacyScrollMapLoaded = false;
let legacyScrollMap: Record<string, { chapterIndex?: number; ratio?: number }> | null = null;

function scheduleIdleWork(cb: () => void, fallbackMs: number): () => void {
  const g = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof g.requestIdleCallback === 'function') {
    const handle = g.requestIdleCallback(cb, { timeout: 600 });
    return () => {
      g.cancelIdleCallback?.(handle);
    };
  }
  const timer = window.setTimeout(cb, fallbackMs);
  return () => {
    window.clearTimeout(timer);
  };
}

function normalizeScrollSnapshot(entry: unknown): ScrollSnapshot | null {
  if (!entry || typeof entry !== 'object') return null;
  const rec = entry as {
    chapterIndex?: unknown;
    ratio?: unknown;
    c?: unknown;
    r?: unknown;
  };
  const rawChapter =
    typeof rec.c === 'number'
      ? rec.c
      : typeof rec.chapterIndex === 'number'
        ? rec.chapterIndex
        : Number.NaN;
  const rawRatio =
    typeof rec.r === 'number' ? rec.r : typeof rec.ratio === 'number' ? rec.ratio : Number.NaN;
  if (!Number.isFinite(rawChapter) || !Number.isFinite(rawRatio)) {
    return null;
  }
  return {
    chapterIndex: Math.max(0, Math.floor(rawChapter)),
    ratio: Math.min(1, Math.max(0, rawRatio)),
  };
}

function escapeCssAttributeValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function getLegacyScrollEntry(itemId: string): ScrollSnapshot | null {
  if (!isSafeItemId(itemId)) return null;
  if (!legacyScrollMapLoaded) {
    legacyScrollMapLoaded = true;
    try {
      const raw = window.localStorage.getItem(SCROLL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') {
          legacyScrollMap = parsed as Record<string, { chapterIndex?: number; ratio?: number }>;
        }
      }
    } catch {
      legacyScrollMap = null;
    }
  }
  return legacyScrollMap && Object.hasOwn(legacyScrollMap, itemId)
    ? normalizeScrollSnapshot(legacyScrollMap[itemId])
    : null;
}

function loadPrefs(): EpubReaderPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<EpubReaderPrefs>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFS;
    return {
      fontSize:
        typeof parsed.fontSize === 'number' && Number.isFinite(parsed.fontSize)
          ? Math.min(24, Math.max(14, Math.round(parsed.fontSize)))
          : DEFAULT_PREFS.fontSize,
      fontFamily:
        parsed.fontFamily === 'sans' || parsed.fontFamily === 'serif'
          ? parsed.fontFamily
          : DEFAULT_PREFS.fontFamily,
      maxWidth:
        parsed.maxWidth === 'narrow' || parsed.maxWidth === 'medium' || parsed.maxWidth === 'wide'
          ? parsed.maxWidth
          : DEFAULT_PREFS.maxWidth,
      surface:
        parsed.surface === 'auto' ||
        parsed.surface === 'paper' ||
        parsed.surface === 'sepia' ||
        parsed.surface === 'dark'
          ? parsed.surface
          : DEFAULT_PREFS.surface,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: EpubReaderPrefs): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignorar errores de almacenamiento local.
  }
}

function loadScrollSnapshot(itemId: string): ScrollSnapshot | null {
  if (!isSafeItemId(itemId)) return null;
  const cached = scrollSnapshotCache.get(itemId);
  if (cached) {
    scrollSnapshotCache.delete(itemId);
    scrollSnapshotCache.set(itemId, cached);
    return cached;
  }

  try {
    const raw = window.localStorage.getItem(`${SCROLL_ITEM_KEY_PREFIX}${itemId}`);
    if (raw) {
      const parsed = normalizeScrollSnapshot(JSON.parse(raw));
      if (parsed) {
        scrollSnapshotCache.set(itemId, parsed);
        while (scrollSnapshotCache.size > MAX_SCROLL_SNAPSHOTS) {
          const oldestKey = scrollSnapshotCache.keys().next().value;
          if (oldestKey === undefined) break;
          scrollSnapshotCache.delete(oldestKey);
        }
        return parsed;
      }
    }
  } catch {
    // Ignorar errores de almacenamiento local.
  }

  const legacy = getLegacyScrollEntry(itemId);
  if (legacy) {
    scrollSnapshotCache.set(itemId, legacy);
    return legacy;
  }
  return null;
}

function saveScrollSnapshot(itemId: string, chapterIndex: number, ratio: number): void {
  if (!isSafeItemId(itemId)) return;
  const clampedRatio = Math.min(1, Math.max(0, Number(ratio.toFixed(4))));
  const existing = scrollSnapshotCache.get(itemId);
  if (existing && existing.chapterIndex === chapterIndex && existing.ratio === clampedRatio) {
    return;
  }

  scrollSnapshotCache.delete(itemId);
  scrollSnapshotCache.set(itemId, { chapterIndex, ratio: clampedRatio });

  while (scrollSnapshotCache.size > MAX_SCROLL_SNAPSHOTS) {
    const oldestKey = scrollSnapshotCache.keys().next().value;
    if (oldestKey === undefined) break;
    scrollSnapshotCache.delete(oldestKey);
  }

  try {
    // Per-book key (~30 bytes) avoids rewriting a 200-book JSON blob on every scroll settle.
    window.localStorage.setItem(
      `${SCROLL_ITEM_KEY_PREFIX}${itemId}`,
      JSON.stringify({ c: chapterIndex, r: clampedRatio }),
    );
  } catch {
    // Ignorar errores de almacenamiento local.
  }
}

function clampChapterIndex(index: number, totalChapters: number): number {
  if (totalChapters <= 0) return 0;
  return Math.min(totalChapters - 1, Math.max(0, Math.floor(index)));
}

function applySearchBlockHighlight(el: HTMLElement | null, active: boolean): void {
  if (!el) return;
  if (active) {
    el.classList.add(...SEARCH_BLOCK_HIGHLIGHT_CLASSES);
  } else {
    el.classList.remove(...SEARCH_BLOCK_HIGHLIGHT_CLASSES);
  }
}

function scrollRangeIntoContainer(container: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  const containerRect = container.getBoundingClientRect();
  const targetTop =
    container.scrollTop + (rect.top - containerRect.top) - container.clientHeight * 0.3;
  container.scrollTo({
    top: Math.max(0, targetTop),
    behavior: 'smooth',
  });
}

function handleProseAuxClick(event: ReactMouseEvent<HTMLElement>) {
  if (event.button !== 1) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest('a');
  if (!anchor) return;
  event.preventDefault();
  if (anchor.dataset.epubExternal === 'true') {
    const href = anchor.getAttribute('href');
    if (href && isSafeHttpUrl(href)) {
      useNavigationStore.getState().requestOpenExternalUrl(href);
    }
  }
}

export function EpubReaderView({
  itemId,
  initialPage,
  initialSearchQuery,
  jumpNonce,
  paneRole = 'primary',
  isFocused = true,
  isVisible = true,
  embedded = false,
  compact = false,
  syncReadingProgress = true,
  onSendSelectionToSplitNote,
  onClose,
}: EpubReaderViewProps) {
  const detailQuery = useItemDetail(itemId);
  const highlightsQuery = useItemHighlights(itemId);
  const bookmarksQuery = useItemBookmarks(itemId);
  const notesCountQuery = useItemNotesCount(itemId);
  const createHighlight = useCreateHighlight();
  const createBookmark = useCreateBookmark();
  const deleteBookmark = useDeleteBookmark();
  const openBookExternally = useOpenBookExternally();

  const epubInstanceId = `${paneRole}:${itemId}`;

  const item = detailQuery.data ?? null;
  const isReadableEpub = Boolean(
    item && item.file_format === 'epub' && isSafeStoredBookPath(item.file_path),
  );
  const highlights = highlightsQuery.data ?? EMPTY_HIGHLIGHTS;
  const bookmarks = bookmarksQuery.data ?? EMPTY_BOOKMARKS;
  const bookNotesCount = notesCountQuery.data ?? 0;

  const [prefs, setPrefs] = useState<EpubReaderPrefs>(loadPrefs);
  const [manifest, setManifest] = useState<EpubBookManifest | null>(null);
  const [loadingManifest, setLoadingManifest] = useState(false);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [chapterIndex, setChapterIndex] = useState<number>(() =>
    Math.max(0, (initialPage ?? (item && item.current_page > 0 ? item.current_page : 1)) - 1),
  );
  const [chapterContent, setChapterContent] = useState<RenderedChapterEntry | null>(null);
  const [leftDrawerTab, setLeftDrawerTab] = useState<ReaderLeftDrawerTab | null>(null);
  const [sidePanelTab, setSidePanelTab] = useState<ReaderSidePanelTab | null>(null);
  const [composerDraft, setComposerDraft] = useState<ReaderHighlightDraft | null>(null);
  const [pendingNoteQuote, setPendingNoteQuote] = useState<ReaderNoteQuoteInsert | null>(null);
  const [selectionPrompt, setSelectionPrompt] = useState<ReaderSelectionPromptState | null>(null);
  const [quickToast, setQuickToast] = useState<{
    message: string;
    action: 'highlights' | 'bookmarks';
  } | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [activeSearchQuery, setActiveSearchQuery] = useState(
    () => initialSearchQuery?.trim() ?? '',
  );
  const [searchMatchTotal, setSearchMatchTotal] = useState(0);
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const proseRef = useRef<HTMLElement | null>(null);
  const matchBlocksRef = useRef<HTMLElement[]>([]);
  const activeMatchBlockRef = useRef<HTMLElement | null>(null);
  const highlightRangeMapRef = useRef<Map<string, Range>>(new Map());
  const activeHighlightIdRef = useRef<string | null>(null);
  activeHighlightIdRef.current = activeHighlightId;
  const lastScrolledChapterRef = useRef<RenderedChapterEntry | null>(null);
  const hasMountedPrefsRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const cancelIdleScrollWriteRef = useRef<(() => void) | null>(null);
  const pendingAnchorRef = useRef<string | null>(null);
  const pendingHighlightJumpRef = useRef<string | null>(null);
  const pendingBookmarkScrollRatioRef = useRef<number | null>(null);
  const pendingInitialScrollRef = useRef<boolean>(true);
  const [initialRestoreDone, setInitialRestoreDone] = useState(false);
  const lastInitialPageKeyRef = useRef<string>(`${initialPage ?? ''}:${jumpNonce ?? 0}`);
  const lastScrollTopRef = useRef<number>(0);
  const lastScrollRatioRef = useRef<number>(0);
  const prevIsVisibleRef = useRef<boolean>(isVisible);
  const scrollTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const activeHighlightTimerRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<{
    itemId: string;
    chapterIndex: number;
    ratio: number;
  } | null>(null);

  const totalChapters = manifest?.chapterCount ?? item?.page_count ?? 0;
  const currentChapterNumber = chapterIndex + 1;

  const { isSavingProgress, flushPendingProgress, toggleFinished } = useReaderProgress({
    item,
    enabled: isReadableEpub && syncReadingProgress,
    ready: Boolean(manifest && initialRestoreDone),
    currentPage: currentChapterNumber,
    pageCount: manifest?.chapterCount ?? 0,
  });

  useEffect(() => {
    if (!hasMountedPrefsRef.current) {
      hasMountedPrefsRef.current = true;
      return;
    }
    savePrefs(prefs);
  }, [prefs]);

  const flushPendingScroll = useCallback(() => {
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
    if (cancelIdleScrollWriteRef.current !== null) {
      cancelIdleScrollWriteRef.current();
      cancelIdleScrollWriteRef.current = null;
    }
    const pending = pendingScrollRef.current;
    if (pending && syncReadingProgress) {
      pendingScrollRef.current = null;
      saveScrollSnapshot(pending.itemId, pending.chapterIndex, pending.ratio);
    } else {
      pendingScrollRef.current = null;
    }
  }, [syncReadingProgress]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (activeHighlightTimerRef.current !== null) {
        window.clearTimeout(activeHighlightTimerRef.current);
      }
      flushPendingScroll();
      clearEpubCssHighlights(epubInstanceId);
    };
  }, [epubInstanceId, flushPendingScroll]);

  const chapterIndexByPath = useMemo(() => {
    const map = new Map<string, number>();
    if (manifest) {
      for (const ch of manifest.chapters) {
        const key = ch.zipPath.replace(/\\/g, '/').toLowerCase();
        if (!map.has(key)) {
          map.set(key, ch.index);
        }
      }
    }
    return map;
  }, [manifest]);

  const chaptersWithRootEntry = useMemo(() => {
    const set = new Set<number>();
    if (manifest) {
      for (const entry of manifest.toc) {
        if (entry.anchorId === null) {
          set.add(entry.chapterIndex);
        }
      }
    }
    return set;
  }, [manifest]);

  // Load EPUB manifest from Rust (without transferring raw ZIP bytes over IPC).
  useEffect(() => {
    const filePath = item?.file_path;
    if (!isReadableEpub || !filePath) {
      setManifest(null);
      setChapterContent(null);
      setBookError(null);
      setLoadingManifest(false);
      return;
    }

    let cancelled = false;
    setInitialRestoreDone(false);
    setLoadingManifest(true);
    setBookError(null);

    void epubOpenBook(filePath)
      .then((loaded) => {
        if (cancelled) return;
        setManifest(loaded);
        setLoadingManifest(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setManifest(null);
        setBookError(err instanceof Error ? err.message : 'No se pudo abrir el archivo EPUB.');
        setLoadingManifest(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isReadableEpub, item?.file_path]);

  // Restore initial chapter once manifest + library record arrive.
  useEffect(() => {
    if (!manifest || !item || initialRestoreDone) return;
    const targetPage = initialPage ?? (item.current_page > 0 ? item.current_page : 1);
    const clampedIndex = clampChapterIndex(targetPage - 1, manifest.chapterCount);
    setChapterIndex(clampedIndex);
    lastInitialPageKeyRef.current = `${initialPage ?? ''}:${jumpNonce ?? 0}`;
    setInitialRestoreDone(true);
    pendingInitialScrollRef.current = syncReadingProgress && initialPage === undefined;
  }, [manifest, item, initialPage, initialRestoreDone, jumpNonce, syncReadingProgress]);

  useEffect(() => {
    const key = `${initialPage ?? ''}:${jumpNonce ?? 0}`;
    if (
      !initialRestoreDone ||
      !manifest ||
      initialPage === undefined ||
      key === lastInitialPageKeyRef.current
    ) {
      return;
    }
    lastInitialPageKeyRef.current = key;
    pendingInitialScrollRef.current = false;
    pendingAnchorRef.current = null;
    pendingBookmarkScrollRatioRef.current = null;
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
    pendingScrollRef.current = null;
    setChapterIndex(clampChapterIndex(initialPage - 1, manifest.chapterCount));
  }, [initialRestoreDone, manifest, initialPage, jumpNonce]);

  const fetchAndSanitizeChapter = useCallback(
    async (filePath: string, targetIndex: number): Promise<RenderedChapterEntry> => {
      const cached = getCachedEpubChapter(filePath, targetIndex);
      if (cached) {
        return {
          chapterIndex: targetIndex,
          version: cached.version,
          title: cached.payload.title,
          html: cached.sanitizedHtml,
        };
      }

      const payload = await epubGetChapter(filePath, targetIndex);
      const doc = parseChapterDocument(payload.rawMarkup);
      const headings = extractChapterHeadings(doc);
      const html = sanitizeChapterMarkupToHtml(doc, payload.zipPath, (imgZip) =>
        buildEpubAssetUrl(filePath, imgZip),
      );
      const stored = setCachedEpubChapter(filePath, targetIndex, payload, html, headings);
      return {
        chapterIndex: targetIndex,
        version: stored.version,
        title: stored.payload.title,
        html: stored.sanitizedHtml,
      };
    },
    [],
  );

  // Stream the active chapter from module-level LRU cache, deferring ±1 prefetch to idle time.
  useEffect(() => {
    const filePath = item?.file_path;
    if (!manifest || !filePath || !initialRestoreDone) {
      return;
    }

    let cancelled = false;
    let cancelPrefetch: (() => void) | null = null;
    const cached = getCachedEpubChapter(filePath, chapterIndex);
    if (cached) {
      setChapterContent({
        chapterIndex,
        version: cached.version,
        title: cached.payload.title,
        html: cached.sanitizedHtml,
      });
      setBookError(null);
      setLoadingChapter(false);
    } else {
      setLoadingChapter(true);
    }

    const scheduleAdjacentPrefetch = () => {
      cancelPrefetch = scheduleIdleWork(() => {
        if (cancelled) return;
        const candidates = [chapterIndex + 1, chapterIndex - 1];
        for (const adjIdx of candidates) {
          if (
            adjIdx >= 0 &&
            adjIdx < manifest.chapterCount &&
            !getCachedEpubChapter(filePath, adjIdx)
          ) {
            void fetchAndSanitizeChapter(filePath, adjIdx).catch(() => {});
          }
        }
      }, PREFETCH_FALLBACK_DELAY_MS);
    };

    if (cached) {
      scheduleAdjacentPrefetch();
    } else {
      void fetchAndSanitizeChapter(filePath, chapterIndex)
        .then((rendered) => {
          if (cancelled) return;
          setChapterContent(rendered);
          setBookError(null);
          setLoadingChapter(false);
          scheduleAdjacentPrefetch();
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setBookError(
            err instanceof Error ? err.message : 'No se pudo leer el capítulo solicitado.',
          );
          setLoadingChapter(false);
        });
    }

    return () => {
      cancelled = true;
      cancelPrefetch?.();
    };
  }, [chapterIndex, fetchAndSanitizeChapter, initialRestoreDone, item?.file_path, manifest]);

  useEffect(() => {
    setActiveSearchQuery(initialSearchQuery?.trim() ?? '');
  }, [initialSearchQuery, jumpNonce]);

  // Restore scrollTop after Chromium tears down the layout box of hidden keep-alive tabs (`display: none`).
  useLayoutEffect(() => {
    const wasVisible = prevIsVisibleRef.current;
    prevIsVisibleRef.current = isVisible;
    if (!isVisible || wasVisible) return;

    const restore = () => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      if (maxScroll <= 0) return;
      const target =
        lastScrollRatioRef.current > 0
          ? Math.round(maxScroll * lastScrollRatioRef.current)
          : Math.min(maxScroll, lastScrollTopRef.current);
      if (target > 0) {
        container.scrollTop = target;
      }
    };

    const container = scrollContainerRef.current;
    if (container && container.scrollHeight > container.clientHeight) {
      restore();
      return;
    }
    const raf = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(raf);
  }, [isVisible]);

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

  // Paint persisted CSS highlights once per (proseEl, chapterVersion) in O(N + H).
  // Intentionally decoupled from activeHighlightId and scrollTop.
  useLayoutEffect(() => {
    const proseEl = proseRef.current;
    if (!proseEl || !chapterContent || chapterContent.chapterIndex !== chapterIndex) {
      return;
    }

    highlightRangeMapRef.current = paintEpubHighlights(
      proseEl,
      currentChapterNumber,
      highlights,
      activeHighlightIdRef.current,
      epubInstanceId,
      chapterContent.version,
    );
  }, [chapterContent, chapterIndex, currentChapterNumber, epubInstanceId, highlights]);

  // Flash active highlight using cached Range map without re-walking the DOM or touching scrollTop.
  useEffect(() => {
    const activeRange = activeHighlightId
      ? (highlightRangeMapRef.current.get(activeHighlightId) ?? null)
      : null;
    setEpubActiveHighlight(activeRange, epubInstanceId);
  }, [activeHighlightId, epubInstanceId]);

  // Restore scroll/anchor/search/highlight jump strictly when chapterContent matches chapterIndex
  // (never consuming pending jumps on stale previous-chapter DOM or resetting scrollTop on highlights).
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const proseEl = proseRef.current;
    if (!container || !proseEl || !chapterContent || chapterContent.chapterIndex !== chapterIndex) {
      return;
    }

    const isNewChapter = lastScrolledChapterRef.current !== chapterContent;
    lastScrolledChapterRef.current = chapterContent;

    applySearchBlockHighlight(activeMatchBlockRef.current, false);
    activeMatchBlockRef.current = null;
    matchBlocksRef.current = [];
    setSearchMatchTotal(0);
    setSearchMatchIndex(0);

    const bookmarkRatio = pendingBookmarkScrollRatioRef.current;
    if (bookmarkRatio !== null) {
      pendingBookmarkScrollRatioRef.current = null;
      pendingInitialScrollRef.current = false;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const nextTop = Math.round(maxScroll * bookmarkRatio);
      container.scrollTop = nextTop;
      lastScrollTopRef.current = nextTop;
      lastScrollRatioRef.current = bookmarkRatio;
      return;
    }

    const jumpHlId = pendingHighlightJumpRef.current;
    if (jumpHlId) {
      pendingHighlightJumpRef.current = null;
      pendingInitialScrollRef.current = false;
      const targetRange = highlightRangeMapRef.current.get(jumpHlId);
      if (targetRange) {
        scrollRangeIntoContainer(container, targetRange);
        return;
      }
    }

    const anchorId = pendingAnchorRef.current;
    if (anchorId) {
      pendingAnchorRef.current = null;
      pendingInitialScrollRef.current = false;
      const escaped = escapeCssAttributeValue(anchorId);
      const targetEl = proseEl.querySelector(`[data-epub-id="${escaped}"]`);
      if (targetEl instanceof HTMLElement) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }

    if (pendingInitialScrollRef.current) {
      pendingInitialScrollRef.current = false;
      const saved = loadScrollSnapshot(itemId);
      if (saved && saved.chapterIndex === chapterIndex && saved.ratio > 0) {
        const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTop = Math.round(maxScroll * saved.ratio);
        return;
      }
    }

    const tokens = activeSearchQuery ? extractSearchTokens(activeSearchQuery) : [];
    if (tokens.length > 0) {
      const candidateBlocks = new Set<HTMLElement>();
      const walker = document.createTreeWalker(proseEl, NodeFilter.SHOW_TEXT);
      while (true) {
        const node = walker.nextNode();
        if (node === null) break;
        const rawText = node.textContent;
        if (!rawText || !rawText.trim()) continue;
        const parentEl = node.parentElement;
        if (!parentEl) continue;
        const block =
          (parentEl.closest(
            'p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, dd, dt, td, div',
          ) as HTMLElement | null) ?? parentEl;
        candidateBlocks.add(block);
      }

      const allTokenMatches: HTMLElement[] = [];
      const anyTokenMatches: HTMLElement[] = [];
      for (const block of candidateBlocks) {
        const normText = (block.textContent ?? '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        if (!normText) continue;
        if (tokens.every((t) => normText.includes(t))) {
          allTokenMatches.push(block);
        } else if (tokens.some((t) => normText.includes(t))) {
          anyTokenMatches.push(block);
        }
      }

      const resolved = allTokenMatches.length > 0 ? allTokenMatches : anyTokenMatches;
      if (resolved.length > 0) {
        matchBlocksRef.current = resolved;
        setSearchMatchTotal(resolved.length);
        setSearchMatchIndex(0);
        const first = resolved[0]!;
        activeMatchBlockRef.current = first;
        applySearchBlockHighlight(first, true);
        first.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }

    if (isNewChapter) {
      container.scrollTop = 0;
    }
  }, [chapterContent, chapterIndex, itemId, activeSearchQuery]);

  const jumpToSearchMatch = useCallback((delta: number) => {
    const blocks = matchBlocksRef.current;
    if (blocks.length === 0) return;
    setSearchMatchIndex((prev) => {
      const next = (prev + delta + blocks.length) % blocks.length;
      applySearchBlockHighlight(activeMatchBlockRef.current, false);
      const target = blocks[next] ?? null;
      activeMatchBlockRef.current = target;
      applySearchBlockHighlight(target, true);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return next;
    });
  }, []);

  const clearSearchMatchBanner = useCallback(() => {
    applySearchBlockHighlight(activeMatchBlockRef.current, false);
    activeMatchBlockRef.current = null;
    matchBlocksRef.current = [];
    setSearchMatchTotal(0);
    setSearchMatchIndex(0);
    setActiveSearchQuery('');
  }, []);

  const handleClose = useCallback(() => {
    flushPendingScroll();
    flushPendingProgress();
    onClose();
  }, [flushPendingProgress, flushPendingScroll, onClose]);

  const navigateToChapter = useCallback(
    (nextIndex: number, anchorId: string | null = null) => {
      if (!manifest) return;
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
      pendingScrollRef.current = null;
      const clamped = clampChapterIndex(nextIndex, manifest.chapterCount);
      if (clamped === chapterIndex) {
        pendingAnchorRef.current = null;
        pendingInitialScrollRef.current = false;
        setSelectionPrompt(null);
        window.getSelection()?.removeAllRanges();
        if (anchorId && proseRef.current) {
          const escaped = escapeCssAttributeValue(anchorId);
          const targetEl = proseRef.current.querySelector(`[data-epub-id="${escaped}"]`);
          if (targetEl instanceof HTMLElement) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
          }
        }
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      pendingAnchorRef.current = anchorId;
      pendingInitialScrollRef.current = false;
      setSelectionPrompt(null);
      window.getSelection()?.removeAllRanges();
      setChapterIndex(clamped);
    },
    [chapterIndex, manifest],
  );

  const handleJumpToHighlight = useCallback(
    (entry: Highlight) => {
      const parsed = parseEpubHighlightAnchor(entry.location_cfi);
      const targetChapter = parsed?.chapter ?? entry.page_number ?? currentChapterNumber;
      const targetIndex = clampChapterIndex(targetChapter - 1, Math.max(1, totalChapters));
      flashHighlight(entry.id);

      if (targetIndex === chapterIndex && scrollContainerRef.current) {
        const range = highlightRangeMapRef.current.get(entry.id);
        if (range) {
          scrollRangeIntoContainer(scrollContainerRef.current, range);
        }
        return;
      }

      pendingHighlightJumpRef.current = entry.id;
      navigateToChapter(targetIndex);
    },
    [chapterIndex, currentChapterNumber, flashHighlight, navigateToChapter, totalChapters],
  );

  const getCurrentScrollCfi = useCallback((): string | null => {
    const container = scrollContainerRef.current;
    if (!container) return null;
    const maxScroll = container.scrollHeight - container.clientHeight;
    const ratio = maxScroll > 0 ? container.scrollTop / maxScroll : 0;
    return serializeEpubBookmarkScrollRatio(ratio);
  }, []);

  const handleJumpToBookmark = useCallback(
    (entry: Bookmark) => {
      const targetIndex = clampChapterIndex(entry.page_number - 1, Math.max(1, totalChapters));
      const scrollRatio = parseEpubBookmarkScrollRatio(entry.location_cfi);
      if (targetIndex === chapterIndex && scrollContainerRef.current) {
        const container = scrollContainerRef.current;
        const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTo({
          top: scrollRatio !== null ? Math.round(maxScroll * scrollRatio) : 0,
          behavior: 'smooth',
        });
        return;
      }
      pendingBookmarkScrollRatioRef.current = scrollRatio;
      navigateToChapter(targetIndex);
    },
    [chapterIndex, navigateToChapter, totalChapters],
  );

  const handleDismissSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSelectionPrompt(null);
  }, []);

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

  const currentChapterBookmarks = useMemo(
    () => bookmarks.filter((entry) => entry.page_number === currentChapterNumber),
    [bookmarks, currentChapterNumber],
  );
  const isCurrentChapterBookmarked = currentChapterBookmarks.length > 0;
  const defaultBookmarkTitle = chapterContent?.title?.trim() || `Capítulo ${currentChapterNumber}`;

  const handleToggleBookmark = useCallback(async () => {
    if (!manifest || !item) return;
    if (currentChapterBookmarks.length === 0) {
      try {
        await createBookmark.mutateAsync({
          item_id: item.id,
          page_number: currentChapterNumber,
          location_cfi: getCurrentScrollCfi(),
          title: defaultBookmarkTitle,
        });
        showToastMessage(`Marcador guardado (cap. ${currentChapterNumber})`, 'bookmarks');
      } catch (err) {
        showToastMessage(
          err instanceof Error ? err.message : 'No se pudo guardar el marcador.',
          'bookmarks',
        );
      }
      return;
    }

    if (currentChapterBookmarks.length === 1) {
      const target = currentChapterBookmarks[0]!;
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
    currentChapterBookmarks,
    currentChapterNumber,
    defaultBookmarkTitle,
    deleteBookmark,
    getCurrentScrollCfi,
    item,
    manifest,
    showToastMessage,
  ]);

  // Keyboard shortcuts scoped to focused pane.
  useEffect(() => {
    if (!isFocused) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (useNavigationStore.getState().commandPaletteOpen) return;
      if (hasOpenModalDialog() || isEditableTarget(event.target)) {
        return;
      }

      if (event.key === 'Escape') {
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
        return;
      }
      if (lower === 'n') {
        event.preventDefault();
        setSidePanelTab((prev) => (prev === 'notes' ? null : 'notes'));
        return;
      }
      if (lower === 't') {
        event.preventDefault();
        setLeftDrawerTab((prev) => (prev === 'toc' ? null : 'toc'));
        return;
      }
      if (lower === 'b' && event.shiftKey) {
        event.preventDefault();
        setLeftDrawerTab((prev) => (prev === 'bookmarks' ? null : 'bookmarks'));
        return;
      }
      if (lower === 'b') {
        event.preventDefault();
        void handleToggleBookmark();
        return;
      }

      const hasSelection = Boolean(window.getSelection()?.toString().trim());
      if (hasSelection) return;

      if (event.key === 'ArrowLeft' && chapterIndex > 0) {
        event.preventDefault();
        navigateToChapter(chapterIndex - 1);
      } else if (
        event.key === 'ArrowRight' &&
        totalChapters > 0 &&
        chapterIndex < totalChapters - 1
      ) {
        event.preventDefault();
        navigateToChapter(chapterIndex + 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    chapterIndex,
    embedded,
    handleClose,
    handleDismissSelection,
    handleToggleBookmark,
    isFocused,
    leftDrawerTab,
    navigateToChapter,
    selectionPrompt,
    sidePanelTab,
    totalChapters,
  ]);

  function handleProseMouseUp() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionPrompt(null);
      return;
    }

    const proseEl = proseRef.current;
    if (!proseEl || !selection.anchorNode || !proseEl.contains(selection.anchorNode)) {
      return;
    }

    const normalized = selection.toString().replace(/\s+/g, ' ').trim();
    if (normalized.length < 3) {
      setSelectionPrompt(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const locationCfi =
      captureEpubSelectionAnchor(proseEl, range, currentChapterNumber, chapterContent?.version) ??
      `chapter:${currentChapterNumber}`;

    setSelectionPrompt({
      quote: normalized,
      pageNumber: currentChapterNumber,
      locationCfi,
    });
  }

  function handleProseClick(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a');
    if (!anchor) return;

    event.preventDefault();

    if (anchor.dataset.epubExternal === 'true') {
      const href = anchor.getAttribute('href');
      if (href && isSafeHttpUrl(href)) {
        useNavigationStore.getState().requestOpenExternalUrl(href);
      }
      return;
    }

    const targetPath = anchor.dataset.epubPath;
    if (targetPath) {
      const targetIndex = chapterIndexByPath.get(targetPath.replace(/\\/g, '/').toLowerCase());
      if (targetIndex !== undefined) {
        navigateToChapter(targetIndex, anchor.dataset.epubHash ?? null);
      }
    }
  }

  function handleReaderScroll() {
    if (!isVisible || !manifest) return;
    if (scrollRafRef.current !== null) return;

    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = scrollContainerRef.current;
      if (!container || !isVisible) return;
      const maxScroll = container.scrollHeight - container.clientHeight;
      if (maxScroll <= 0) return;
      const ratio = container.scrollTop / maxScroll;
      lastScrollTopRef.current = container.scrollTop;
      lastScrollRatioRef.current = ratio;

      if (!syncReadingProgress) return;
      pendingScrollRef.current = { itemId, chapterIndex, ratio };

      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
      }
      if (cancelIdleScrollWriteRef.current !== null) {
        cancelIdleScrollWriteRef.current();
        cancelIdleScrollWriteRef.current = null;
      }
      scrollTimerRef.current = window.setTimeout(() => {
        scrollTimerRef.current = null;
        cancelIdleScrollWriteRef.current = scheduleIdleWork(() => {
          cancelIdleScrollWriteRef.current = null;
          const pending = pendingScrollRef.current;
          if (pending) {
            pendingScrollRef.current = null;
            saveScrollSnapshot(pending.itemId, pending.chapterIndex, pending.ratio);
          }
        }, SCROLL_IDLE_WRITE_FALLBACK_MS);
      }, 250);
    });
  }

  const handleQuickHighlight = useCallback(
    async (prompt: ReaderSelectionPromptState, color: HighlightColor) => {
      if (!item) return;
      setSelectionPrompt(null);
      window.getSelection()?.removeAllRanges();

      try {
        await createHighlight.mutateAsync({
          item_id: item.id,
          quote_text: prompt.quote,
          color,
          page_number: prompt.pageNumber,
          location_cfi: prompt.locationCfi ?? `chapter:${prompt.pageNumber}`,
        });
        showToastMessage('Subrayado guardado en Highlights');
      } catch (err) {
        showToastMessage(err instanceof Error ? err.message : 'No se pudo guardar el subrayado.');
      }
    },
    [createHighlight, item, showToastMessage],
  );

  const handleHighlightWithNote = useCallback(
    (prompt: ReaderSelectionPromptState, color: HighlightColor) => {
      setSelectionPrompt(null);
      window.getSelection()?.removeAllRanges();
      setComposerDraft({
        id: createHighlightDraftId(),
        quote_text: prompt.quote,
        color,
        page_number: prompt.pageNumber,
        location_cfi: prompt.locationCfi ?? `chapter:${prompt.pageNumber}`,
      });
      setSidePanelTab('highlights');
    },
    [],
  );

  const handleSendSelectionToNote = useCallback(
    (prompt: ReaderSelectionPromptState) => {
      setSelectionPrompt(null);
      window.getSelection()?.removeAllRanges();
      if (item && onSendSelectionToSplitNote?.(prompt, 'cap.', item.title)) {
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
    [item, onSendSelectionToSplitNote, showToastMessage],
  );

  const tocContent = useMemo(() => {
    if (leftDrawerTab !== 'toc' || !manifest) return null;
    return (
      <ul className="space-y-0.5 p-2">
        {manifest.toc.map((entry) => {
          const isActive =
            entry.chapterIndex === chapterIndex &&
            (manifest.chapterCount > 1
              ? entry.anchorId === null || !chaptersWithRootEntry.has(entry.chapterIndex)
              : entry.anchorId === null);
          return (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => navigateToChapter(entry.chapterIndex, entry.anchorId)}
                style={{
                  paddingLeft: `${10 + Math.min(3, entry.depth) * 14}px`,
                }}
                className={cn(
                  'w-full truncate rounded-md py-1.5 pr-2.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'bg-sidebar-accent font-medium text-accent-brand'
                    : 'text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
                )}
              >
                {entry.label}
              </button>
            </li>
          );
        })}
      </ul>
    );
  }, [chapterIndex, chaptersWithRootEntry, leftDrawerTab, manifest, navigateToChapter]);

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full w-full flex-col bg-background">
        <div className="flex h-11 items-center justify-between border-b border-border bg-sidebar px-4">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-6 w-28" />
        </div>
        <div className="flex flex-1 items-center justify-center p-8">
          <Skeleton className="h-[74%] w-[680px] max-w-full rounded-md" />
        </div>
      </div>
    );
  }

  if (!item || !isReadableEpub) {
    return (
      <div className="flex h-full w-full flex-col bg-background">
        {!embedded ? (
          <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
            <Button type="button" variant="ghost" size="xs" onClick={handleClose}>
              <ArrowLeft className="size-3.5" />
              Volver a la biblioteca
            </Button>
          </header>
        ) : null}
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<BookOpen className="size-5" />}
            title={!item ? 'No se encontró el recurso' : 'Elemento sin archivo EPUB local'}
            description={
              !item
                ? 'Es posible que el elemento haya sido eliminado de tu biblioteca.'
                : 'Importa un archivo EPUB real para leerlo en el visor integrado.'
            }
            actions={
              !embedded ? (
                <Button type="button" size="sm" onClick={handleClose}>
                  <ArrowLeft className="size-4" />
                  Volver a la biblioteca
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  const hasSourceUrl = Boolean(item.source_url && isSafeHttpUrl(item.source_url));

  const headerControls = (
    <div className="flex items-center gap-1.5">
      {hasSourceUrl && item.source_url ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          title="Abrir artículo original en el navegador"
          onClick={() =>
            useNavigationStore.getState().requestOpenExternalUrl(item.source_url ?? '')
          }
          className="gap-1.5"
        >
          <Globe className="size-3.5" />
          {!compact ? <span className="hidden lg:inline">Original</span> : null}
        </Button>
      ) : null}

      <Button
        type="button"
        variant={leftDrawerTab !== null ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={leftDrawerTab !== null}
        title="Índice y marcadores (T / Shift+B)"
        onClick={() => setLeftDrawerTab((prev) => (prev !== null ? null : 'toc'))}
        className="gap-1.5"
      >
        <List className="size-3.5" />
        {!compact ? <span className="hidden sm:inline">Índice</span> : null}
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            title="Ajustes de tipografía"
            className="gap-1.5"
          >
            <Type className="size-3.5" />
            <span className="hidden lg:inline">Tipografía</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
            Tamaño de texto
          </DropdownMenuLabel>
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="flex items-center justify-between px-2 py-1.5"
          >
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label="Reducir tamaño de texto"
              disabled={prefs.fontSize <= 14}
              onClick={() =>
                setPrefs((p) => ({
                  ...p,
                  fontSize: Math.max(14, p.fontSize - 1),
                }))
              }
            >
              <Minus className="size-3" />
            </Button>
            <span className="font-mono text-xs tabular-nums text-foreground">
              {prefs.fontSize} px
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label="Aumentar tamaño de texto"
              disabled={prefs.fontSize >= 24}
              onClick={() =>
                setPrefs((p) => ({
                  ...p,
                  fontSize: Math.min(24, p.fontSize + 1),
                }))
              }
            >
              <Plus className="size-3" />
            </Button>
          </div>

          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
            Fuente
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={prefs.fontFamily}
            onValueChange={(value) =>
              setPrefs((p) => ({ ...p, fontFamily: value as EpubFontFamily }))
            }
          >
            <DropdownMenuRadioItem value="serif" className="text-xs">
              Editorial (Newsreader)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="sans" className="text-xs">
              Moderna (Geist Sans)
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>

          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
            Ancho de columna
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={prefs.maxWidth}
            onValueChange={(value) => setPrefs((p) => ({ ...p, maxWidth: value as EpubMaxWidth }))}
          >
            <DropdownMenuRadioItem value="narrow" className="text-xs">
              Estrecho (600px)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="medium" className="text-xs">
              Medio (720px)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="wide" className="text-xs">
              Ancho (860px)
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>

          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
            Fondo de lectura
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={prefs.surface}
            onValueChange={(value) => setPrefs((p) => ({ ...p, surface: value as EpubSurface }))}
          >
            {(['auto', 'paper', 'sepia', 'dark'] as const).map((mode) => (
              <DropdownMenuRadioItem key={mode} value={mode} className="text-xs">
                {SURFACE_LABELS[mode]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const leftDrawer =
    leftDrawerTab && manifest ? (
      <ReaderNavigationDrawer
        activeTab={leftDrawerTab}
        onTabChange={setLeftDrawerTab}
        tocCount={manifest.chapterCount}
        tocContent={tocContent}
        itemId={item.id}
        currentPage={currentChapterNumber}
        unitLabel="cap."
        bookmarks={bookmarks}
        defaultBookmarkTitle={defaultBookmarkTitle}
        getCurrentLocationCfi={getCurrentScrollCfi}
        onJumpToBookmark={handleJumpToBookmark}
        onClose={() => setLeftDrawerTab(null)}
        compact={compact}
      />
    ) : null;

  return (
    <ReaderShell
      item={item}
      unitLabel="cap."
      currentPage={currentChapterNumber}
      totalPages={totalChapters}
      headerControls={headerControls}
      leftDrawer={leftDrawer}
      sidePanelTab={sidePanelTab}
      onSidePanelTabChange={setSidePanelTab}
      highlights={highlights}
      notesCount={bookNotesCount}
      draft={composerDraft}
      onDraftChange={setComposerDraft}
      onJumpToPage={(pageNumber) => navigateToChapter(pageNumber - 1)}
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
      externalActionLabel="Abrir EPUB en aplicación externa"
      onClose={handleClose}
      embedded={embedded}
      compact={compact}
      isCurrentPageBookmarked={isCurrentChapterBookmarked}
      bookmarksCount={bookmarks.length}
      onToggleBookmark={() => void handleToggleBookmark()}
    >
      {loadingManifest || (loadingChapter && !chapterContent) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-background p-8">
          <Skeleton className="h-[72%] w-[680px] max-w-full rounded-md" />
          <p className="font-mono text-xs text-muted-foreground">Cargando EPUB local...</p>
        </div>
      ) : bookError ? (
        <div className="flex flex-1 items-center justify-center bg-background p-6">
          <EmptyState
            icon={<BookOpen className="size-5" />}
            title="No se pudo leer el archivo EPUB"
            description={bookError}
            actions={
              <>
                {!embedded ? (
                  <Button type="button" size="sm" onClick={handleClose}>
                    Volver
                  </Button>
                ) : null}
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
      ) : manifest && chapterContent ? (
        <>
          {activeSearchQuery ? (
            <div
              role="status"
              aria-live="polite"
              className="absolute top-3 right-4 z-30 flex items-center gap-1.5 rounded-full border border-border bg-popover/95 px-3 py-1 text-xs text-foreground shadow-lg backdrop-blur-md"
            >
              <TextSearch className="size-3.5 shrink-0 text-accent-brand" />
              <span className="max-w-[180px] truncate font-medium">«{activeSearchQuery}»</span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {searchMatchTotal > 0
                  ? `${searchMatchIndex + 1}/${searchMatchTotal}`
                  : 'cap. actual'}
              </span>
              {searchMatchTotal > 1 ? (
                <>
                  <button
                    type="button"
                    aria-label="Coincidencia anterior"
                    onClick={() => jumpToSearchMatch(-1)}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <ChevronUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Siguiente coincidencia"
                    onClick={() => jumpToSearchMatch(1)}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <ChevronDown className="size-3.5" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                aria-label="Cerrar indicador de búsqueda"
                onClick={clearSearchMatchBanner}
                className="ml-0.5 rounded-full p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </div>
          ) : null}

          <div
            ref={scrollContainerRef}
            onScroll={handleReaderScroll}
            className={cn(
              'scrollbar-subtle min-h-0 flex-1 overflow-y-auto transition-colors duration-200',
              SURFACE_CLASS[prefs.surface],
            )}
          >
            <div className={cn('mx-auto w-full px-6 py-10 sm:px-10', WIDTH_CLASS[prefs.maxWidth])}>
              <div className="mb-6 flex items-center justify-between border-b border-current/10 pb-3 text-[11px] opacity-60">
                <span className="truncate font-medium">{chapterContent.title}</span>
                <span className="shrink-0 font-mono tabular-nums">
                  Capítulo {currentChapterNumber} de {manifest.chapterCount}
                </span>
              </div>

              {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- Event delegation for sanitized EPUB prose links; native anchors handle keyboard activation. */}
              <article
                ref={proseRef}
                onMouseUp={handleProseMouseUp}
                onClick={handleProseClick}
                onAuxClick={handleProseAuxClick}
                className={cn(
                  'epub-prose [contain:layout_style_paint] selection:bg-accent-brand/25',
                  prefs.fontFamily === 'serif' ? 'font-serif' : 'font-sans',
                )}
                style={{ fontSize: `${prefs.fontSize}px` }}
                // HTML reconstruido con lista blanca estricta en epubSanitizer.ts.
                dangerouslySetInnerHTML={{ __html: chapterContent.html }}
              />

              {manifest.chapterCount > 1 ? (
                <footer className="mt-14 flex items-center justify-between border-t border-current/15 pt-6">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={chapterIndex <= 0}
                    onClick={() => navigateToChapter(chapterIndex - 1)}
                    className="gap-1.5"
                  >
                    <ChevronLeft className="size-4" />
                    <span>Capítulo anterior</span>
                  </Button>

                  <span className="font-mono text-xs tabular-nums opacity-65">
                    cap. {currentChapterNumber} / {manifest.chapterCount}
                  </span>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={chapterIndex >= manifest.chapterCount - 1}
                    onClick={() => navigateToChapter(chapterIndex + 1)}
                    className="gap-1.5"
                  >
                    <span>Siguiente capítulo</span>
                    <ChevronRight className="size-4" />
                  </Button>
                </footer>
              ) : (
                <footer className="mt-14 flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-5 text-xs opacity-70">
                  <span>Fin del artículo</span>
                  {hasSourceUrl && item.source_url ? (
                    <button
                      type="button"
                      onClick={() =>
                        useNavigationStore.getState().requestOpenExternalUrl(item.source_url ?? '')
                      }
                      className="inline-flex items-center gap-1 font-medium text-accent-brand hover:underline"
                    >
                      <Globe className="size-3" />
                      <span>Ver página original</span>
                      <ExternalLink className="size-2.5" />
                    </button>
                  ) : null}
                </footer>
              )}
            </div>
          </div>
        </>
      ) : null}
    </ReaderShell>
  );
}
