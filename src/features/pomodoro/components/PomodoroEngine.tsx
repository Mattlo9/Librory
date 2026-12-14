import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { invalidateStudySessionMutation } from '@/query/invalidations';
import { formatClock } from '@/features/pomodoro/lib/formatTime';
import { isTauriRuntime } from '@/ipc/client';
import { createStudySession } from '@/services/studySessionRepository';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type { PomodoroPhase } from '@/types/domain';

const PHASE_TITLE_LABELS: Record<PomodoroPhase, string> = {
  focus: 'Enfoque',
  short_break: 'Descanso',
  long_break: 'Descanso largo',
};

/**
 * Headless global Pomodoro ticker, SQLite persistence handler, chime trigger, and title sync.
 * Uses imperative store subscription + self-aligning setTimeout so this component never
 * re-renders on every 1-second tick.
 */
export function PomodoroEngine() {
  const queryClient = useQueryClient();
  const lastChimedNoticeIdRef = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let timerId: number | null = null;
    let suppressNoticeChime = false;

    const clearTicker = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const syncDocumentTitle = () => {
      const state = usePomodoroSessionStore.getState();
      const nextTitle =
        state.status === 'running'
          ? `${formatClock(state.remainingSeconds)} · ${PHASE_TITLE_LABELS[state.phase]} — Librory`
          : 'Librory';
      if (document.title !== nextTitle) {
        document.title = nextTitle;
      }
    };

    const triggerChimeIfNeeded = () => {
      if (suppressNoticeChime) return;
      const { notice } = usePomodoroSessionStore.getState();
      const { soundEnabled } = usePreferencesStore.getState();
      if (!notice || notice.id === lastChimedNoticeIdRef.current) return;
      if (notice.kind !== 'focus_complete' && notice.kind !== 'break_complete') {
        return;
      }
      lastChimedNoticeIdRef.current = notice.id;
      if (soundEnabled) {
        const chimeKind = notice.kind;
        void import('@/features/pomodoro/lib/pomodoroSound')
          .then((mod) => mod.playPomodoroChime(chimeKind))
          .catch(() => {});
      }
    };

    const scheduleNextTick = () => {
      clearTicker();
      if (disposed) return;

      const state = usePomodoroSessionStore.getState();
      if (state.status !== 'running' || state.targetEndMs === null) {
        return;
      }

      const nowMs = Date.now();
      const remainingMs = state.targetEndMs - nowMs;
      const delayMs =
        remainingMs <= 0
          ? 50
          : Math.max(50, (remainingMs % 1000) || 1000);

      timerId = window.setTimeout(runTick, delayMs);
    };

    const runTick = () => {
      timerId = null;
      if (disposed) return;

      const stateBefore = usePomodoroSessionStore.getState();
      if (stateBefore.status !== 'running') {
        return;
      }

      const mayPersistFocus =
        stateBefore.phase === 'focus' && isTauriRuntime();
      if (mayPersistFocus) {
        suppressNoticeChime = true;
      }

      let completedSession = null;
      try {
        completedSession = stateBefore.tick(Date.now());
      } finally {
        if (completedSession && mayPersistFocus) {
          const completedNotice = usePomodoroSessionStore.getState().notice;
          if (completedNotice && completedNotice.kind === 'focus_complete') {
            usePomodoroSessionStore.setState({ notice: null });
          }
          suppressNoticeChime = false;

          void (async () => {
            try {
              await createStudySession(completedSession);
              if (
                completedNotice &&
                usePomodoroSessionStore.getState().notice === null
              ) {
                usePomodoroSessionStore.setState({ notice: completedNotice });
              }
              await invalidateStudySessionMutation(queryClient);
            } catch (error: unknown) {
              console.error('No se pudo guardar la sesión de estudio:', error);
              usePomodoroSessionStore.getState().setNotice({
                id: crypto.randomUUID(),
                kind: 'error',
                title: 'No se pudo guardar la sesión de estudio',
                subtitle:
                  error instanceof Error
                    ? error.message
                    : 'El bloque terminó, pero falló el registro en la base de datos.',
                nextPhase: completedNotice?.nextPhase,
                nextMinutes: completedNotice?.nextMinutes,
              });
            }
          })();
        } else {
          suppressNoticeChime = false;
        }
      }

      scheduleNextTick();
    };

    const unsubscribe = usePomodoroSessionStore.subscribe((state, prevState) => {
      if (
        state.status !== prevState.status ||
        state.phase !== prevState.phase ||
        state.remainingSeconds !== prevState.remainingSeconds
      ) {
        syncDocumentTitle();
      }

      if (state.notice !== prevState.notice) {
        triggerChimeIfNeeded();
      }

      if (
        state.status !== prevState.status ||
        state.targetEndMs !== prevState.targetEndMs
      ) {
        if (state.status === 'running') {
          scheduleNextTick();
        } else {
          clearTicker();
        }
      }
    });

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        usePomodoroSessionStore.getState().status === 'running'
      ) {
        runTick();
      }
    };

    const handleWindowFocus = () => {
      if (usePomodoroSessionStore.getState().status === 'running') {
        runTick();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);

    // Initial sync on mount
    syncDocumentTitle();
    triggerChimeIfNeeded();
    if (usePomodoroSessionStore.getState().status === 'running') {
      runTick();
    }

    return () => {
      disposed = true;
      clearTicker();
      unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      document.title = 'Librory';
    };
  }, [queryClient]);

  return null;
}
