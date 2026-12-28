import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Clipboard,
  ClipboardPaste,
  FileText,
  Folder,
  Globe,
  Hash,
  Image as ImageIcon,
  Link2,
  ListTree,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { TypographicCover } from '@/components/ui/typographic-cover';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { ITEM_STATUS_LABELS } from '@/lib/text';
import { cn } from '@/lib/utils';
import { getDisplayDomain, isSafeHttpUrl } from '@/lib/validation';
import { invalidateBookImport, invalidateBookIndexed } from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import {
  buildArticleFromManualInput,
  extractReadableArticleFromHtml,
  type ExtractedWebArticle,
} from '@/services/articleExtractor';
import { findItemsBySourceUrl } from '@/services/bookRepository';
import { fetchWebArticleHtml, fetchWebImagePreview } from '@/services/fileService';
import { saveWebArticleToLibrary } from '@/services/webArticleService';
import { useNavigationStore } from '@/store/navigationStore';
import {
  ITEM_STATUSES,
  type ItemStatus,
  type LibraryItem,
  type ShelfWithCount,
  type TagWithCount,
} from '@/types/domain';

interface SaveArticleDialogProps {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
}

type InputTab = 'url' | 'manual';
type DialogStep = 'input' | 'preview';

function detectRasterMimeFromMagic(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  return 'image/jpeg';
}

function shouldSuggestManualTab(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('429') ||
    lower.includes('paywall') ||
    lower.includes('anti-bot') ||
    lower.includes('pegar contenido') ||
    lower.includes('javascript')
  );
}

function DuplicateUrlBanner({
  matches,
  onOpenExisting,
}: {
  matches: LibraryItem[];
  onOpenExisting: (itemId: string) => void;
}) {
  if (matches.length === 0) return null;
  const first = matches[0];
  if (!first) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/10 dark:text-amber-200"
    >
      <div className="flex min-w-0 items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0">
          <p className="font-medium">Este artículo ya está en tu biblioteca</p>
          <p className="truncate opacity-85">
            «{first.title}» — puedes abrirlo o guardar una copia nueva.
          </p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => onOpenExisting(first.id)}
        className="shrink-0 border-amber-500/40 bg-background/80 text-foreground hover:bg-background"
      >
        <BookOpen className="size-3" />
        Abrir existente
      </Button>
    </div>
  );
}

