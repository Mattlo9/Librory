import type { LocalEngine } from '@embedpdf/engine';
import { isSafeStoredBookPath } from '@/lib/validation';
import {
  indexEpubBook,
  listUnindexedLocalBooks,
  replaceBookContentIndex,
} from '@/services/bookContentRepository';
import { readStoredFileBytes } from '@/services/fileService';
import type { ExtractPdfTextOptions } from '@/services/pdfProcessor';
import type {
  BookContentSectionInput,
  BookIndexState,
  LibraryItem,
  UnindexedBookCandidate,
} from '@/types/domain';

export interface IndexingProgressSnapshot {
  isRunning: boolean;
  isPaused: boolean;
  pausedForReader: boolean;
  currentItemId: string | null;
  currentItemTitle: string;
  currentUnit: number;
  totalUnits: number;
  completedInBatch: number;
  totalInBatch: number;
  queuedCount: number;
  failedInBatch: number;
  lastCompletedAt: number | null;
  lastError: string | null;
  noticeDismissed: boolean;
}

const MAX_INDEX_FILE_BYTES = 128 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 150;

type IndexedListener = (itemId: string, status: BookIndexState) => void;

export interface IndexingServiceDeps {
  listUnindexedLocalBooks: typeof listUnindexedLocalBooks;
  replaceBookContentIndex: typeof replaceBookContentIndex;
  indexEpubBook: typeof indexEpubBook;
  readStoredFileBytes: typeof readStoredFileBytes;
  extractPdfTextSections?: (
    bytes: Uint8Array,
    options?: ExtractPdfTextOptions,
  ) => Promise<BookContentSectionInput[]>;
}

const defaultDeps: IndexingServiceDeps = {
  listUnindexedLocalBooks,
  replaceBookContentIndex,
  indexEpubBook,
  readStoredFileBytes,
};

let activeDeps: IndexingServiceDeps = defaultDeps;

export function __setIndexingDepsForTest(overrides: Partial<IndexingServiceDeps> | null): void {
  activeDeps = overrides ? { ...defaultDeps, ...overrides } : defaultDeps;
}

const epubQueue: UnindexedBookCandidate[] = [];
const pdfQueue: UnindexedBookCandidate[] = [];
const queuedIds = new Set<string>();
const indexedListeners = new Set<IndexedListener>();
const snapshotListeners = new Set<(snapshot: IndexingProgressSnapshot) => void>();
const resumeWaiters: Array<() => void> = [];

let snapshot: IndexingProgressSnapshot = {
  isRunning: false,
  isPaused: false,
  pausedForReader: false,
  currentItemId: null,
  currentItemTitle: '',
  currentUnit: 0,
  totalUnits: 0,
  completedInBatch: 0,
  totalInBatch: 0,
  queuedCount: 0,
  failedInBatch: 0,
  lastCompletedAt: null,
  lastError: null,
  noticeDismissed: false,
};

let epubWorkerPromise: Promise<void> | null = null;
let pdfWorkerPromise: Promise<void> | null = null;
let epubWorkerGeneration = -1;
let pdfWorkerGeneration = -1;
let activeEpubLoopToken: object | null = null;
let activePdfLoopToken: object | null = null;
let currentEpubAbortController: AbortController | null = null;
let currentPdfAbortController: AbortController | null = null;
let activeEpubItem: UnindexedBookCandidate | null = null;
let activePdfItem: UnindexedBookCandidate | null = null;
let runGeneration = 0;
let completedInBatch = 0;
let totalInBatch = 0;
let failedInBatch = 0;

export function getIndexingSnapshot(): IndexingProgressSnapshot {
  return snapshot;
}

export function subscribeIndexingState(
  listener: (next: IndexingProgressSnapshot) => void,
): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

function updateSnapshot(patch: Partial<IndexingProgressSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of snapshotListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignorar errores en suscriptores de UI.
    }
  }
}

export function dismissIndexingNotice(): void {
  if (!snapshot.noticeDismissed) {
    updateSnapshot({ noticeDismissed: true });
  }
}

function flushResumeWaiters(): void {
  while (resumeWaiters.length > 0) {
    const resolve = resumeWaiters.shift();
    resolve?.();
  }
}

function notifyItemIndexed(itemId: string, status: BookIndexState): void {
  for (const listener of indexedListeners) {
    try {
      listener(itemId, status);
    } catch {
      // Ignorar errores en listeners de UI.
    }
  }
}

function isCurrentGeneration(myGeneration: number): boolean {
  return myGeneration === runGeneration;
}

