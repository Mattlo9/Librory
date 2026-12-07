let sharedAudioContext: AudioContext | null = null;
let suspendTimerId: number | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

function scheduleBellNote(
  ctx: AudioContext,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain = 0.12,
): number {
  const startTime = ctx.currentTime + startOffsetSec;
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

  osc.onended = () => {
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      // Ignore disconnect errors on already-cleaned nodes.
    }
  };

  osc.start(startTime);
  osc.stop(ctx.currentTime + stopOffsetSec);
  return stopOffsetSec;
}

/**
 * Plays a gentle synthesized bell chime using Web Audio API without external audio assets.
 * Awaits AudioContext resume before scheduling notes, disconnects nodes on completion,
 * and suspends the context ~1.5s after the last note so the OS audio thread idles cleanly.
 */
export async function playPomodoroChime(
  kind: 'focus_complete' | 'break_complete',
): Promise<void> {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    if (suspendTimerId !== null) {
      window.clearTimeout(suspendTimerId);
      suspendTimerId = null;
    }

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    let lastEndOffsetSec: number;
    if (kind === 'focus_complete') {
      // Soft ascending C5 - E5 - G5 chime
      scheduleBellNote(ctx, 523.25, 0, 0.55, 0.11);
      scheduleBellNote(ctx, 659.25, 0.16, 0.65, 0.12);
      lastEndOffsetSec = scheduleBellNote(ctx, 783.99, 0.32, 0.9, 0.12);
    } else {
      // Soft descending E5 - C5 chime
      scheduleBellNote(ctx, 659.25, 0, 0.5, 0.1);
      lastEndOffsetSec = scheduleBellNote(ctx, 523.25, 0.18, 0.75, 0.11);
    }

    const suspendDelayMs = Math.ceil((lastEndOffsetSec + 1.5) * 1000);
    suspendTimerId = window.setTimeout(() => {
      suspendTimerId = null;
      if (sharedAudioContext && sharedAudioContext.state === 'running') {
        void sharedAudioContext.suspend().catch(() => {});
      }
    }, suspendDelayMs);
  } catch {
    // Ignore audio context errors when autoplay or audio hardware is restricted.
  }
}
