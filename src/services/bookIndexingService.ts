import type { PDFWorker } from 'pdfjs-dist';
import { isSafeStoredBookPath } from '@/lib/validation';
import {
  listUnindexedLocalBooks,
  replaceBookContentIndex,
} from '@/services/bookContentRepository';
import {
  extractEpubTextSections,
  MAX_INDEX_FILE_BYTES,
} from '@/services/bookTextExtractor';
import { readStoredFileBytes } from '@/services/fileService';
import { useIndexingStore } from '@/store/indexingStore';
import type {
  BookIndexState,
  LibraryItem,
  UnindexedBookCandidate,
} from '@/types/domain';

type IndexedListener = (itemId: string, status: BookIndexState) => void;

const queue: UnindexedBookCandidate[] = [];
const queuedIds = new Set<string>();
const indexedListeners = new Set<IndexedListener>();
const resumeWaiters: Array<() => void> = [];

let workerPromise: Promise<void> | null = null;
let currentAbortController: AbortController | null = null;
let activeItemId: string | null = null;
let cancelled = false;
let completedInBatch = 0;
let totalInBatch = 0;
let failedInBatch = 0;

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

async function waitWhilePaused(): Promise<boolean> {
  while (!cancelled) {
    const { isPaused, pausedForReader } = useIndexingStore.getState();
    if (!isPaused && !pausedForReader) {
      return true;
    }
    await new Promise<void>((resolve) => {
      resumeWaiters.push(resolve);
    });
  }
  return false;
}

function syncStoreProgress(
  patch: Parameters<
    ReturnType<typeof useIndexingStore.getState>['setProgressState']
  >[0],
): void {
  useIndexingStore.getState().setProgressState({
    queuedCount: queue.length,
    completedInBatch,
    totalInBatch,
    failedInBatch,
    ...patch,
  });
}