async function waitWhilePaused(myGeneration: number): Promise<boolean> {
  while (isCurrentGeneration(myGeneration)) {
    if (!snapshot.isPaused && !snapshot.pausedForReader) {
      return true;
    }
    await new Promise<void>((resolve) => {
      resumeWaiters.push(resolve);
    });
  }
  return false;
}

function totalQueuedCount(): number {
  return epubQueue.length + pdfQueue.length;
}

function isAnyCurrentLaneActive(): boolean {
  return (
    (activeEpubLoopToken !== null && epubWorkerGeneration === runGeneration) ||
    (activePdfLoopToken !== null && pdfWorkerGeneration === runGeneration)
  );
}

function syncStoreProgress(patch: Partial<IndexingProgressSnapshot>): void {
  updateSnapshot({
    queuedCount: totalQueuedCount(),
    completedInBatch,
    totalInBatch,
    failedInBatch,
    ...patch,
  });
}

function getActiveItemPatch(): Partial<IndexingProgressSnapshot> {
  if (activePdfItem) {
    return {
      currentItemId: activePdfItem.id,
      currentItemTitle: activePdfItem.title,
    };
  }
  if (activeEpubItem) {
    return {
      currentItemId: activeEpubItem.id,
      currentItemTitle: activeEpubItem.title,
      currentUnit: 0,
      totalUnits: 0,
    };
  }
  return {
    currentItemId: null,
    currentItemTitle: '',
    currentUnit: 0,
    totalUnits: 0,
  };
}

function finalizeLaneIfIdle(myGeneration: number): void {
  if (myGeneration !== runGeneration) {
    return;
  }
  if (isAnyCurrentLaneActive()) {
    syncStoreProgress({
      isRunning: true,
      ...getActiveItemPatch(),
    });
    return;
  }

  const finishedAll = totalQueuedCount() === 0;
  syncStoreProgress({
    isRunning: false,
    currentItemId: null,
    currentItemTitle: '',
    currentUnit: 0,
    totalUnits: 0,
    lastCompletedAt: finishedAll && totalInBatch > 0 ? Date.now() : snapshot.lastCompletedAt,
  });

  if (finishedAll) {
    completedInBatch = 0;
    totalInBatch = 0;
    failedInBatch = 0;
  }
}

function ensureEpubWorkerLoop(): Promise<void> {
  if (epubWorkerPromise && epubWorkerGeneration === runGeneration) {
    return epubWorkerPromise;
  }

  const previousWorker = epubWorkerPromise;
  const myGeneration = runGeneration;
  const loopToken = {};
  epubWorkerGeneration = myGeneration;
  activeEpubLoopToken = loopToken;

  const loopPromise: Promise<void> = (async () => {
    try {
      if (previousWorker) {
        try {
          await previousWorker;
        } catch {
          // Errors from superseded loops are handled by that loop.
        }
      }

      while (epubQueue.length > 0 && isCurrentGeneration(myGeneration)) {
        const canContinue = await waitWhilePaused(myGeneration);
        if (!canContinue || myGeneration !== runGeneration) break;

        const candidate = epubQueue.shift();
        if (!candidate) break;
        queuedIds.delete(candidate.id);
        activeEpubItem = candidate;

        const controller = new AbortController();
        currentEpubAbortController = controller;

        syncStoreProgress({
          isRunning: true,
          ...(activePdfItem
            ? {}
            : {
                currentItemId: candidate.id,
                currentItemTitle: candidate.title,
                currentUnit: 0,
                totalUnits: 0,
              }),
        });

        try {
          if (!isSafeStoredBookPath(candidate.file_path)) {
            throw new Error('La ruta del libro no es válida para indexación local.');
          }
          if (candidate.file_size > MAX_INDEX_FILE_BYTES) {
            throw new Error('El archivo supera el límite de 128 MiB para indexación automática.');
          }

          const savedStatus = await activeDeps.indexEpubBook(candidate.id, candidate.file_path);
          if (myGeneration !== runGeneration) {
            break;
          }
          if (controller.signal.aborted) {
            continue;
          }
          notifyItemIndexed(candidate.id, savedStatus.status);
          if (myGeneration === runGeneration) {
            completedInBatch += 1;
          }
        } catch (err) {
          const isAbort =
            (err instanceof DOMException && err.name === 'AbortError') ||
            myGeneration !== runGeneration ||
            controller.signal.aborted;

          if (!isAbort) {
            failedInBatch += 1;
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'No se pudo extraer texto legible del archivo.';
            updateSnapshot({
              lastError: `${candidate.title}: ${message}`,
            });
            try {
              const savedError = await activeDeps.replaceBookContentIndex({
                item_id: candidate.id,
                sections: [],
                status: 'error',
                error_message: message,
              });
              notifyItemIndexed(candidate.id, savedError.status);
            } catch {
              // Ignorar si el registro ya fue eliminado mientras se indexaba.
            }
          }
        } finally {
          if (currentEpubAbortController === controller) {
            currentEpubAbortController = null;
          }
          if (activeEpubItem?.id === candidate.id && myGeneration === runGeneration) {
            activeEpubItem = null;
          }
        }
      }
    } finally {
      if (activeEpubLoopToken === loopToken) {
        epubWorkerPromise = null;
        activeEpubLoopToken = null;
        activeEpubItem = null;
        finalizeLaneIfIdle(myGeneration);
      }
    }
  })();

  epubWorkerPromise = loopPromise;
  return loopPromise;
}

