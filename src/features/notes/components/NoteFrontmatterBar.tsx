import { BookOpen, Folder, Hash, X } from 'lucide-react';
import { memo, type RefObject } from 'react';
import type { PomodoroBookOption } from '@/types/domain';

interface NoteFrontmatterBarProps {
  titleInputRef: RefObject<HTMLInputElement | null>;
  title: string;
  folder: string;
  itemId: string | null;
  tags: string[];
  tagInput: string;
  uniqueFolders: string[];
  bookOptions: PomodoroBookOption[];
  onTitleChange: (title: string) => void;
  onFolderChange: (folder: string) => void;
  onItemIdChange: (itemId: string | null) => void;
  onTagInputChange: (value: string) => void;
  onAddTag: (raw: string) => void;
  onRemoveTag: (tag: string) => void;
  onOpenItem: (itemId: string) => void;
  onOpenReader: (itemId: string) => void;
}

export const NoteFrontmatterBar = memo(function NoteFrontmatterBar({
  titleInputRef,
  title,
  folder,
  itemId,
  tags,
  tagInput,
  uniqueFolders,
  bookOptions,
  onTitleChange,
  onFolderChange,
  onItemIdChange,
  onTagInputChange,
  onAddTag,
  onRemoveTag,
  onOpenItem,
  onOpenReader,
}: NoteFrontmatterBarProps) {
  return (
    <div className="shrink-0 space-y-2.5 border-b border-border/60 px-6 py-3.5">
      <input
        ref={titleInputRef}
        type="text"
        value={title}
        onChange={(e) => onTitleChange(e.target.value)}
        placeholder="Título de la nota..."
        aria-label="Título de la nota"
        className="w-full bg-transparent font-sans text-xl font-semibold tracking-tight text-foreground placeholder:text-muted-foreground/50 outline-none"
      />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex items-center gap-1.5 rounded-md border border-border/70 bg-secondary/40 px-2 py-1">
          <Folder className="size-3 text-muted-foreground" />
          <input
            type="text"
            list="librory-note-folders"
            value={folder}
            onChange={(e) => onFolderChange(e.target.value)}
            placeholder="Carpeta (ej. Lecturas)"
            aria-label="Carpeta de la nota"
            className="w-36 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
          />
          <datalist id="librory-note-folders">
            {uniqueFolders.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </datalist>
        </div>

        <div className="flex items-center gap-1 rounded-md border border-border/70 bg-secondary/40 px-2 py-1">
          <BookOpen className="size-3 text-muted-foreground" />
          <select
            aria-label="Libro vinculado a la nota"
            value={itemId ?? ''}
            onChange={(e) => onItemIdChange(e.target.value || null)}
            className="max-w-48 bg-transparent text-xs text-foreground outline-none"
          >
            <option value="">Sin libro vinculado</option>
            {bookOptions.map((book) => (
              <option key={book.id} value={book.id}>
                {book.title}
              </option>
            ))}
          </select>
          {itemId ? (
            <button
              type="button"
              onClick={() => onOpenItem(itemId)}
              className="ml-1 rounded px-1 text-[10.5px] font-medium text-accent-brand hover:bg-accent-brand/10"
              title="Abrir ficha del libro"
            >
              Ficha
            </button>
          ) : null}
          {itemId ? (
            <button
              type="button"
              onClick={() => onOpenReader(itemId)}
              className="rounded px-1 text-[10.5px] font-medium text-accent-brand hover:bg-accent-brand/10"
              title="Abrir en lector integrado"
            >
              Leer
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-md bg-accent-brand/10 px-2 py-0.5 font-mono text-[11px] text-accent-brand"
            >
              <Hash className="size-2.5" />
              <span>{tag}</span>
              <button
                type="button"
                aria-label={`Quitar etiqueta ${tag}`}
                onClick={() => onRemoveTag(tag)}
                className="rounded-sm hover:text-foreground"
              >
                <X className="size-2.5" />
              </button>
            </span>
          ))}
          <input
            type="text"
            value={tagInput}
            onChange={(e) => onTagInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                onAddTag(tagInput);
              }
            }}
            onBlur={() => {
              if (tagInput.trim()) onAddTag(tagInput);
            }}
            placeholder="+ etiqueta"
            aria-label="Añadir etiqueta"
            className="h-6 w-24 rounded-md border border-dashed border-border/80 bg-transparent px-2 text-[11px] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-ring"
          />
        </div>
      </div>
    </div>
  );
});
