import { useCallback, useEffect, useRef, useState } from 'react';
import { NoteAutosaveQueue, type NoteAutosaveStatus } from '@/features/notes/lib/noteAutosaveQueue';
import type { UpdateNoteInput } from '@/types/domain';

interface UseNoteAutosaveOptions {
  persist: (noteId: string, patch: UpdateNoteInput) => Promise<unknown>;
  onOptimisticPatch: (noteId: string, patch: UpdateNoteInput) => void;
  onError?: (noteId: string, error: unknown) => void;
  debounceMs?: number;
}

/**
 * Shared debounced autosave controller over `NoteAutosaveQueue` with window/visibility flush guards.
 */
export function useNoteAutosave({
  persist,
  onOptimisticPatch,
  onError,
  debounceMs = 600,
}: UseNoteAutosaveOptions) {
  const [saveStatus, setSaveStatus] = useState<NoteAutosaveStatus>('saved');
  const timerRef = useRef<number | null>(null);
  const persistRef = useRef(persist);
  const optimisticPatchRef = useRef(onOptimisticPatch);
  const errorRef = useRef(onError);

  useEffect(() => {
    persistRef.current = persist;
  }, [persist]);

  useEffect(() => {
    optimisticPatchRef.current = onOptimisticPatch;
  }, [onOptimisticPatch]);

  useEffect(() => {
    errorRef.current = onError;
  }, [onError]);

  const queueRef = useRef<NoteAutosaveQueue | null>(null);
  if (queueRef.current === null) {
    queueRef.current = new NoteAutosaveQueue({
      persist: (noteId, patch) => persistRef.current(noteId, patch),
      onOptimisticPatch: (noteId, patch) => optimisticPatchRef.current(noteId, patch),
      onStatusChange: (status) => setSaveStatus(status),
      onError: (noteId, error) => errorRef.current?.(noteId, error),
    });
  }

  const clearDebounce = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushAll = useCallback(async () => {
    clearDebounce();
    await queueRef.current?.flushAll();
  }, [clearDebounce]);

  const scheduleSave = useCallback(
    (noteId: string, patch: UpdateNoteInput, options?: { immediate?: boolean }) => {
      queueRef.current?.enqueue(noteId, patch);
      clearDebounce();
      if (options?.immediate) {
        void queueRef.current?.flushAll();
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void queueRef.current?.flushAll();
      }, debounceMs);
    },
    [clearDebounce, debounceMs],
  );

  const discardAndWait = useCallback(
    async (noteId: string) => {
      clearDebounce();
      await queueRef.current?.discardAndWait(noteId);
      if (queueRef.current?.hasPendingWork()) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          void queueRef.current?.flushAll();
        }, debounceMs);
      }
    },
    [clearDebounce, debounceMs],
  );

  const getPendingPatch = useCallback(
    (noteId: string) => queueRef.current?.getPendingPatch(noteId),
    [],
  );

  const getNoteStatus = useCallback(
    (noteId: string): NoteAutosaveStatus => queueRef.current?.getNoteStatus(noteId) ?? 'saved',
    [],
  );

  const getGlobalStatus = useCallback(
    (): NoteAutosaveStatus => queueRef.current?.computeGlobalStatus() ?? 'saved',
    [],
  );

  useEffect(() => {
    const triggerImmediateFlush = () => {
      if (queueRef.current?.hasPendingWork()) {
        void flushAll();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        triggerImmediateFlush();
      }
    };

    window.addEventListener('beforeunload', triggerImmediateFlush);
    window.addEventListener('pagehide', triggerImmediateFlush);
    window.addEventListener('blur', triggerImmediateFlush);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('beforeunload', triggerImmediateFlush);
      window.removeEventListener('pagehide', triggerImmediateFlush);
      window.removeEventListener('blur', triggerImmediateFlush);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearDebounce();
      void queueRef.current?.flushAll();
    };
  }, [clearDebounce, flushAll]);

  return {
    saveStatus,
    setSaveStatus,
    scheduleSave,
    flushAll,
    discardAndWait,
    getPendingPatch,
    getNoteStatus,
    getGlobalStatus,
  };
}