function SaveArticleDialogContent({
  shelves,
  tags,
  onClose,
  onBusyChange,
}: SaveArticleDialogProps & {
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const openReader = useNavigationStore((s) => s.openReader);

  const [step, setStep] = useState<DialogStep>('input');
  const [inputTab, setInputTab] = useState<InputTab>('url');

  // Step 1 fields
  const [urlInput, setUrlInput] = useState('');
  const [clipboardDetected, setClipboardDetected] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [manualTitle, setManualTitle] = useState('');
  const [manualAuthor, setManualAuthor] = useState('');
  const [manualSourceUrl, setManualSourceUrl] = useState('');
  const [manualContent, setManualContent] = useState('');

  // Async states
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Duplicate detection
  const [duplicateMatches, setDuplicateMatches] = useState<LibraryItem[]>([]);

  // Step 2 draft fields
  const [article, setArticle] = useState<ExtractedWebArticle | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [status, setStatus] = useState<ItemStatus>('inbox');
  const [selectedShelfIds, setSelectedShelfIds] = useState<string[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [includeImages, setIncludeImages] = useState(true);
  const [useExtractedCover, setUseExtractedCover] = useState(true);

  // Cover preview state
  const [coverPreviewBytes, setCoverPreviewBytes] = useState<Uint8Array | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [isLoadingCover, setIsLoadingCover] = useState(false);
  const coverObjectUrlRef = useRef<string | null>(null);
  const previewRequestIdRef = useRef(0);

  const revokeCoverObjectUrl = useCallback(() => {
    if (coverObjectUrlRef.current) {
      URL.revokeObjectURL(coverObjectUrlRef.current);
      coverObjectUrlRef.current = null;
    }
  }, []);

  const isBusy = isSaving || isExtracting;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      previewRequestIdRef.current += 1;
      revokeCoverObjectUrl();
    };
  }, [revokeCoverObjectUrl]);

  useEffect(() => {
    onBusyChange(isBusy);
    return () => onBusyChange(false);
  }, [isBusy, onBusyChange]);

  const handlePasteUrlFromClipboard = useCallback(async () => {
    setPasteError(null);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      setPasteError('El portapapeles no está disponible en este entorno.');
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setPasteError('El portapapeles está vacío.');
        return;
      }
      if (text.includes('\n') || text.includes('\r') || !isSafeHttpUrl(text)) {
        setPasteError('El portapapeles no contiene una URL http:// o https:// válida.');
        return;
      }
      setUrlInput(text);
      setClipboardDetected(true);
      if (extractError) setExtractError(null);
    } catch {
      setPasteError('No se pudo leer el portapapeles.');
    }
  }, [extractError]);

  const activeUrlToCheck =
    step === 'preview'
      ? (article?.sourceUrl ?? '')
      : inputTab === 'url'
        ? urlInput.trim()
        : manualSourceUrl.trim();
  const debouncedUrlToCheck = useDebouncedValue(activeUrlToCheck, 300);

  useEffect(() => {
    let cancelled = false;
    if (!debouncedUrlToCheck || !isSafeHttpUrl(debouncedUrlToCheck)) {
      setDuplicateMatches([]);
      return;
    }
    void findItemsBySourceUrl(debouncedUrlToCheck)
      .then((rows) => {
        if (!cancelled) {
          setDuplicateMatches(rows);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDuplicateMatches([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedUrlToCheck]);

  const loadCoverPreview = useCallback(
    async (imageUrl: string | null) => {
      const requestId = previewRequestIdRef.current + 1;
      previewRequestIdRef.current = requestId;
      revokeCoverObjectUrl();
      setCoverPreviewUrl(null);
      setCoverPreviewBytes(null);

      if (!imageUrl || !isSafeHttpUrl(imageUrl)) {
        setIsLoadingCover(false);
        return;
      }

      setIsLoadingCover(true);
      try {
        const bytes = await fetchWebImagePreview(imageUrl);
        if (previewRequestIdRef.current !== requestId) return;
        if (bytes && bytes.byteLength > 0) {
          const mime = detectRasterMimeFromMagic(bytes);
          const safeCopy = new Uint8Array(bytes.byteLength);
          safeCopy.set(bytes);
          const blob = new Blob([safeCopy], { type: mime });
          const objectUrl = URL.createObjectURL(blob);
          coverObjectUrlRef.current = objectUrl;
          setCoverPreviewBytes(safeCopy);
          setCoverPreviewUrl(objectUrl);
          setUseExtractedCover(true);
        } else {
          setUseExtractedCover(false);
        }
      } catch {
        if (previewRequestIdRef.current === requestId) {
          setUseExtractedCover(false);
        }
      } finally {
        if (previewRequestIdRef.current === requestId) {
          setIsLoadingCover(false);
        }
      }
    },
    [revokeCoverObjectUrl],
  );

  const enterPreviewStep = useCallback(
    (extracted: ExtractedWebArticle) => {
      setArticle(extracted);
      setTitle(extracted.title);
      setAuthor(extracted.author || extracted.siteName);
      setStatus('inbox');
      setIncludeImages(extracted.imageUrls.length > 0);
      setUseExtractedCover(Boolean(extracted.leadImageUrl));
      setSaveError(null);
      setStep('preview');
      void loadCoverPreview(extracted.leadImageUrl);
    },
    [loadCoverPreview],
  );

  const handleExtractFromUrl = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setExtractError('Pega la URL de un artículo web.');
      return;
    }
    if (!isSafeHttpUrl(trimmed)) {
      setExtractError(
        'Introduce una URL válida que empiece por http:// o https:// (sin localhost ni direcciones internas).',
      );
      return;
    }

    setExtractError(null);
    setIsExtracting(true);
    try {
      const page = await fetchWebArticleHtml(trimmed);
      const extracted = extractReadableArticleFromHtml(page.html, page.finalUrl);
      enterPreviewStep(extracted);
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExtracting(false);
    }
  };

  const handleExtractManual = (event: FormEvent) => {
    event.preventDefault();
    setExtractError(null);
    try {
      const extracted = buildArticleFromManualInput({
        title: manualTitle,
        author: manualAuthor,
        sourceUrl: manualSourceUrl || null,
        rawContent: manualContent,
      });
      enterPreviewStep(extracted);
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSwitchToManualFallback = () => {
    setInputTab('manual');
    setExtractError(null);
    if (urlInput.trim() && isSafeHttpUrl(urlInput.trim()) && !manualSourceUrl.trim()) {
      setManualSourceUrl(urlInput.trim());
    }
  };

  const handleToggleShelf = (shelfId: string) => {
    setSelectedShelfIds((prev) =>
      prev.includes(shelfId) ? prev.filter((id) => id !== shelfId) : [...prev, shelfId],
    );
  };

  const handleToggleTag = (tagId: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const handleSave = async (openAfterSave: boolean) => {
    if (!article || isSaving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setSaveError('El título del artículo no puede estar vacío.');
      return;
    }

    setSaveError(null);
    setIsSaving(true);
    try {
      const result = await saveWebArticleToLibrary({
        article,
        title: trimmedTitle,
        author: author.trim(),
        status,
        shelfIds: selectedShelfIds,
        tagIds: selectedTagIds,
        includeImages: includeImages && article.imageUrls.length > 0,
        useExtractedCover: useExtractedCover && Boolean(article.leadImageUrl),
        previewCoverBytes: useExtractedCover ? coverPreviewBytes : null,
      });

      await Promise.all([
        invalidateBookImport(queryClient),
        invalidateBookIndexed(queryClient, result.item.id),
        ...(selectedTagIds.length > 0
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.tags })]
          : []),
      ]);

      if (isMountedRef.current) {
        onClose();
        if (openAfterSave) {
          openReader(result.item.id);
        }
      }
    } catch (err) {
      if (isMountedRef.current) {
        setSaveError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (isMountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const handleOpenExisting = (existingId: string) => {
    onClose();
    openReader(existingId);
  };

  const domain = article ? getDisplayDomain(article.sourceUrl) : '';

  return (
    <DialogContent
      showCloseButton={!isBusy}
      className="max-h-[90vh] overflow-y-auto border-border bg-card p-6 sm:max-w-[600px]"
    >
      <DialogHeader className="space-y-1">
        <DialogTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <Globe className="size-4 text-accent-brand" />
          <span>Guardar artículo web offline</span>
        </DialogTitle>
        <DialogDescription className="text-xs">
          {step === 'input'
            ? 'Descarga, limpia en modo lectura y guarda la página como EPUB local en tu biblioteca.'
            : 'Revisa los metadatos detectados antes de generar el EPUB offline.'}
        </DialogDescription>
      </DialogHeader>

      {step === 'input' ? (
        <div className="space-y-4 pt-1">
          <div
            role="tablist"
            aria-label="Origen del artículo"
            className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary/40 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={inputTab === 'url'}
              onClick={() => {
                setInputTab('url');
                setExtractError(null);
                setPasteError(null);
              }}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                inputTab === 'url'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Link2 className="size-3.5" />
              Desde URL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputTab === 'manual'}
              onClick={() => {
                setInputTab('manual');
                setExtractError(null);
                setPasteError(null);
              }}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                inputTab === 'manual'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <FileText className="size-3.5" />
              Pegar contenido
            </button>
          </div>

          {inputTab === 'url' ? (
            <form onSubmit={(e) => void handleExtractFromUrl(e)} className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="article-url-input"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    URL del artículo
                  </label>
                  {clipboardDetected ? (
                    <Badge
                      variant="secondary"
                      className="gap-1 rounded-md px-1.5 py-0 font-mono text-[10px] font-normal text-accent-brand"
                    >
                      <Clipboard className="size-2.5" />
                      URL del portapapeles
                    </Badge>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    id="article-url-input"
                    autoFocus
                    type="url"
                    disabled={isExtracting}
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      setClipboardDetected(false);
                      if (pasteError) setPasteError(null);
                      if (extractError) setExtractError(null);
                    }}
                    placeholder="https://ejemplo.com/articulo"
                    className="h-9 flex-1 text-sm"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isExtracting}
                    aria-label="Pegar URL desde el portapapeles"
                    onClick={() => void handlePasteUrlFromClipboard()}
                    className="h-9 shrink-0 gap-1.5"
                  >
                    <ClipboardPaste className="size-3.5" />
                    <span>Pegar</span>
                  </Button>
                </div>
                {pasteError ? (
                  <p role="status" className="text-[11px] text-amber-700 dark:text-amber-300">
                    {pasteError}
                  </p>
                ) : null}
                <p className="text-[11px] text-muted-foreground">
                  El artículo se limpia localmente y las imágenes se incrustan en el EPUB para
                  lectura 100% sin conexión.
                </p>
              </div>

              <DuplicateUrlBanner matches={duplicateMatches} onOpenExisting={handleOpenExisting} />

              {extractError ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-lg border border-destructive/35 bg-destructive/10 p-3 text-xs text-destructive"
                >
                  <p>{extractError}</p>
                  {shouldSuggestManualTab(extractError) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={handleSwitchToManualFallback}
                      className="border-destructive/30 bg-background text-foreground hover:bg-secondary"
                    >
                      <FileText className="size-3" />
                      Cambiar a «Pegar contenido»
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isExtracting}
                  onClick={onClose}
                >
                  Cancelar
                </Button>
                <Button type="submit" size="sm" disabled={isExtracting || !urlInput.trim()}>
                  {isExtracting ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      Descargando...
                    </>
                  ) : (
                    <>
                      <Sparkles className="size-3.5" />
                      Extraer artículo
                    </>
                  )}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleExtractManual} className="space-y-3">
              <p className="text-[11px] text-muted-foreground">
                Útil para artículos detrás de paywall, inicio de sesión o bloqueos anti-bot. Puedes
                pegar texto plano (separando párrafos con línea en blanco) o HTML copiado.
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="article-manual-title"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    Título (obligatorio si es texto plano)
                  </label>
                  <Input
                    id="article-manual-title"
                    type="text"
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder="Título del artículo"
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="article-manual-author"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    Autor o sitio (opcional)
                  </label>
                  <Input
                    id="article-manual-author"
                    type="text"
                    value={manualAuthor}
                    onChange={(e) => setManualAuthor(e.target.value)}
                    placeholder="Autor o publicación"
                    className="h-9 text-sm"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="article-manual-url"
                  className="text-xs font-medium text-muted-foreground"
                >
                  URL original (opcional)
                </label>
                <Input
                  id="article-manual-url"
                  type="url"
                  value={manualSourceUrl}
                  onChange={(e) => setManualSourceUrl(e.target.value)}
                  placeholder="https://ejemplo.com/articulo"
                  className="h-9 text-sm"
                />
              </div>

              <DuplicateUrlBanner matches={duplicateMatches} onOpenExisting={handleOpenExisting} />

              <div className="space-y-1.5">
                <label
                  htmlFor="article-manual-content"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Texto o HTML del artículo
                </label>
                <Textarea
                  id="article-manual-content"
                  rows={7}
                  value={manualContent}
                  onChange={(e) => {
                    setManualContent(e.target.value);
                    if (extractError) setExtractError(null);
                  }}
                  placeholder="Pega aquí el contenido completo del artículo..."
                  className="max-h-60 resize-y text-xs leading-relaxed"
                />
              </div>

              {extractError ? (
                <p role="alert" className="text-xs text-destructive">
                  {extractError}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                  Cancelar
                </Button>
                <Button type="submit" size="sm" disabled={!manualContent.trim()}>
                  <Sparkles className="size-3.5" />
                  Previsualizar
                </Button>
              </div>
            </form>
          )}
        </div>
      ) : article ? (
        <div className="space-y-4 pt-1">
          <div className="flex gap-3.5 rounded-xl border border-border bg-secondary/35 p-3">
            <div className="relative aspect-[2/3] w-20 shrink-0 overflow-hidden rounded-md border border-border/70 bg-background">
              {useExtractedCover && coverPreviewUrl ? (
                <img
                  src={coverPreviewUrl}
                  alt={title || article.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <TypographicCover
                  id={article.sourceUrl ?? article.title}
                  title={title || article.title}
                  author={author || article.author}
                  type="article"
                  fileFormat="epub"
                />
              )}
              {isLoadingCover ? (
                <div className="absolute inset-0 flex items-center justify-center bg-background/60 backdrop-blur-[1px]">
                  <Loader2 className="size-4 animate-spin text-accent-brand" />
                </div>
              ) : null}
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {domain ? (
                  <Badge
                    variant="secondary"
                    className="rounded-md font-mono text-[10px] font-normal"
                  >
                    {domain}
                  </Badge>
                ) : null}
                <Badge
                  variant="outline"
                  className="rounded-md font-mono text-[10px] tabular-nums text-muted-foreground"
                >
                  ~{article.readingMinutes} min · {article.wordCount.toLocaleString('es-ES')} pal.
                </Badge>
                {article.tocEntries.length > 0 ? (
                  <Badge
                    variant="outline"
                    className="gap-1 rounded-md font-mono text-[10px] tabular-nums text-muted-foreground"
                  >
                    <ListTree className="size-2.5" />
                    {article.tocEntries.length} sec.
                  </Badge>
                ) : null}
                {article.imageUrls.length > 0 ? (
                  <Badge
                    variant="outline"
                    className="gap-1 rounded-md font-mono text-[10px] tabular-nums text-muted-foreground"
                  >
                    <ImageIcon className="size-2.5" />
                    {article.imageUrls.length} img.
                  </Badge>
                ) : null}
              </div>

              <p className="line-clamp-3 font-serif text-xs leading-relaxed text-muted-foreground">
                {article.excerpt}
              </p>
            </div>
          </div>

          <DuplicateUrlBanner matches={duplicateMatches} onOpenExisting={handleOpenExisting} />

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="article-preview-title"
                className="text-xs font-medium text-muted-foreground"
              >
                Título
              </label>
              <Input
                id="article-preview-title"
                type="text"
                disabled={isSaving}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="h-9 text-sm"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="article-preview-author"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Autor / Sitio
                </label>
                <Input
                  id="article-preview-author"
                  type="text"
                  disabled={isSaving}
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="Sin autor"
                  className="h-9 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="article-preview-status"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Estado inicial
                </label>
                <select
                  id="article-preview-status"
                  disabled={isSaving}
                  value={status}
                  onChange={(e) => setStatus(e.target.value as ItemStatus)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {ITEM_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {ITEM_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {article.imageUrls.length > 0 || coverPreviewUrl ? (
              <div className="flex flex-wrap gap-4 rounded-lg border border-border/70 bg-secondary/25 px-3 py-2 text-xs">
                {article.imageUrls.length > 0 ? (
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={includeImages}
                      disabled={isSaving}
                      onChange={(e) => setIncludeImages(e.target.checked)}
                      className="size-3.5 rounded border-input accent-accent-brand"
                    />
                    <span>Incrustar imágenes offline ({article.imageUrls.length})</span>
                  </label>
                ) : null}
                {coverPreviewUrl ? (
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={useExtractedCover}
                      disabled={isSaving}
                      onChange={(e) => setUseExtractedCover(e.target.checked)}
                      className="size-3.5 rounded border-input accent-accent-brand"
                    />
                    <span>Usar imagen destacada como portada</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            {shelves.length > 0 ? (
              <div className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Folder className="size-3" />
                  Estanterías (opcional)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {shelves.map((shelf) => {
                    const active = selectedShelfIds.includes(shelf.id);
                    return (
                      <button
                        key={shelf.id}
                        type="button"
                        disabled={isSaving}
                        aria-pressed={active}
                        onClick={() => handleToggleShelf(shelf.id)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors',
                          active
                            ? 'border-accent-brand/60 bg-accent-brand/15 font-medium text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {active ? <Check className="size-3 text-accent-brand" /> : null}
                        <span className="max-w-[160px] truncate">{shelf.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {tags.length > 0 ? (
              <div className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Hash className="size-3" />
                  Etiquetas (opcional)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {tags.map((tag) => {
                    const active = selectedTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={isSaving}
                        aria-pressed={active}
                        onClick={() => handleToggleTag(tag.id)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors',
                          active
                            ? 'border-accent-brand/60 bg-accent-brand/15 font-medium text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {active ? <Check className="size-3 text-accent-brand" /> : null}
                        <span className="max-w-[140px] truncate">{tag.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {saveError ? (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving}
              onClick={() => {
                setStep('input');
                setSaveError(null);
              }}
            >
              <ArrowLeft className="size-3.5" />
              Volver
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving || !title.trim()}
                onClick={() => void handleSave(false)}
              >
                {isSaving ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    Guardando...
                  </>
                ) : (
                  'Guardar'
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSaving || !title.trim()}
                onClick={() => void handleSave(true)}
              >
                <BookOpen className="size-3.5" />
                Guardar y leer
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </DialogContent>
  );
}

export const SaveArticleDialog = memo(function SaveArticleDialog({
  shelves,
  tags,
}: SaveArticleDialogProps) {
  const open = useNavigationStore((s) => s.saveArticleDialogOpen);
  const setOpen = useNavigationStore((s) => s.setSaveArticleDialogOpen);
  const [isBusy, setIsBusy] = useState(false);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isBusy) return;
        setOpen(next);
      }}
    >
      {open ? (
        <SaveArticleDialogContent
          shelves={shelves}
          tags={tags}
          onClose={handleClose}
          onBusyChange={setIsBusy}
        />
      ) : null}
    </Dialog>
  );
});