function ensurePdfWorkerLoop(): Promise<void> {
  if (pdfWorkerPromise && pdfWorkerGeneration === runGeneration) {
    return pdfWorkerPromise;
  }

  const previousWorker = pdfWorkerPromise;
  const myGeneration = runGeneration;
  const loopToken = {};
  pdfWorkerGeneration = myGeneration;
  activePdfLoopToken = loopToken;

  const loopPromise: Promise<void> = (async () => {
    const pdfPoolState: {
      engine: LocalEngine | null;
      release: ((engine: LocalEngine | null | undefined) => void) | null;
      extract: (typeof import('@/services/pdfProcessor'))['extractPdfTextSections'] | null;
    } = {
      engine: null,
      release: null,
      extract: null,
    };

    const getPdfHelpers = async () => {
      if (activeDeps.extractPdfTextSections) {
        return {
          extractPdfTextSections: activeDeps.extractPdfTextSections,
          engine: undefined,
        };
      }
      if (!pdfPoolState.extract) {
        const mod = await import('@/services/pdfProcessor');
        pdfPoolState.extract = mod.extractPdfTextSections;
        pdfPoolState.release = mod.releasePooledPdfEngine;
        pdfPoolState.engine = mod.acquirePooledPdfEngine();
      } else if (!pdfPoolState.engine) {
        const mod = await import('@/services/pdfProcessor');
        pdfPoolState.release = mod.releasePooledPdfEngine;
        pdfPoolState.engine = mod.acquirePooledPdfEngine();
      }
      return {
        extractPdfTextSections: pdfPoolState.extract,
        engine: pdfPoolState.engine ?? undefined,
      };
    };

    const releaseHeldPdfEngine = () => {
      if (pdfPoolState.engine) {
        pdfPoolState.release?.(pdfPoolState.engine);
        pdfPoolState.engine = null;
      }
    };

    try {
      if (previousWorker) {
        try {
          await previousWorker;
        } catch {
          // Errors from superseded loops are handled by that loop.
        }
      }

      while (pdfQueue.length > 0 && isCurrentGeneration(myGeneration)) {
        if (snapshot.isPaused || snapshot.pausedForReader) {
          releaseHeldPdfEngine();
        }
        const canContinue = await waitWhilePaused(myGeneration);
        if (!canContinue || myGeneration !== runGeneration) break;

        const candidate = pdfQueue.shift();
        if (!candidate) break;
        queuedIds.delete(candidate.id);
        activePdfItem = candidate;

        const controller = new AbortController();
        currentPdfAbortController = controller;

        let lastProgressEmitAt = 0;
        let pendingProgress: { current: number; total: number } | null = null;
        let progressTimer: ReturnType<typeof setTimeout> | null = null;

        const clearProgressTimer = () => {
          if (progressTimer !== null) {
            clearTimeout(progressTimer);
            progressTimer = null;
          }
          pendingProgress = null;
        };

        const emitProgress = (current: number, total: number) => {
          lastProgressEmitAt = Date.now();
          pendingProgress = null;
          updateSnapshot({
            currentItemId: candidate.id,
            currentItemTitle: candidate.title,
            currentUnit: current,
            totalUnits: total,
          });
        };

        syncStoreProgress({
          isRunning: true,
          currentItemId: candidate.id,
          currentItemTitle: candidate.title,
          currentUnit: 0,
          totalUnits: 0,
        });

        try {
          if (!isSafeStoredBookPath(candidate.file_path)) {
            throw new Error('La ruta del libro no es válida para indexación local.');
          }
          if (candidate.file_size > MAX_INDEX_FILE_BYTES) {
            throw new Error('El archivo supera el límite de 128 MiB para indexación automática.');
          }

          const bytes = await activeDeps.readStoredFileBytes(candidate.file_path);
          if (myGeneration !== runGeneration) {
            break;
          }
          if (controller.signal.aborted) {
            continue;
          }

          const onProgress = (current: number, total: number) => {
            if (controller.signal.aborted || myGeneration !== runGeneration) {
              return;
            }
            const now = Date.now();
            const isBoundary = current === 1 || (total > 0 && current >= total);
            if (isBoundary || now - lastProgressEmitAt >= PROGRESS_THROTTLE_MS) {
              if (progressTimer !== null) {
                clearTimeout(progressTimer);
                progressTimer = null;
              }
              emitProgress(current, total);
              return;
            }

            pendingProgress = { current, total };
            if (progressTimer === null) {
              const delay = Math.max(0, PROGRESS_THROTTLE_MS - (now - lastProgressEmitAt));
              progressTimer = setTimeout(() => {
                progressTimer = null;
                if (
                  !pendingProgress ||
                  controller.signal.aborted ||
                  myGeneration !== runGeneration ||
                  activePdfItem?.id !== candidate.id
                ) {
                  pendingProgress = null;
                  return;
                }
                emitProgress(pendingProgress.current, pendingProgress.total);
              }, delay);
            }
          };

          const { extractPdfTextSections, engine } = await getPdfHelpers();
          const sections = await extractPdfTextSections(bytes, {
            engine,
            transferData: true,
            signal: controller.signal,
            onProgress,
          });
          clearProgressTimer();

          if (myGeneration !== runGeneration) {
            break;
          }
          if (controller.signal.aborted) {
            continue;
          }

          const savedStatus = await activeDeps.replaceBookContentIndex({
            item_id: candidate.id,
            sections,
            status: 'indexed',
          });
          notifyItemIndexed(candidate.id, savedStatus.status);
          if (myGeneration === runGeneration) {
            completedInBatch += 1;
          }
        } catch (err) {
          clearProgressTimer();
          const isAbort =
            (err instanceof DOMException && err.name === 'AbortError') ||
            myGeneration !== runGeneration ||
            controller.signal.aborted;

          if (!isAbort) {
            failedInBatch += 1;
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'No se pudo extraer texto legible del archivo.';
            updateSnapshot({
              lastError: `${candidate.title}: ${message}`,
            });
            try {
              const savedError = await activeDeps.replaceBookContentIndex({
                item_id: candidate.id,
                sections: [],
                status: 'error',
                error_message: message,
              });
              notifyItemIndexed(candidate.id, savedError.status);
            } catch {
              // Ignorar si el registro ya fue eliminado mientras se indexaba.
            }
          }
        } finally {
          clearProgressTimer();
          if (currentPdfAbortController === controller) {
            currentPdfAbortController = null;
          }
          if (activePdfItem?.id === candidate.id && myGeneration === runGeneration) {
            activePdfItem = null;
          }
        }
      }
    } finally {
      // Keep the pooled WASM engine warm for its bounded idle TTL across consecutive PDFs.
      pdfPoolState.release?.(pdfPoolState.engine);
      pdfPoolState.engine = null;

      if (activePdfLoopToken === loopToken) {
        pdfWorkerPromise = null;
        activePdfLoopToken = null;
        activePdfItem = null;
        finalizeLaneIfIdle(myGeneration);
      }
    }
  })();

  pdfWorkerPromise = loopPromise;
  return loopPromise;
}

