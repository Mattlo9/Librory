import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { formatLocalDateKey } from '@/services/studySessionRepository';
import { createDedupLocalStorage } from '@/store/persistStorage';
import type { CreateStudySessionInput, PomodoroPhase } from '@/types/domain';

export type PomodoroStatus = 'idle' | 'running' | 'paused';

export const POMODORO_SLEEP_GAP_MS = 120_000;

export const POMODORO_PHASE_MAX_MINUTES: Record<PomodoroPhase, number> = {
  focus: 240,
  short_break: 60,
  long_break: 90,
};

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

interface PomodoroState {
  // Persisted preferences
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
  soundEnabled: boolean;
  autoStartNext: boolean;
  linkedItemId: string | null;
  linkedItemTitle: string | null;

  // Ephemeral runtime state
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

  // Actions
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
  applyPreset: (
    focusMinutes: number,
    shortBreakMinutes: number,
    longBreakMinutes: number,
  ) => void;
  setCustomPhaseDuration: (totalSeconds: number) => void;
  updateSettings: (patch: PomodoroSettingsPatch) => void;
  setNotice: (notice: PomodoroNotice | null) => void;
  dismissNotice: () => void;
}

function clampMinutes(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function getPhaseMinutes(
  phase: PomodoroPhase,
  prefs: Pick<
    PomodoroState,
    'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes'
  >,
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
  state: Pick<
    PomodoroState,
    | 'readerBook'
    | 'manualBookOverrideInReader'
    | 'linkedItemId'
    | 'linkedItemTitle'
  >,
): PomodoroBookRef | null {
  if (state.readerBook && !state.manualBookOverrideInReader) {
    return state.readerBook;
  }
  if (state.linkedItemId && state.linkedItemTitle) {
    return { id: state.linkedItemId, title: state.linkedItemTitle };
  }
  return null;
}

function computeElapsedFocusSeconds(
  state: Pick<
    PomodoroState,
    | 'phase'
    | 'status'
    | 'plannedSeconds'
    | 'accumulatedSeconds'
    | 'segmentStartedMs'
  >,
  nowMs: number,
): number {
  if (state.phase !== 'focus' || state.status === 'idle') {
    return 0;
  }
  const liveDelta =
    state.status === 'running' && state.segmentStartedMs !== null
      ? Math.max(0, Math.floor((nowMs - state.segmentStartedMs) / 1000))
      : 0;
  return Math.min(state.plannedSeconds, state.accumulatedSeconds + liveDelta);
}

export const usePomodoroStore = create<PomodoroState>()(
  persist(
    (set, get) => ({
      focusMinutes: 25,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      cyclesBeforeLongBreak: 4,
      soundEnabled: true,
      autoStartNext: false,
      linkedItemId: null,
      linkedItemTitle: null,

      phase: 'focus',
      status: 'idle',
      remainingSeconds: 25 * 60,
      plannedSeconds: 25 * 60,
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

      getEffectiveBook: () => resolveEffectiveBook(get()),

      getElapsedFocusSeconds: (nowMs = Date.now()) =>
        computeElapsedFocusSeconds(get(), nowMs),

      start: () => {
        const state = get();
        if (state.status === 'running') return;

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

        const fallbackSeconds = getPhaseMinutes(state.phase, state) * 60;
        const plannedSeconds =
          Number.isFinite(state.plannedSeconds) && state.plannedSeconds >= 60
            ? Math.round(state.plannedSeconds)
            : fallbackSeconds;
        const effectiveBook = resolveEffectiveBook(state);
        const nowDate = new Date(nowMs);

        set({
          status: 'running',
          plannedSeconds,
          remainingSeconds: plannedSeconds,
          targetEndMs: nowMs + plannedSeconds * 1000,
          accumulatedSeconds: 0,
          segmentStartedMs: nowMs,
          lastTickMs: nowMs,
          sessionStartedAtIso:
            state.phase === 'focus' ? nowDate.toISOString() : null,
          sessionLocalDate:
            state.phase === 'focus' ? formatLocalDateKey(nowDate) : null,
          sessionLocalHour:
            state.phase === 'focus' ? nowDate.getHours() : null,
          sessionItemId:
            state.phase === 'focus' ? (effectiveBook?.id ?? null) : null,
          sessionItemTitle:
            state.phase === 'focus' ? (effectiveBook?.title ?? null) : null,
          notice: null,
        });
      },

      pause: () => {
        const state = get();
        if (state.status !== 'running') return;

        const nowMs = Date.now();
        const maxRemaining = Math.max(
          1,
          state.plannedSeconds - state.accumulatedSeconds,
        );
        const nextRemaining =
          state.targetEndMs !== null
            ? Math.min(
                maxRemaining,
                Math.max(1, Math.round((state.targetEndMs - nowMs) / 1000)),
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
        const fullSeconds = getPhaseMinutes(state.phase, state) * 60;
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
        const state = get();
        const fullSeconds = getPhaseMinutes(phase, state) * 60;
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
        const nextPhase: PomodoroPhase =
          state.phase === 'focus'
            ? (state.completedFocusCycles + 1) % state.cyclesBeforeLongBreak ===
              0
              ? 'long_break'
              : 'short_break'
            : 'focus';
        const fullSeconds = getPhaseMinutes(nextPhase, state) * 60;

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

        const tickGapMs =
          state.lastTickMs !== null ? Math.max(0, nowMs - state.lastTickMs) : 0;
        const overdueMs = nowMs - state.targetEndMs;

        if (tickGapMs > POMODORO_SLEEP_GAP_MS || overdueMs > POMODORO_SLEEP_GAP_MS) {
          if (state.phase === 'focus') {
            const preSleepMs = state.lastTickMs ?? state.segmentStartedMs ?? nowMs;
            const preSleepElapsed = computeElapsedFocusSeconds(state, preSleepMs);
            const safeAccumulated = Math.min(
              Math.max(0, state.plannedSeconds - 1),
              preSleepElapsed,
            );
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
            const nextMinutes = state.focusMinutes;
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
            Math.min(
              state.plannedSeconds,
              Math.ceil((state.targetEndMs - preSleepMs) / 1000),
            ),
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

        const nextRemaining = Math.max(
          0,
          Math.ceil((state.targetEndMs - nowMs) / 1000),
        );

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
          const localDate =
            state.sessionLocalDate ?? formatLocalDateKey(endedDate);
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
            nextCycles % state.cyclesBeforeLongBreak === 0
              ? 'long_break'
              : 'short_break';
          const nextMinutes = getPhaseMinutes(nextPhase, state);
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
            status: state.autoStartNext ? 'running' : 'idle',
            plannedSeconds: nextSeconds,
            remainingSeconds: nextSeconds,
            targetEndMs: state.autoStartNext ? nowMs + nextSeconds * 1000 : null,
            accumulatedSeconds: 0,
            segmentStartedMs: state.autoStartNext ? nowMs : null,
            lastTickMs: state.autoStartNext ? nowMs : null,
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

        const nextMinutes = state.focusMinutes;
        const nextSeconds = nextMinutes * 60;
        const notice: PomodoroNotice = {
          id: crypto.randomUUID(),
          kind: 'break_complete',
          title: 'Descanso terminado',
          subtitle: `Bloque de enfoque de ${nextMinutes} min listo.`,
          nextPhase: 'focus',
          nextMinutes,
        };

        if (state.autoStartNext) {
          const startedDate = new Date(nowMs);
          const effectiveBook = resolveEffectiveBook(state);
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
        const elapsed = computeElapsedFocusSeconds(state, nowMs);
        if (state.phase !== 'focus' || state.status === 'idle' || elapsed < 60) {
          return null;
        }

        const endedDate = new Date(nowMs);
        const payload: CreateStudySessionInput = {
          item_id: state.sessionItemId,
          phase: 'focus',
          planned_seconds: state.plannedSeconds,
          duration_seconds: elapsed,
          completed: false,
          started_at:
            state.sessionStartedAtIso ??
            new Date(nowMs - elapsed * 1000).toISOString(),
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
        const state = get();
        const fullFocusSeconds = state.focusMinutes * 60;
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
        const state = get();
        const updates: Partial<PomodoroState> = {
          linkedItemId: book?.id ?? null,
          linkedItemTitle: book?.title ?? null,
        };

        if (state.readerBook) {
          updates.manualBookOverrideInReader = true;
        }

        if (state.status !== 'idle' && state.phase === 'focus') {
          updates.sessionItemId = book?.id ?? null;
          updates.sessionItemTitle = book?.title ?? null;
        }

        set(updates);
      },

      clearDeletedBooks: (deletedIds) => {
        if (deletedIds.length === 0) return;
        const deletedSet = new Set(deletedIds);
        const state = get();
        const updates: Partial<PomodoroState> = {};

        if (state.linkedItemId && deletedSet.has(state.linkedItemId)) {
          updates.linkedItemId = null;
          updates.linkedItemTitle = null;
        }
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
        const safeSeconds = Math.min(
          maxSeconds,
          Math.max(60, Math.round(totalSeconds)),
        );
        const prefMinutes = clampMinutes(
          Math.floor(safeSeconds / 60),
          1,
          maxMinutes,
        );

        const updates: Partial<PomodoroState> = {
          plannedSeconds: safeSeconds,
          remainingSeconds: safeSeconds,
        };

        if (state.phase === 'focus') {
          updates.focusMinutes = prefMinutes;
        } else if (state.phase === 'short_break') {
          updates.shortBreakMinutes = prefMinutes;
        } else {
          updates.longBreakMinutes = prefMinutes;
        }

        set(updates);
      },

      updateSettings: (patch) => {
        const state = get();
        const nextFocus =
          patch.focusMinutes !== undefined
            ? clampMinutes(patch.focusMinutes, 1, POMODORO_PHASE_MAX_MINUTES.focus)
            : state.focusMinutes;
        const nextShort =
          patch.shortBreakMinutes !== undefined
            ? clampMinutes(
                patch.shortBreakMinutes,
                1,
                POMODORO_PHASE_MAX_MINUTES.short_break,
              )
            : state.shortBreakMinutes;
        const nextLong =
          patch.longBreakMinutes !== undefined
            ? clampMinutes(
                patch.longBreakMinutes,
                1,
                POMODORO_PHASE_MAX_MINUTES.long_break,
              )
            : state.longBreakMinutes;
        const nextCycles =
          patch.cyclesBeforeLongBreak !== undefined
            ? clampMinutes(patch.cyclesBeforeLongBreak, 2, 8)
            : state.cyclesBeforeLongBreak;

        const updates: Partial<PomodoroState> = {
          focusMinutes: nextFocus,
          shortBreakMinutes: nextShort,
          longBreakMinutes: nextLong,
          cyclesBeforeLongBreak: nextCycles,
          soundEnabled: patch.soundEnabled ?? state.soundEnabled,
          autoStartNext: patch.autoStartNext ?? state.autoStartNext,
        };

        if (state.status === 'idle' && state.accumulatedSeconds === 0) {
          const nextSeconds =
            getPhaseMinutes(state.phase, {
              focusMinutes: nextFocus,
              shortBreakMinutes: nextShort,
              longBreakMinutes: nextLong,
            }) * 60;
          updates.plannedSeconds = nextSeconds;
          updates.remainingSeconds = nextSeconds;
        }

        set(updates);
      },

      setNotice: (notice) => set({ notice }),

      dismissNotice: () => set({ notice: null }),
    }),
    {
      name: 'librory-pomodoro-v1',
      version: 1,
      storage: createDedupLocalStorage(),
      partialize: (state) => ({
        focusMinutes: state.focusMinutes,
        shortBreakMinutes: state.shortBreakMinutes,
        longBreakMinutes: state.longBreakMinutes,
        cyclesBeforeLongBreak: state.cyclesBeforeLongBreak,
        soundEnabled: state.soundEnabled,
        autoStartNext: state.autoStartNext,
        linkedItemId: state.linkedItemId,
        linkedItemTitle: state.linkedItemTitle,
      }),
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return currentState;
        }
        const raw = persistedState as Record<string, unknown>;
        const focusMinutes =
          typeof raw.focusMinutes === 'number'
            ? clampMinutes(raw.focusMinutes, 1, POMODORO_PHASE_MAX_MINUTES.focus)
            : currentState.focusMinutes;
        const shortBreakMinutes =
          typeof raw.shortBreakMinutes === 'number'
            ? clampMinutes(raw.shortBreakMinutes, 1, 60)
            : currentState.shortBreakMinutes;
        const longBreakMinutes =
          typeof raw.longBreakMinutes === 'number'
            ? clampMinutes(raw.longBreakMinutes, 1, 90)
            : currentState.longBreakMinutes;
        const cyclesBeforeLongBreak =
          typeof raw.cyclesBeforeLongBreak === 'number'
            ? clampMinutes(raw.cyclesBeforeLongBreak, 2, 8)
            : currentState.cyclesBeforeLongBreak;
        const soundEnabled =
          typeof raw.soundEnabled === 'boolean'
            ? raw.soundEnabled
            : currentState.soundEnabled;
        const autoStartNext =
          typeof raw.autoStartNext === 'boolean'
            ? raw.autoStartNext
            : currentState.autoStartNext;
        const linkedItemId =
          typeof raw.linkedItemId === 'string' && raw.linkedItemId.length <= 80
            ? raw.linkedItemId
            : null;
        const linkedItemTitle =
          linkedItemId && typeof raw.linkedItemTitle === 'string'
            ? raw.linkedItemTitle.slice(0, 512)
            : null;
        const fullSeconds = focusMinutes * 60;

        return {
          ...currentState,
          focusMinutes,
          shortBreakMinutes,
          longBreakMinutes,
          cyclesBeforeLongBreak,
          soundEnabled,
          autoStartNext,
          linkedItemId,
          linkedItemTitle,
          plannedSeconds: fullSeconds,
          remainingSeconds: fullSeconds,
        };
      },
    },
  ),
);
