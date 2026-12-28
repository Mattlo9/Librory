const RESUME_TIMEOUT_MS = 400;

let sharedAudioContext: AudioContext | null = null;
let suspendTimerId: number | null = null;
let chimeGeneration = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

async function resumeWithTimeout(
  ctx: AudioContext,
  isStillCurrent: () => boolean,
): Promise<boolean> {
  if (ctx.state === 'running') {
    return true;
  }
  if (ctx.state !== 'suspended') {
    return false;
  }

  let timeoutId: number | null = null;
  let timedOut = false;
  let resumePromise: Promise<void>;
  try {
    resumePromise = Promise.resolve(ctx.resume());
  } catch {
    return false;
  }

  try {
    await Promise.race([
      resumePromise,
      new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(() => {
          timedOut = true;
          resolve();
        }, RESUME_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }

  if (timedOut) {
    void resumePromise
      .then(() => {
        if (ctx.state === 'running' && isStillCurrent()) {
          void ctx.suspend().catch(() => {});
        }
      })
      .catch(() => {});
  }

  return (ctx.state as AudioContextState) === 'running';
}

function scheduleBellNote(
  ctx: AudioContext,
  baseTime: number,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain = 0.12,
): number {
  const startTime = baseTime + startOffsetSec;
  const stopOffsetSec = startOffsetSec + durationSec + 0.05;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(frequency, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- AudioNode mock in phase2.test.ts implements onended without addEventListener.
  osc.onended = () => {
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      // Ignore disconnect errors on already-cleaned nodes.
    }
  };

  osc.start(startTime);
  osc.stop(baseTime + stopOffsetSec);
  return stopOffsetSec;
}

/**
 * Plays a gentle synthesized bell chime using Web Audio API without external audio assets.
 * Uses a generation guard and resume timeout so rapid chimes never overlap or get suspended mid-play.
 */
export async function playPomodoroChime(kind: 'focus_complete' | 'break_complete'): Promise<void> {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const generation = ++chimeGeneration;
    if (suspendTimerId !== null) {
      window.clearTimeout(suspendTimerId);
      suspendTimerId = null;
    }

    const ready = await resumeWithTimeout(ctx, () => generation === chimeGeneration);
    if (!ready || generation !== chimeGeneration) {
      return;
    }

    const baseTime = ctx.currentTime;
    let lastEndOffsetSec: number;
    if (kind === 'focus_complete') {
      // Soft ascending C5 - E5 - G5 chime
      scheduleBellNote(ctx, baseTime, 523.25, 0, 0.55, 0.11);
      scheduleBellNote(ctx, baseTime, 659.25, 0.16, 0.65, 0.12);
      lastEndOffsetSec = scheduleBellNote(ctx, baseTime, 783.99, 0.32, 0.9, 0.12);
    } else {
      // Soft descending E5 - C5 chime
      scheduleBellNote(ctx, baseTime, 659.25, 0, 0.5, 0.1);
      lastEndOffsetSec = scheduleBellNote(ctx, baseTime, 523.25, 0.18, 0.75, 0.11);
    }

    const suspendDelayMs = Math.ceil((lastEndOffsetSec + 1.5) * 1000);
    suspendTimerId = window.setTimeout(() => {
      if (generation !== chimeGeneration) return;
      suspendTimerId = null;
      if (sharedAudioContext && sharedAudioContext.state === 'running') {
        void sharedAudioContext.suspend().catch(() => {});
      }
    }, suspendDelayMs);
  } catch {
    // Ignore audio context errors when autoplay or audio hardware is restricted.
  }
}

export function __resetPomodoroSoundForTest(): void {
  chimeGeneration += 1;
  if (suspendTimerId !== null && typeof window !== 'undefined') {
    window.clearTimeout(suspendTimerId);
  }
  suspendTimerId = null;
  sharedAudioContext = null;
}