export function onItemIndexed(listener: IndexedListener): () => void {
  indexedListeners.add(listener);
  return () => {
    indexedListeners.delete(listener);
  };
}

export function enqueueBooks(
  candidates: UnindexedBookCandidate[],
  options?: { priority?: boolean; resetNotice?: boolean },
): void {
  let addedEpub = 0;
  let addedPdf = 0;

  for (const candidate of candidates) {
    if (!isSafeStoredBookPath(candidate.file_path)) continue;
    if (
      candidate.id === activeEpubItem?.id ||
      candidate.id === activePdfItem?.id ||
      queuedIds.has(candidate.id)
    ) {
      continue;
    }
    queuedIds.add(candidate.id);
    if (candidate.file_format === 'epub') {
      if (options?.priority) {
        epubQueue.unshift(candidate);
      } else {
        epubQueue.push(candidate);
      }
      addedEpub += 1;
    } else {
      if (options?.priority) {
        pdfQueue.unshift(candidate);
      } else {
        pdfQueue.push(candidate);
      }
      addedPdf += 1;
    }
  }

  const added = addedEpub + addedPdf;
  if (added === 0) return;

  totalInBatch += added;
  if (options?.resetNotice !== false) {
    updateSnapshot({
      noticeDismissed: false,
      lastError: null,
    });
  }
  syncStoreProgress({});
  if (addedEpub > 0 || epubQueue.length > 0) {
    void ensureEpubWorkerLoop();
  }
  if (addedPdf > 0 || pdfQueue.length > 0) {
    void ensurePdfWorkerLoop();
  }
}

