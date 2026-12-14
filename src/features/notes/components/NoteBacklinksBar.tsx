import { Link2 } from 'lucide-react';
import { memo } from 'react';
import { useNoteBacklinks } from '@/features/notes/hooks/useNotes';

interface NoteBacklinksBarProps {
  noteId: string;
  noteTitle: string;
  onSelectNote: (noteId: string) => void;
}

export const NoteBacklinksBar = memo(function NoteBacklinksBar({
  noteId,
  noteTitle,
  onSelectNote,
}: NoteBacklinksBarProps) {
  const backlinksQuery = useNoteBacklinks(noteId, noteTitle);
  const backlinks = backlinksQuery.data ?? [];

  if (backlinks.length === 0) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 bg-secondary/20 px-6 py-2 text-xs">
      <span className="font-medium text-muted-foreground">Mencionada en:</span>
      {backlinks.map((source) => (
        <button
          key={source.id}
          type="button"
          onClick={() => onSelectNote(source.id)}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-accent-brand/50 hover:text-accent-brand"
        >
          <Link2 className="size-3 text-accent-brand" />
          <span>{source.title}</span>
        </button>
      ))}
    </div>
  );
});
