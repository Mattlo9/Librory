import {
  Bold,
  CheckSquare,
  Code,
  Columns2,
  Copy,
  Download,
  Eye,
  FileDown,
  FolderOutput,
  Heading1,
  Heading2,
  Italic,
  Link2,
  List,
  Pencil,
  Pin,
  Quote,
  Trash2,
} from 'lucide-react';
import { memo, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { NoteBacklinksBar } from '@/features/notes/components/NoteBacklinksBar';
import { NoteFrontmatterBar } from '@/features/notes/components/NoteFrontmatterBar';
import { NoteHighlightInsertPopover } from '@/features/notes/components/NoteHighlightInsertPopover';
import type { NoteAutosaveStatus } from '@/features/notes/lib/noteAutosaveQueue';
import { cn } from '@/lib/utils';
import type { PomodoroBookOption } from '@/types/domain';

export type NoteEditorViewMode = 'edit' | 'split' | 'preview';

export interface NoteDraft {
  id: string;
  title: string;
  content: string;
  folder: string;
  tags: string[];
  itemId: string | null;
}

interface NoteEditorPaneProps {
  noteId: string;
  isPinned: boolean;
  draft: NoteDraft;
  deferredPreviewContent: string;
  viewMode: NoteEditorViewMode;
  saveStatus: NoteAutosaveStatus;
  tagInput: string;
  uniqueFolders: string[];
  bookOptions: PomodoroBookOption[];
  existingTitles: Set<string>;
  titleInputRef: RefObject<HTMLInputElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onViewModeChange: (mode: NoteEditorViewMode) => void;
  onRetrySave: () => void;
  onTogglePin: () => void;
  onExportSingle: () => void;
  onCopyMarkdown: () => void;
  onExportVault: () => void;
  onRequestDelete: () => void;
  onPatchDraft: (patch: Partial<Omit<NoteDraft, 'id'>>) => void;
  onTagInputChange: (value: string) => void;
  onAddTag: (raw: string) => void;
  onRemoveTag: (tag: string) => void;
  onInsertText: (
    snippet: string,
    wrapSelection?: { before: string; after: string },
  ) => void;
  onWikilinkClick: (target: string) => void;
  onToggleChecklist: (lineIndex: number, checked: boolean) => void;
  onOpenItem: (itemId: string) => void;
  onOpenReader: (itemId: string) => void;
  onSelectNote: (noteId: string) => void;
}

export const NoteEditorPane = memo(function NoteEditorPane({
  noteId,
  isPinned,
  draft,
  deferredPreviewContent,
  viewMode,
  saveStatus,
  tagInput,
  uniqueFolders,
  bookOptions,
  existingTitles,
  titleInputRef,
  textareaRef,
  onViewModeChange,
  onRetrySave,
  onTogglePin,
  onExportSingle,
  onCopyMarkdown,
  onExportVault,
  onRequestDelete,
  onPatchDraft,
  onTagInputChange,
  onAddTag,
  onRemoveTag,
  onInsertText,
  onWikilinkClick,
  onToggleChecklist,
  onOpenItem,
  onOpenReader,
  onSelectNote,
}: NoteEditorPaneProps) {
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-3">
          <div
            role="tablist"
            aria-label="Modo del editor"
            className="inline-flex items-center gap-0.5 rounded-lg border border-border/60 bg-secondary/50 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'edit'}
              onClick={() => onViewModeChange('edit')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'edit'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Pencil className="size-3" />
              <span>Editar</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'split'}
              onClick={() => onViewModeChange('split')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'split'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Columns2 className="size-3" />
              <span>Dividido</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'preview'}
              onClick={() => onViewModeChange('preview')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'preview'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Eye className="size-3" />
              <span>Vista previa</span>
            </button>
          </div>

          {saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              className="font-mono text-[11px] text-destructive hover:underline"
            >
              Error al guardar · Reintentar
            </button>
          ) : (
            <span className="font-mono text-[11px] text-muted-foreground">
              {saveStatus === 'saving'
                ? 'Guardando...'
                : saveStatus === 'pending'
                  ? 'Sin guardar'
                  : 'Guardado'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant={isPinned ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={isPinned ? 'Desfijar nota' : 'Fijar nota arriba'}
            aria-label="Fijar nota"
            onClick={onTogglePin}
          >
            <Pin className={cn('size-3.5', isPinned && 'text-accent-brand')} />
          </Button>

          {draft.itemId ? (
            <NoteHighlightInsertPopover
              itemId={draft.itemId}
              onInsertSnippet={(snippet) => onInsertText(snippet)}
            />
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="xs" className="gap-1.5">
                <Download className="size-3.5" />
                <span>Exportar</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem className="text-xs" onSelect={onExportSingle}>
                <FileDown className="size-3.5" />
                <span>Exportar nota (.md)</span>
              </DropdownMenuItem>
              <DropdownMenuItem className="text-xs" onSelect={onCopyMarkdown}>
                <Copy className="size-3.5" />
                <span>Copiar Markdown (Obsidian)</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-xs" onSelect={onExportVault}>
                <FolderOutput className="size-3.5" />
                <span>Exportar bóveda completa...</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Eliminar nota"
            title="Eliminar nota"
            onClick={onRequestDelete}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      <NoteFrontmatterBar
        titleInputRef={titleInputRef}
        title={draft.title}
        folder={draft.folder}
        itemId={draft.itemId}
        tags={draft.tags}
        tagInput={tagInput}
        uniqueFolders={uniqueFolders}
        bookOptions={bookOptions}
        onTitleChange={(title) => onPatchDraft({ title })}
        onFolderChange={(folder) => onPatchDraft({ folder })}
        onItemIdChange={(itemId) => onPatchDraft({ itemId })}
        onTagInputChange={onTagInputChange}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        onOpenItem={onOpenItem}
        onOpenReader={onOpenReader}
      />

      {viewMode !== 'preview' ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/50 bg-secondary/20 px-6 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Encabezado 1"
            onClick={() => onInsertText('# ')}
          >
            <Heading1 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Encabezado 2"
            onClick={() => onInsertText('## ')}
          >
            <Heading2 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Negrita"
            onClick={() => onInsertText('texto', { before: '**', after: '**' })}
          >
            <Bold className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Cursiva"
            onClick={() => onInsertText('texto', { before: '*', after: '*' })}
          >
            <Italic className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Cita"
            onClick={() => onInsertText('> ')}
          >
            <Quote className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Lista"
            onClick={() => onInsertText('- ')}
          >
            <List className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Checklist"
            onClick={() => onInsertText('- [ ] ')}
          >
            <CheckSquare className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Bloque de código"
            onClick={() =>
              onInsertText('código', { before: '\n```\n', after: '\n```\n' })
            }
          >
            <Code className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title="Insertar enlace interno [[Wikilink]]"
            onClick={() =>
              onInsertText('Nombre de nota', { before: '[[', after: ']]' })
            }
            className="gap-1 px-2 font-mono text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Link2 className="size-3" />
            <span>[[Wikilink]]</span>
          </Button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          className={cn(
            'h-full',
            viewMode === 'split' &&
              'grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0',
          )}
        >
          {viewMode !== 'preview' ? (
            <textarea
              ref={textareaRef}
              value={draft.content}
              onChange={(e) => onPatchDraft({ content: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  onInsertText('  ');
                }
              }}
              placeholder="Escribe tus notas en Markdown... Usa [[Nombre de nota]] para enlazar notas o - [ ] para checklists."
              aria-label="Contenido Markdown de la nota"
              className="scrollbar-subtle h-full w-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground/50 outline-none"
            />
          ) : null}

          {viewMode !== 'edit' ? (
            <div className="scrollbar-subtle h-full overflow-y-auto px-6 py-5">
              <div className="mx-auto max-w-3xl">
                {deferredPreviewContent.trim() ? (
                  <MarkdownPreview
                    content={deferredPreviewContent}
                    variant="document"
                    existingNoteTitles={existingTitles}
                    onWikilinkClick={onWikilinkClick}
                    onToggleChecklist={onToggleChecklist}
                  />
                ) : (
                  <p className="text-xs italic text-muted-foreground">
                    Esta nota aún no tiene contenido. Empieza a escribir en
                    Markdown para ver la vista previa.
                  </p>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <NoteBacklinksBar
        noteId={noteId}
        noteTitle={draft.title}
        onSelectNote={onSelectNote}
      />
    </>
  );
});
