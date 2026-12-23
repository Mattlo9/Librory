import { useCallback, useState } from 'react';
import { useCreateNote } from '@/features/notes/hooks/useNotes';
import { buildCompiledHighlightsNoteInput } from '@/features/notes/lib/compileHighlightsNote';
import { useNavigationStore } from '@/store/navigationStore';
import type { Highlight } from '@/types/domain';

export interface CompileHighlightsTarget {
  itemId: string;
  title: string;
  author?: string;
  highlights: readonly Highlight[];
}

/**
 * Creates a new linked note containing all compiled highlights for a book and opens it in NotesView.
 */
export function useCompileHighlightsToNote() {
  const createNote = useCreateNote();
  const openNote = useNavigationStore((s) => s.openNote);
  const [error, setError] = useState<string | null>(null);

  const compileToNote = useCallback(
    async (target: CompileHighlightsTarget) => {
      if (target.highlights.length === 0 || createNote.isPending) {
        return null;
      }
      setError(null);
      try {
        const input = buildCompiledHighlightsNoteInput(target);
        const created = await createNote.mutateAsync(input);
        openNote(created.id);
        return created;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'No se pudo compilar la nota de subrayados.';
        setError(message);
        return null;
      }
    },
    [createNote, openNote],
  );

  return {
    compileToNote,
    isPending: createNote.isPending,
    error,
  };
}
