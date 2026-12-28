import { create } from 'zustand';
import { formatLocalDateKey } from '@/lib/date';
import { POMODORO_PHASE_MAX_MINUTES, usePreferencesStore } from '@/store/preferencesStore';
import type { CreateStudySessionInput, PomodoroPhase } from '@/types/domain';

export type PomodoroStatus = 'idle' | 'running' | 'paused';

export const POMODORO_SLEEP_GAP_MS = 120_000;
export { POMODORO_PHASE_MAX_MINUTES };

export interface PomodoroBookRef {
  id: string;
  title: string;
}

export interface PomodoroNotice {
  id: string;
  kind: 'focus_complete' | 'break_complete' | 'saved_partial' | 'info' | 'error';
  title: string;
  subtitle: string;
  nextPhase?: PomodoroPhase;
  nextMinutes?: number;
}

export interface PartialSessionSnapshot {
  payload: CreateStudySessionInput;
  elapsedMinutes: number;
}

export interface PomodoroSettingsPatch {
  focusMinutes?: number;
  shortBreakMinutes?: number;
  longBreakMinutes?: number;
  cyclesBeforeLongBreak?: number;
  soundEnabled?: boolean;
  autoStartNext?: boolean;
}

export interface PomodoroSessionState {
  phase: PomodoroPhase;
  status: PomodoroStatus;
  remainingSeconds: number;
  plannedSeconds: number;
  targetEndMs: number | null;
  accumulatedSeconds: number;
  segmentStartedMs: number | null;
  lastTickMs: number | null;
  sessionStartedAtIso: string | null;
  sessionLocalDate: string | null;
  sessionLocalHour: number | null;
  sessionItemId: string | null;
  sessionItemTitle: string | null;
  completedFocusCycles: number;
  readerBook: PomodoroBookRef | null;
  manualBookOverrideInReader: boolean;
  notice: PomodoroNotice | null;

  getEffectiveBook: () => PomodoroBookRef | null;
  getElapsedFocusSeconds: (nowMs?: number) => number;
  start: () => void;
  pause: () => void;
  reset: () => void;
  selectPhase: (phase: PomodoroPhase) => void;
  skipPhase: () => void;
  tick: (nowMs: number) => CreateStudySessionInput | null;
  preparePartialSession: (nowMs?: number) => PartialSessionSnapshot | null;
  commitPartialSession: (elapsedMinutes: number) => void;
  saveAndFinishPartial: () => CreateStudySessionInput | null;
  setReaderBook: (book: PomodoroBookRef | null) => void;
  setLinkedBook: (book: PomodoroBookRef | null) => void;
  clearDeletedBooks: (deletedIds: readonly string[]) => void;
  clearActiveBookLinks: () => void;
  syncBookTitle: (itemId: string, title: string) => void;
  applyPreset: (focusMinutes: number, shortBreakMinutes: number, longBreakMinutes: number) => void;
  setCustomPhaseDuration: (totalSeconds: number) => void;
  updateSettings: (patch: PomodoroSettingsPatch) => void;
  syncIdleDurationFromPrefs: () => void;
  setNotice: (notice: PomodoroNotice | null) => void;
  dismissNotice: () => void;
}

