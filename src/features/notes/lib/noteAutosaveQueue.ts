import type { UpdateNoteInput } from '@/types/domain';

export type NoteAutosaveStatus = 'saved' | 'pending' | 'saving' | 'error';

export interface NoteAutosaveQueueOptions {
  persist: (noteId: string, patch: UpdateNoteInput) => Promise<unknown>;
  onOptimisticPatch?: (noteId: string, patch: UpdateNoteInput) => void;
  onStatusChange?: (status: NoteAutosaveStatus) => void;
  onError?: (noteId: string, error: unknown) => void;
}

/**
 * Per-note serialized autosave queue. Guarantees at most one in-flight persistence
 * call per note ID while coalescing rapid keystrokes into the next sequential write.
 */
export class NoteAutosaveQueue {
  private readonly persist: NoteAutosaveQueueOptions['persist'];
  private readonly onOptimisticPatch?: NoteAutosaveQueueOptions['onOptimisticPatch'];
  private readonly onStatusChange?: NoteAutosaveQueueOptions['onStatusChange'];
  private readonly onError?: NoteAutosaveQueueOptions['onError'];

  private readonly dirtyById = new Map<string, UpdateNoteInput>();
  private readonly inFlightById = new Map<string, Promise<void>>();
  private readonly errorById = new Set<string>();
  private readonly discardedIds = new Set<string>();

  constructor(options: NoteAutosaveQueueOptions) {
    this.persist = options.persist;
    this.onOptimisticPatch = options.onOptimisticPatch;
    this.onStatusChange = options.onStatusChange;
    this.onError = options.onError;
  }

  enqueue(noteId: string, patch: UpdateNoteInput): void {
    this.discardedIds.delete(noteId);
    this.errorById.delete(noteId);
    const prev = this.dirtyById.get(noteId) ?? {};
    this.dirtyById.set(noteId, { ...prev, ...patch });
    this.emitStatus();
  }

  getPendingPatch(noteId: string): UpdateNoteInput | undefined {
    return this.dirtyById.get(noteId);
  }

  getNoteStatus(noteId: string): NoteAutosaveStatus {
    if (this.inFlightById.has(noteId)) return 'saving';
    if (this.errorById.has(noteId)) return 'error';
    if (this.dirtyById.has(noteId)) return 'pending';
    return 'saved';
  }

  hasPendingWork(): boolean {
    return this.dirtyById.size > 0 || this.inFlightById.size > 0;
  }

  flushNote(noteId: string): Promise<void> {
    const existing = this.inFlightById.get(noteId);
    if (existing) {
      return existing;
    }

    if (!this.dirtyById.has(noteId) || this.discardedIds.has(noteId)) {
      return Promise.resolve();
    }

    const run = (async () => {
      while (!this.discardedIds.has(noteId)) {
        const patch = this.dirtyById.get(noteId);
        if (!patch) break;

        this.dirtyById.delete(noteId);
        this.errorById.delete(noteId);
        this.onOptimisticPatch?.(noteId, patch);

        try {
          await this.persist(noteId, patch);
          this.errorById.delete(noteId);
        } catch (error) {
          if (!this.discardedIds.has(noteId)) {
            const newerPatch = this.dirtyById.get(noteId);
            this.dirtyById.set(
              noteId,
              newerPatch ? { ...patch, ...newerPatch } : patch,
            );
            this.errorById.add(noteId);
            this.onError?.(noteId, error);
          }
          break;
        }
      }
    })().finally(() => {
      this.inFlightById.delete(noteId);
      this.emitStatus();
    });

    this.inFlightById.set(noteId, run);
    this.emitStatus();
    return run;
  }

  async flushAll(): Promise<void> {
    const ids = new Set<string>([
      ...this.dirtyById.keys(),
      ...this.inFlightById.keys(),
    ]);
    if (ids.size === 0) return;
    await Promise.all(Array.from(ids, (id) => this.flushNote(id)));
  }

  async discardAndWait(noteId: string): Promise<void> {
    this.discardedIds.add(noteId);
    this.dirtyById.delete(noteId);
    this.errorById.delete(noteId);

    const inFlight = this.inFlightById.get(noteId);
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        // Ignore persistence errors for a note that is being deleted.
      }
    }

    this.emitStatus();
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.computeGlobalStatus());
  }

  private computeGlobalStatus(): NoteAutosaveStatus {
    if (this.inFlightById.size > 0) return 'saving';
    if (this.errorById.size > 0) return 'error';
    if (this.dirtyById.size > 0) return 'pending';
    return 'saved';
  }
}
