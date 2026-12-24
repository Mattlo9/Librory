import { Check, Copy, Quote } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  CITATION_FORMAT_LABELS,
  copyTextToClipboard,
  formatCitation,
  type CitationSource,
} from '@/lib/citations';
import { cn } from '@/lib/utils';
import { usePreferencesStore } from '@/store/preferencesStore';
import { CITATION_FORMATS } from '@/types/domain';

interface CitationCopyPopoverProps {
  item: CitationSource;
}

/**
 * Compact popover that previews and copies a library item's citation in APA 7, MLA 9, or BibTeX.
 * Remembers the user's last selected citation format in preferencesStore.
 */
export const CitationCopyPopover = memo(function CitationCopyPopover({
  item,
}: CitationCopyPopoverProps) {
  const citationFormat = usePreferencesStore((s) => s.citationFormat);
  const setCitationFormat = usePreferencesStore((s) => s.setCitationFormat);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const citationText = useMemo(
    () => formatCitation(item, citationFormat),
    [item, citationFormat],
  );

  const missingHints: string[] = [];
  if (!item.author.trim()) missingHints.push('autor');
  if (!item.publication_year) missingHints.push('año');

  async function handleCopy() {
    setCopyError(false);
    const ok = await copyTextToClipboard(citationText);
    if (!ok) {
      setCopyError(true);
      return;
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1800);
  }

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          setCopied(false);
          setCopyError(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="xs">
          <Quote className="size-3" />
          Copiar cita
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-96 max-w-[calc(100vw-2rem)] space-y-3 p-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            Cita bibliográfica
          </span>
          <div
            role="group"
            aria-label="Formato de cita"
            className="flex items-center gap-0.5 rounded-md border border-border bg-secondary/50 p-0.5"
          >
            {CITATION_FORMATS.map((fmt) => {
              const active = citationFormat === fmt;
              return (
                <button
                  key={fmt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setCitationFormat(fmt);
                    setCopied(false);
                    setCopyError(false);
                  }}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {CITATION_FORMAT_LABELS[fmt]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="max-h-44 overflow-auto rounded-lg border border-border bg-secondary/35 p-2.5">
          {citationFormat === 'bibtex' ? (
            <pre className="select-all whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground">
              {citationText}
            </pre>
          ) : (
            <p className="select-all break-words text-xs leading-relaxed text-foreground">
              {citationText}
            </p>
          )}
        </div>

        {missingHints.length > 0 ? (
          <p className="text-[11px] text-muted-foreground">
            Falta {missingHints.join(' y ')} en la ficha para completar la cita.
          </p>
        ) : null}

        {copyError ? (
          <p role="alert" className="text-[11px] text-destructive">
            No se pudo acceder al portapapeles. Selecciona el texto y copia manualmente.
          </p>
        ) : null}

        <div className="flex justify-end">
          <Button
            type="button"
            size="xs"
            onClick={() => void handleCopy()}
            className="gap-1.5"
          >
            {copied ? (
              <>
                <Check className="size-3" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="size-3" />
                Copiar {CITATION_FORMAT_LABELS[citationFormat]}
              </>
            )}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
});