function clampMinutes(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function getPhaseMinutes(
  phase: PomodoroPhase,
  prefs: {
    focusMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
  },
): number {
  switch (phase) {
    case 'focus':
      return prefs.focusMinutes;
    case 'short_break':
      return prefs.shortBreakMinutes;
    case 'long_break':
      return prefs.longBreakMinutes;
  }
}

function resolveEffectiveBook(
  readerBook: PomodoroBookRef | null,
  manualOverride: boolean,
): PomodoroBookRef | null {
  if (readerBook && !manualOverride) {
    return readerBook;
  }
  const { linkedItemId, linkedItemTitle } = usePreferencesStore.getState();
  if (linkedItemId && linkedItemTitle) {
    return { id: linkedItemId, title: linkedItemTitle };
  }
  return null;
}

function resolveEffectiveNowMs(
  state: Pick<PomodoroSessionState, 'lastTickMs' | 'segmentStartedMs' | 'targetEndMs'>,
  nowMs: number,
): number {
  const isSleepGap =
    (state.lastTickMs !== null && nowMs - state.lastTickMs > POMODORO_SLEEP_GAP_MS) ||
    (state.targetEndMs !== null && nowMs - state.targetEndMs > POMODORO_SLEEP_GAP_MS);
  if (!isSleepGap) return nowMs;
  return state.lastTickMs ?? state.segmentStartedMs ?? nowMs;
}

function computeElapsedFocusSeconds(
  state: Pick<
    PomodoroSessionState,
    | 'phase'
    | 'status'
    | 'plannedSeconds'
    | 'accumulatedSeconds'
    | 'segmentStartedMs'
    | 'lastTickMs'
    | 'targetEndMs'
  >,
  nowMs: number,
): number {
  if (state.phase !== 'focus' || state.status === 'idle') {
    return 0;
  }
  const effectiveNowMs = resolveEffectiveNowMs(state, nowMs);
  const liveDelta =
    state.status === 'running' && state.segmentStartedMs !== null
      ? Math.max(0, Math.floor((effectiveNowMs - state.segmentStartedMs) / 1000))
      : 0;
  return Math.min(state.plannedSeconds, state.accumulatedSeconds + liveDelta);
}

const initialFocusMinutes = usePreferencesStore.getState().focusMinutes;

export const usePomodoroSessionStore = create<PomodoroSessionState>((set, get) => ({
  phase: 'focus',
  status: 'idle',
  remainingSeconds: initialFocusMinutes * 60,
  plannedSeconds: initialFocusMinutes * 60,
  targetEndMs: null,
  accumulatedSeconds: 0,
  segmentStartedMs: null,
  lastTickMs: null,
  sessionStartedAtIso: null,
  sessionLocalDate: null,
  sessionLocalHour: null,
  sessionItemId: null,
  sessionItemTitle: null,
  completedFocusCycles: 0,
  readerBook: null,
  manualBookOverrideInReader: false,
  notice: null,

  getEffectiveBook: () => {
    const state = get();
    return resolveEffectiveBook(state.readerBook, state.manualBookOverrideInReader);
  },

  getElapsedFocusSeconds: (nowMs = Date.now()) => computeElapsedFocusSeconds(get(), nowMs),

  start: () => {
    const state = get();
    if (state.status === 'running') return;

    const prefs = usePreferencesStore.getState();
    const nowMs = Date.now();
    if (state.status === 'paused') {
      const safeRemaining = Math.max(1, state.remainingSeconds);
      set({
        status: 'running',
        remainingSeconds: safeRemaining,
        targetEndMs: nowMs + safeRemaining * 1000,
        segmentStartedMs: nowMs,
        lastTickMs: nowMs,
        notice: null,
      });
      return;
    }

    const fallbackSeconds = getPhaseMinutes(state.phase, prefs) * 60;
    const plannedSeconds =
      Number.isFinite(state.plannedSeconds) && state.plannedSeconds >= 60
        ? Math.round(state.plannedSeconds)
        : fallbackSeconds;
    const effectiveBook = resolveEffectiveBook(state.readerBook, state.manualBookOverrideInReader);
    const nowDate = new Date(nowMs);

    set({
      status: 'running',
      plannedSeconds,
      remainingSeconds: plannedSeconds,
      targetEndMs: nowMs + plannedSeconds * 1000,
      accumulatedSeconds: 0,
      segmentStartedMs: nowMs,
      lastTickMs: nowMs,
      sessionStartedAtIso: state.phase === 'focus' ? nowDate.toISOString() : null,
      sessionLocalDate: state.phase === 'focus' ? formatLocalDateKey(nowDate) : null,
      sessionLocalHour: state.phase === 'focus' ? nowDate.getHours() : null,
      sessionItemId: state.phase === 'focus' ? (effectiveBook?.id ?? null) : null,
      sessionItemTitle: state.phase === 'focus' ? (effectiveBook?.title ?? null) : null,
      notice: null,
    });
  },

  pause: () => {
    const state = get();
    if (state.status !== 'running') return;

    const effectiveNowMs = resolveEffectiveNowMs(state, Date.now());
    const maxRemaining = Math.max(1, state.plannedSeconds - state.accumulatedSeconds);
    const nextRemaining =
      state.targetEndMs !== null
        ? Math.min(
            maxRemaining,
            Math.max(1, Math.round((state.targetEndMs - effectiveNowMs) / 1000)),
          )
        : Math.min(maxRemaining, Math.max(1, state.remainingSeconds));
    const nextAccumulated = Math.min(
      state.plannedSeconds,
      Math.max(state.accumulatedSeconds, state.plannedSeconds - nextRemaining),
    );

    set({
      status: 'paused',
      accumulatedSeconds: nextAccumulated,
      remainingSeconds: nextRemaining,
      targetEndMs: null,
      segmentStartedMs: null,
      lastTickMs: null,
    });
  },

  reset: () => {
    const state = get();
    const prefs = usePreferencesStore.getState();
    const fullSeconds = getPhaseMinutes(state.phase, prefs) * 60;
    set({
      status: 'idle',
      plannedSeconds: fullSeconds,
      remainingSeconds: fullSeconds,
      targetEndMs: null,
      accumulatedSeconds: 0,
      segmentStartedMs: null,
      lastTickMs: null,
      sessionStartedAtIso: null,
      sessionLocalDate: null,
      sessionLocalHour: null,
      sessionItemId: null,
      sessionItemTitle: null,
    });
  },

  selectPhase: (phase) => {
    const prefs = usePreferencesStore.getState();
    const fullSeconds = getPhaseMinutes(phase, prefs) * 60;
    set({
      phase,
      status: 'idle',
      plannedSeconds: fullSeconds,
      remainingSeconds: fullSeconds,
      targetEndMs: null,
      accumulatedSeconds: 0,
      segmentStartedMs: null,
      lastTickMs: null,
      sessionStartedAtIso: null,
      sessionLocalDate: null,
      sessionLocalHour: null,
      sessionItemId: null,
      sessionItemTitle: null,
    });
  },

  skipPhase: () => {
    const state = get();
    const prefs = usePreferencesStore.getState();
    const nextPhase: PomodoroPhase =
      state.phase === 'focus'
        ? (state.completedFocusCycles + 1) % prefs.cyclesBeforeLongBreak === 0
          ? 'long_break'
          : 'short_break'
        : 'focus';
    const fullSeconds = getPhaseMinutes(nextPhase, prefs) * 60;

    set({
      phase: nextPhase,
      status: 'idle',
      plannedSeconds: fullSeconds,
      remainingSeconds: fullSeconds,
      targetEndMs: null,
      accumulatedSeconds: 0,
      segmentStartedMs: null,
      lastTickMs: null,
      sessionStartedAtIso: null,
      sessionLocalDate: null,
      sessionLocalHour: null,
      sessionItemId: null,
      sessionItemTitle: null,
    });
  },

  tick: (nowMs) => {
    const state = get();
    if (state.status !== 'running' || state.targetEndMs === null) {
      return null;
    }

    const prefs = usePreferencesStore.getState();
    const tickGapMs = state.lastTickMs !== null ? Math.max(0, nowMs - state.lastTickMs) : 0;
    const overdueMs = nowMs - state.targetEndMs;

    if (tickGapMs > POMODORO_SLEEP_GAP_MS || overdueMs > POMODORO_SLEEP_GAP_MS) {
      if (state.phase === 'focus') {
        const preSleepMs = state.lastTickMs ?? state.segmentStartedMs ?? nowMs;
        const preSleepElapsed = computeElapsedFocusSeconds(state, preSleepMs);
        const safeAccumulated = Math.min(Math.max(0, state.plannedSeconds - 1), preSleepElapsed);
        const safeRemaining = Math.max(1, state.plannedSeconds - safeAccumulated);

        set({
          status: 'paused',
          accumulatedSeconds: safeAccumulated,
          remainingSeconds: safeRemaining,
          targetEndMs: null,
          segmentStartedMs: null,
          lastTickMs: null,
          notice: {
            id: crypto.randomUUID(),
            kind: 'info',
            title: 'Sesión pausada tras suspensión',
            subtitle:
              safeAccumulated >= 60
                ? `Se conservaron ${Math.max(1, Math.round(safeAccumulated / 60))} min previos. Puedes reanudar o guardar parcial.`
                : 'Se detectó inactividad prolongada del sistema. Reanuda cuando estés listo.',
          },
        });
        return null;
      }

      if (nowMs >= state.targetEndMs) {
        const nextMinutes = prefs.focusMinutes;
        const nextSeconds = nextMinutes * 60;
        set({
          phase: 'focus',
          status: 'idle',
          plannedSeconds: nextSeconds,
          remainingSeconds: nextSeconds,
          targetEndMs: null,
          accumulatedSeconds: 0,
          segmentStartedMs: null,
          lastTickMs: null,
          sessionStartedAtIso: null,
          sessionLocalDate: null,
          sessionLocalHour: null,
          sessionItemId: null,
          sessionItemTitle: null,
          notice: {
            id: crypto.randomUUID(),
            kind: 'info',
            title: 'Descanso finalizado',
            subtitle: `Bloque de enfoque de ${nextMinutes} min listo para iniciar.`,
            nextPhase: 'focus',
            nextMinutes,
          },
        });
        return null;
      }

      const preSleepMs = state.lastTickMs ?? state.segmentStartedMs ?? nowMs;
      const safeRemaining = Math.max(
        1,
        Math.min(state.plannedSeconds, Math.ceil((state.targetEndMs - preSleepMs) / 1000)),
      );
      set({
        status: 'paused',
        remainingSeconds: safeRemaining,
        targetEndMs: null,
        segmentStartedMs: null,
        lastTickMs: null,
        notice: {
          id: crypto.randomUUID(),
          kind: 'info',
          title: 'Descanso pausado tras suspensión',
          subtitle: 'Se detectó inactividad prolongada del sistema.',
        },
      });
      return null;
    }

    const nextRemaining = Math.max(0, Math.ceil((state.targetEndMs - nowMs) / 1000));

    if (nextRemaining > 0) {
      if (nextRemaining !== state.remainingSeconds) {
        set({ remainingSeconds: nextRemaining, lastTickMs: nowMs });
      } else if (state.lastTickMs !== nowMs) {
        set({ lastTickMs: nowMs });
      }
      return null;
    }

    if (state.phase === 'focus') {
      const effectiveEndMs = Math.min(nowMs, state.targetEndMs);
      const endedDate = new Date(effectiveEndMs);
      const startedAtIso =
        state.sessionStartedAtIso ??
        new Date(effectiveEndMs - state.plannedSeconds * 1000).toISOString();
      const localDate = state.sessionLocalDate ?? formatLocalDateKey(endedDate);
      const localHour = state.sessionLocalHour ?? endedDate.getHours();

      const sessionPayload: CreateStudySessionInput = {
        item_id: state.sessionItemId,
        phase: 'focus',
        planned_seconds: state.plannedSeconds,
        duration_seconds: state.plannedSeconds,
        completed: true,
        started_at: startedAtIso,
        ended_at: endedDate.toISOString(),
        local_date: localDate,
        local_hour: localHour,
      };

      const nextCycles = state.completedFocusCycles + 1;
      const nextPhase: PomodoroPhase =
        nextCycles % prefs.cyclesBeforeLongBreak === 0 ? 'long_break' : 'short_break';
      const nextMinutes = getPhaseMinutes(nextPhase, prefs);
      const nextSeconds = nextMinutes * 60;

      const notice: PomodoroNotice = {
        id: crypto.randomUUID(),
        kind: 'focus_complete',
        title: 'Sesión de enfoque completada',
        subtitle:
          nextPhase === 'long_break'
            ? `Descanso largo de ${nextMinutes} min listo.`
            : `Descanso corto de ${nextMinutes} min listo.`,
        nextPhase,
        nextMinutes,
      };

      set({
        phase: nextPhase,
        status: prefs.autoStartNext ? 'running' : 'idle',
        plannedSeconds: nextSeconds,
        remainingSeconds: nextSeconds,
        targetEndMs: prefs.autoStartNext ? nowMs + nextSeconds * 1000 : null,
        accumulatedSeconds: 0,
        segmentStartedMs: prefs.autoStartNext ? nowMs : null,
        lastTickMs: prefs.autoStartNext ? nowMs : null,
        sessionStartedAtIso: null,
        sessionLocalDate: null,
        sessionLocalHour: null,
        sessionItemId: null,
        sessionItemTitle: null,
        completedFocusCycles: nextCycles,
        notice,
      });

      return sessionPayload;
    }

    const nextMinutes = prefs.focusMinutes;
    const nextSeconds = nextMinutes * 60;
    const notice: PomodoroNotice = {
      id: crypto.randomUUID(),
      kind: 'break_complete',
      title: 'Descanso terminado',
      subtitle: `Bloque de enfoque de ${nextMinutes} min listo.`,
      nextPhase: 'focus',
      nextMinutes,
    };

    if (prefs.autoStartNext) {
      const startedDate = new Date(nowMs);
      const effectiveBook = resolveEffectiveBook(
        state.readerBook,
        state.manualBookOverrideInReader,
      );
      set({
        phase: 'focus',
        status: 'running',
        plannedSeconds: nextSeconds,
        remainingSeconds: nextSeconds,
        targetEndMs: nowMs + nextSeconds * 1000,
        accumulatedSeconds: 0,
        segmentStartedMs: nowMs,
        lastTickMs: nowMs,
        sessionStartedAtIso: startedDate.toISOString(),
        sessionLocalDate: formatLocalDateKey(startedDate),
        sessionLocalHour: startedDate.getHours(),
        sessionItemId: effectiveBook?.id ?? null,
        sessionItemTitle: effectiveBook?.title ?? null,
        notice,
      });
    } else {
      set({
        phase: 'focus',
        status: 'idle',
        plannedSeconds: nextSeconds,
        remainingSeconds: nextSeconds,
        targetEndMs: null,
        accumulatedSeconds: 0,
        segmentStartedMs: null,
        lastTickMs: null,
        sessionStartedAtIso: null,
        sessionLocalDate: null,
        sessionLocalHour: null,
        sessionItemId: null,
        sessionItemTitle: null,
        notice,
      });
    }

    return null;
  },

  preparePartialSession: (nowMs = Date.now()) => {
    const state = get();
    const effectiveNowMs = resolveEffectiveNowMs(state, nowMs);
    const elapsed = computeElapsedFocusSeconds(state, nowMs);
    if (state.phase !== 'focus' || state.status === 'idle' || elapsed < 60) {
      return null;
    }

    const endedDate = new Date(effectiveNowMs);
    const payload: CreateStudySessionInput = {
      item_id: state.sessionItemId,
      phase: 'focus',
      planned_seconds: state.plannedSeconds,
      duration_seconds: elapsed,
      completed: false,
      started_at:
        state.sessionStartedAtIso ?? new Date(effectiveNowMs - elapsed * 1000).toISOString(),
      ended_at: endedDate.toISOString(),
      local_date: state.sessionLocalDate ?? formatLocalDateKey(endedDate),
      local_hour: state.sessionLocalHour ?? endedDate.getHours(),
    };

    if (state.status === 'running') {
      set({
        status: 'paused',
        accumulatedSeconds: elapsed,
        remainingSeconds: Math.max(1, state.plannedSeconds - elapsed),
        targetEndMs: null,
        segmentStartedMs: null,
        lastTickMs: null,
      });
    }

    return {
      payload,
      elapsedMinutes: Math.max(1, Math.round(elapsed / 60)),
    };
  },

  commitPartialSession: (elapsedMinutes) => {
    const prefs = usePreferencesStore.getState();
    const fullFocusSeconds = prefs.focusMinutes * 60;
    const safeMinutes = Math.max(1, Math.round(elapsedMinutes));
    set({
      phase: 'focus',
      status: 'idle',
      plannedSeconds: fullFocusSeconds,
      remainingSeconds: fullFocusSeconds,
      targetEndMs: null,
      accumulatedSeconds: 0,
      segmentStartedMs: null,
      lastTickMs: null,
      sessionStartedAtIso: null,
      sessionLocalDate: null,
      sessionLocalHour: null,
      sessionItemId: null,
      sessionItemTitle: null,
      notice: {
        id: crypto.randomUUID(),
        kind: 'saved_partial',
        title: 'Sesión guardada',
        subtitle: `${safeMinutes} min registrados en tus estadísticas.`,
      },
    });
  },

  saveAndFinishPartial: () => {
    const snapshot = get().preparePartialSession();
    if (!snapshot) return null;
    get().commitPartialSession(snapshot.elapsedMinutes);
    return snapshot.payload;
  },

  setReaderBook: (book) => {
    const state = get();
    const prevId = state.readerBook?.id ?? null;
    const nextId = book?.id ?? null;

    if (prevId === nextId) {
      if (book && state.readerBook?.title !== book.title) {
        set({ readerBook: book });
      }
      return;
    }

    set({
      readerBook: book,
      manualBookOverrideInReader: false,
    });
  },

  setLinkedBook: (book) => {
    usePreferencesStore.getState().setLinkedBookPref(book);
    const state = get();
    const updates: Partial<PomodoroSessionState> = {};

    if (state.readerBook) {
      updates.manualBookOverrideInReader = true;
    }

    if (state.status !== 'idle' && state.phase === 'focus') {
      updates.sessionItemId = book?.id ?? null;
      updates.sessionItemTitle = book?.title ?? null;
    }

    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },

  clearActiveBookLinks: () => {
    usePreferencesStore.getState().setLinkedBookPref(null);
    set({
      sessionItemId: null,
      sessionItemTitle: null,
      readerBook: null,
      manualBookOverrideInReader: false,
    });
  },

  clearDeletedBooks: (deletedIds) => {
    if (deletedIds.length === 0) return;
    usePreferencesStore.getState().clearDeletedLinkedBook(deletedIds);

    const deletedSet = new Set(deletedIds);
    const state = get();
    const updates: Partial<PomodoroSessionState> = {};

    if (state.sessionItemId && deletedSet.has(state.sessionItemId)) {
      updates.sessionItemId = null;
      updates.sessionItemTitle = null;
    }
    if (state.readerBook && deletedSet.has(state.readerBook.id)) {
      updates.readerBook = null;
      updates.manualBookOverrideInReader = false;
    }

    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },

  syncBookTitle: (itemId, title) => {
    usePreferencesStore.getState().syncLinkedBookTitle(itemId, title);
    const state = get();
    const updates: Partial<PomodoroSessionState> = {};
    if (state.sessionItemId === itemId && state.sessionItemTitle !== title) {
      updates.sessionItemTitle = title;
    }
    if (state.readerBook?.id === itemId && state.readerBook.title !== title) {
      updates.readerBook = { id: itemId, title };
    }
    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },

  applyPreset: (focusMinutes, shortBreakMinutes, longBreakMinutes) => {
    get().updateSettings({
      focusMinutes,
      shortBreakMinutes,
      longBreakMinutes,
    });
  },

  setCustomPhaseDuration: (totalSeconds) => {
    const state = get();
    if (state.status !== 'idle' || !Number.isFinite(totalSeconds)) {
      return;
    }
    const maxMinutes = POMODORO_PHASE_MAX_MINUTES[state.phase];
    const maxSeconds = maxMinutes * 60;
    const safeSeconds = Math.min(maxSeconds, Math.max(60, Math.round(totalSeconds)));
    const prefMinutes = clampMinutes(Math.floor(safeSeconds / 60), 1, maxMinutes);

    if (state.phase === 'focus') {
      usePreferencesStore.getState().setPomodoroPreferences({ focusMinutes: prefMinutes });
    } else if (state.phase === 'short_break') {
      usePreferencesStore.getState().setPomodoroPreferences({ shortBreakMinutes: prefMinutes });
    } else {
      usePreferencesStore.getState().setPomodoroPreferences({ longBreakMinutes: prefMinutes });
    }

    set({
      plannedSeconds: safeSeconds,
      remainingSeconds: safeSeconds,
    });
  },

  updateSettings: (patch) => {
    usePreferencesStore.getState().setPomodoroPreferences(patch);
    get().syncIdleDurationFromPrefs();
  },

  syncIdleDurationFromPrefs: () => {
    const state = get();
    if (state.status !== 'idle' || state.accumulatedSeconds !== 0) {
      return;
    }
    const prefs = usePreferencesStore.getState();
    const nextSeconds = getPhaseMinutes(state.phase, prefs) * 60;
    if (state.plannedSeconds !== nextSeconds || state.remainingSeconds !== nextSeconds) {
      set({
        plannedSeconds: nextSeconds,
        remainingSeconds: nextSeconds,
      });
    }
  },

  setNotice: (notice) => set({ notice }),

  dismissNotice: () => set({ notice: null }),
}));

usePreferencesStore.subscribe((state, prevState) => {
  if (
    state.focusMinutes !== prevState.focusMinutes ||
    state.shortBreakMinutes !== prevState.shortBreakMinutes ||
    state.longBreakMinutes !== prevState.longBreakMinutes
  ) {
    usePomodoroSessionStore.getState().syncIdleDurationFromPrefs();
  }
});