function ensureWorkerLoop(): Promise<void> {
  if (workerPromise) {
    return workerPromise;
  }

  cancelled = false;
  workerPromise = (async () => {
    const pdfWorkerState: {
      worker: PDFWorker | null;
      destroy: ((worker: PDFWorker | null | undefined) => void) | null;
      extract:
        | typeof import('@/services/pdfProcessor')['extractPdfTextSections']
        | null;
    } = {
      worker: null,
      destroy: null,
      extract: null,
    };

    const getPdfHelpers = async () => {
      if (!pdfWorkerState.extract) {
        const mod = await import('@/services/pdfProcessor');
        pdfWorkerState.extract = mod.extractPdfTextSections;
        pdfWorkerState.destroy = mod.destroyPdfWorker;
        pdfWorkerState.worker = mod.createPdfWorker();
      }
      return {
        extractPdfTextSections: pdfWorkerState.extract,
        worker: pdfWorkerState.worker ?? undefined,
      };
    };

    try {
      while (queue.length > 0 && !cancelled) {
        const canContinue = await waitWhilePaused();
        if (!canContinue || cancelled) break;

        const candidate = queue.shift();
        if (!candidate) break;
        queuedIds.delete(candidate.id);
        activeItemId = candidate.id;

        const controller = new AbortController();
        currentAbortController = controller;

        syncStoreProgress({
          isRunning: true,
          currentItemId: candidate.id,
          currentItemTitle: candidate.title,
          currentUnit: 0,
          totalUnits: 0,
          lastError: null,
        });

        try {
          if (!isSafeStoredBookPath(candidate.file_path)) {
            throw new Error('La ruta del libro no es válida para indexación local.');
          }
          if (candidate.file_size > MAX_INDEX_FILE_BYTES) {
            throw new Error(
              'El archivo supera el límite de 128 MiB para indexación automática.',
            );
          }

          const bytes = await readStoredFileBytes(candidate.file_path);
          if (controller.signal.aborted || cancelled) {
            break;
          }

          const onProgress = (current: number, total: number) => {
            if (controller.signal.aborted) return;
            useIndexingStore.getState().setProgressState({
              currentUnit: current,
              totalUnits: total,
            });
          };

          const sections =
            candidate.file_format === 'epub'
              ? await extractEpubTextSections(bytes, {
                  signal: controller.signal,
                  onProgress,
                })
              : await (async () => {
                  const { extractPdfTextSections, worker } =
                    await getPdfHelpers();
                  return extractPdfTextSections(bytes, {
                    worker,
                    transferData: true,
                    signal: controller.signal,
                    onProgress,
                  });
                })();

          if (controller.signal.aborted || cancelled) {
            break;
          }

          const savedStatus = await replaceBookContentIndex({
            item_id: candidate.id,
            sections,
            status: 'indexed',
          });
          notifyItemIndexed(candidate.id, savedStatus.status);
          completedInBatch += 1;
        } catch (err) {
          const isAbort =
            (err instanceof DOMException && err.name === 'AbortError') ||
            cancelled ||
            controller.signal.aborted;

          if (!isAbort) {
            failedInBatch += 1;
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'No se pudo extraer texto legible del archivo.';
            useIndexingStore.getState().setProgressState({
              lastError: `${candidate.title}: ${message}`,
            });
            try {
              const savedError = await replaceBookContentIndex({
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
          if (currentAbortController === controller) {
            currentAbortController = null;
          }
          activeItemId = null;
        }
      }
    } finally {
      if (pdfWorkerState.destroy && pdfWorkerState.worker) {
        pdfWorkerState.destroy(pdfWorkerState.worker);
      }
      pdfWorkerState.worker = null;
      workerPromise = null;
      activeItemId = null;

      const finishedAll = !cancelled && queue.length === 0;
      syncStoreProgress({
        isRunning: false,
        currentItemId: null,
        currentItemTitle: '',
        currentUnit: 0,
        totalUnits: 0,
        lastCompletedAt:
          finishedAll && totalInBatch > 0
            ? Date.now()
            : useIndexingStore.getState().lastCompletedAt,
      });

      if (finishedAll) {
        completedInBatch = 0;
        totalInBatch = 0;
        failedInBatch = 0;
      }
    }
  })();

  return workerPromise;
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
  let added = 0;
  for (const candidate of candidates) {
    if (!isSafeStoredBookPath(candidate.file_path)) continue;
    if (candidate.id === activeItemId || queuedIds.has(candidate.id)) {
      continue;
    }
    queuedIds.add(candidate.id);
    if (options?.priority) {
      queue.unshift(candidate);
    } else {
      queue.push(candidate);
    }
    added += 1;
  }

  if (added === 0) return;

  totalInBatch += added;
  if (options?.resetNotice !== false) {
    useIndexingStore.getState().setProgressState({
      noticeDismissed: false,
      lastError: null,
    });
  }
  syncStoreProgress({});
  void ensureWorkerLoop();
}

export async function startAutoIndexing(includeErrors = false): Promise<void> {
  const candidates = await listUnindexedLocalBooks({
    includeErrors,
    limit: 500,
  });
  if (candidates.length === 0) return;
  if (useIndexingStore.getState().isPaused && includeErrors) {
    useIndexingStore.getState().setProgressState({ isPaused: false });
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
  useIndexingStore.getState().setProgressState({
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
  const candidates = await listUnindexedLocalBooks({
    includeAll: true,
    limit: 2_000,
  });
  useIndexingStore.getState().setProgressState({
    isPaused: false,
    noticeDismissed: false,
  });
  flushResumeWaiters();
  enqueueBooks(candidates, { resetNotice: true });
  return candidates.length;
}

export function pauseIndexing(): void {
  useIndexingStore.getState().setProgressState({ isPaused: true });
}

export function resumeIndexing(): void {
  useIndexingStore.getState().setProgressState({
    isPaused: false,
    noticeDismissed: false,
  });
  flushResumeWaiters();
}

export function setReaderPaused(paused: boolean): void {
  const current = useIndexingStore.getState().pausedForReader;
  if (current === paused) return;
  useIndexingStore.getState().setProgressState({ pausedForReader: paused });
  if (!paused) {
    flushResumeWaiters();
  }
}

export function cancelIndexing(): void {
  cancelled = true;
  queue.length = 0;
  queuedIds.clear();
  completedInBatch = 0;
  totalInBatch = 0;
  failedInBatch = 0;
  currentAbortController?.abort();
  useIndexingStore.getState().setProgressState({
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