export async function startAutoIndexing(includeErrors = false): Promise<void> {
  const candidates = await activeDeps.listUnindexedLocalBooks({
    includeErrors,
    limit: 500,
  });
  if (candidates.length === 0) return;
  if (snapshot.isPaused && includeErrors) {
    updateSnapshot({ isPaused: false });
    flushResumeWaiters();
  }
  enqueueBooks(candidates, { resetNotice: includeErrors });
}

export async function reindexSingleItem(
  item: Pick<LibraryItem, 'id' | 'title' | 'file_path' | 'file_format' | 'file_size'>,
): Promise<void> {
  if (!isSafeStoredBookPath(item.file_path)) {
    throw new Error('Solo los archivos locales PDF o EPUB se pueden indexar.');
  }
  updateSnapshot({
    isPaused: false,
    noticeDismissed: false,
  });
  flushResumeWaiters();
  enqueueBooks(
    [
      {
        id: item.id,
        title: item.title,
        file_path: item.file_path,
        file_format: item.file_format,
        file_size: item.file_size,
      },
    ],
    { priority: true, resetNotice: true },
  );
}

export async function reindexAllLocalBooks(): Promise<number> {
  const candidates = await activeDeps.listUnindexedLocalBooks({
    includeAll: true,
    limit: 2_000,
  });
  updateSnapshot({
    isPaused: false,
    noticeDismissed: false,
  });
  flushResumeWaiters();
  enqueueBooks(candidates, { resetNotice: true });
  return candidates.length;
}

export function pauseIndexing(): void {
  updateSnapshot({ isPaused: true });
}

export function resumeIndexing(): void {
  updateSnapshot({
    isPaused: false,
    noticeDismissed: false,
  });
  flushResumeWaiters();
}

export function setReaderPaused(paused: boolean): void {
  if (snapshot.pausedForReader === paused) return;
  updateSnapshot({ pausedForReader: paused });
  if (!paused) {
    flushResumeWaiters();
  }
}

function removeFromQueueList(
  targetQueue: UnindexedBookCandidate[],
  removedSet: Set<string>,
): number {
  let removed = 0;
  for (let i = targetQueue.length - 1; i >= 0; i -= 1) {
    const entry = targetQueue[i];
    if (entry && removedSet.has(entry.id)) {
      targetQueue.splice(i, 1);
      queuedIds.delete(entry.id);
      removed += 1;
    }
  }
  return removed;
}

export function removeBooksFromQueue(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const removedSet = new Set(ids);

  const removedQueued =
    removeFromQueueList(epubQueue, removedSet) + removeFromQueueList(pdfQueue, removedSet);

  if (removedQueued > 0) {
    totalInBatch = Math.max(
      completedInBatch + failedInBatch + totalQueuedCount(),
      totalInBatch - removedQueued,
    );
    syncStoreProgress({});
  }

  let removedActive = 0;
  if (activeEpubItem && removedSet.has(activeEpubItem.id)) {
    removedActive += 1;
    currentEpubAbortController?.abort();
  }
  if (activePdfItem && removedSet.has(activePdfItem.id)) {
    removedActive += 1;
    currentPdfAbortController?.abort();
  }
  if (removedActive > 0) {
    totalInBatch = Math.max(0, totalInBatch - removedActive);
    syncStoreProgress({});
  }
}

export function cancelIndexing(): void {
  runGeneration += 1;
  activeEpubItem = null;
  activePdfItem = null;
  epubQueue.length = 0;
  pdfQueue.length = 0;
  queuedIds.clear();
  completedInBatch = 0;
  totalInBatch = 0;
  failedInBatch = 0;
  currentEpubAbortController?.abort();
  currentPdfAbortController?.abort();
  updateSnapshot({
    isRunning: false,
    isPaused: false,
    currentItemId: null,
    currentItemTitle: '',
    currentUnit: 0,
    totalUnits: 0,
    completedInBatch: 0,
    totalInBatch: 0,
    queuedCount: 0,
    failedInBatch: 0,
  });
  flushResumeWaiters();
}
