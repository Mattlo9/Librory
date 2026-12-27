import { memo, type ReactNode, useMemo } from 'react';
import { isSafeHttpUrl } from '@/lib/validation';
import { cn } from '@/lib/utils';
import { useNavigationStore } from '@/store/navigationStore';

interface MarkdownPreviewProps {
  content: string;
  className?: string;
  variant?: 'compact' | 'document';
  onWikilinkClick?: (target: string) => void;
  existingNoteTitles?: ReadonlySet<string>;
  onToggleChecklist?: (lineIndex: number, checked: boolean) => void;
}

// Excludes `[` inside bracketed spans and keeps link-destination alternation disjoint so unclosed `[[[` or `(((` run in O(N).
export const INLINE_TOKEN_REGEX =
  /(\[\[[^[\]\n]+\]\]|`[^`\n]+`|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*[^*\n]+?\*|\[[^[\]\n]+\]\((?:\([^\s()]*\)|[^\s()])+\)|#[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9/_-]{0,40})/g;

interface InlineOptions {
  variant: 'compact' | 'document';
  onWikilinkClick?: (target: string) => void;
  existingNoteTitles?: ReadonlySet<string>;
  insideLink?: boolean;
}

function renderInline(
  text: string,
  options: InlineOptions,
  depth = 0,
): ReactNode[] {
  if (!text || depth > 4) {
    return [text];
  }

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let keyCounter = 0;

  for (const match of text.matchAll(INLINE_TOKEN_REGEX)) {
    const index = match.index ?? 0;
    const token = match[0];

    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }

    const key = `md-${depth}-${keyCounter++}`;

    if (token.startsWith('[[') && token.endsWith(']]') && token.length > 4) {
      const inner = token.slice(2, -2);
      const pipeIdx = inner.indexOf('|');
      const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const label = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : inner).trim();
      const exists = options.existingNoteTitles
        ? options.existingNoteTitles.has(target.toLowerCase())
        : false;

      if (target && options.onWikilinkClick && !options.insideLink) {
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => options.onWikilinkClick?.(target)}
            title={
              exists
                ? `Abrir nota "${target}"`
                : `Crear nota "${target}"`
            }
            className={cn(
              'inline cursor-pointer rounded px-0.5 font-medium underline underline-offset-2 transition-colors',
              exists
                ? 'text-accent-brand decoration-accent-brand/50 hover:bg-accent-brand/10 hover:decoration-accent-brand'
                : 'text-accent-brand/75 decoration-dashed decoration-accent-brand/40 hover:bg-accent-brand/10 hover:text-accent-brand',
            )}
          >
            {label || target}
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={key}
            className="rounded bg-accent-brand/10 px-1 py-0.5 font-medium text-accent-brand"
          >
            {label || target}
          </span>,
        );
      }
    } else if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={key}
          className={cn(
            'rounded bg-secondary px-1 py-0.5 font-mono text-foreground',
            options.variant === 'document' ? 'text-[12.5px]' : 'text-[11px]',
          )}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      token.startsWith('**') &&
      token.endsWith('**') &&
      token.length >= 4
    ) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {renderInline(token.slice(2, -2), options, depth + 1)}
        </strong>,
      );
    } else if (
      token.startsWith('~~') &&
      token.endsWith('~~') &&
      token.length >= 4
    ) {
      nodes.push(
        <del key={key} className="text-muted-foreground line-through">
          {renderInline(token.slice(2, -2), options, depth + 1)}
        </del>,
      );
    } else if (
      token.startsWith('*') &&
      token.endsWith('*') &&
      token.length >= 2
    ) {
      nodes.push(
        <em key={key} className="font-serif italic text-foreground/90">
          {renderInline(token.slice(1, -1), options, depth + 1)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const sepIdx = token.indexOf('](');
      if (sepIdx > 1 && token.endsWith(')')) {
        const label = token.slice(1, sepIdx);
        const url = token.slice(sepIdx + 2, -1);
        if (isSafeHttpUrl(url)) {
          if (options.insideLink) {
            nodes.push(
              <span key={key}>{renderInline(label, options, depth + 1)}</span>,
            );
          } else {
            nodes.push(
              <a
                key={key}
                href={url}
                title={url}
                draggable={false}
                target="_blank"
                rel="noreferrer noopener"
                onClick={(event) => {
                  event.preventDefault();
                  useNavigationStore.getState().requestOpenExternalUrl(url);
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    useNavigationStore.getState().requestOpenExternalUrl(url);
                  }
                }}
                className="text-accent-brand underline underline-offset-2 hover:text-accent-brand/80"
              >
                {renderInline(
                  label,
                  { ...options, insideLink: true },
                  depth + 1,
                )}
              </a>,
            );
          }
        } else {
          nodes.push(token);
        }
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('#')) {
      const prevChar = index > 0 ? (text[index - 1] ?? '') : '';
      if (index === 0 || WHITESPACE_CHAR_REGEX.test(prevChar)) {
        nodes.push(
          <span
            key={key}
            className="rounded-md bg-accent-brand/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent-brand"
          >
            {token}
          </span>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIndex = index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

const WHITESPACE_CHAR_REGEX = /\s/;
const LINE_BREAK_REGEX = /\r?\n/;
const CHECKLIST_REGEX = /^[-*]\s+\[([ xX])\]\s*(.*)$/;
const HR_REGEX = /^(-{3,}|\*{3,}|_{3,})$/;
const UNORDERED_LIST_PREFIX_REGEX = /^[-*]\s+/;
const ORDERED_LIST_PREFIX_REGEX = /^\d+\.\s+/;
const BLOCKQUOTE_PREFIX_REGEX = /^>\s?/;

function isBlockStarter(candidate: string): boolean {
  return (
    !candidate ||
    candidate.startsWith('```') ||
    candidate.startsWith('# ') ||
    candidate.startsWith('## ') ||
    candidate.startsWith('### ') ||
    candidate.startsWith('#### ') ||
    candidate.startsWith('>') ||
    HR_REGEX.test(candidate) ||
    UNORDERED_LIST_PREFIX_REGEX.test(candidate) ||
    ORDERED_LIST_PREFIX_REGEX.test(candidate)
  );
}

interface ParsedListLine {
  indent: number;
  ordered: boolean;
  text: string;
}

interface ListNode {
  ordered: boolean;
  items: ListItemNode[];
}

interface ListItemNode {
  text: string;
  children: ListNode[];
}

function parseListLine(rawLine: string): ParsedListLine | null {
  let indent = 0;
  let offset = 0;
  while (offset < rawLine.length) {
    const ch = rawLine[offset];
    if (ch === ' ') {
      indent += 1;
      offset += 1;
    } else if (ch === '\t') {
      indent += 2;
      offset += 1;
    } else {
      break;
    }
  }

  const rest = rawLine.slice(offset).trimEnd();
  if (!rest || CHECKLIST_REGEX.test(rest)) {
    return null;
  }

  const ulMatch = UNORDERED_LIST_PREFIX_REGEX.exec(rest);
  if (ulMatch) {
    return {
      indent,
      ordered: false,
      text: rest.slice(ulMatch[0].length),
    };
  }

  const olMatch = ORDERED_LIST_PREFIX_REGEX.exec(rest);
  if (olMatch) {
    return {
      indent,
      ordered: true,
      text: rest.slice(olMatch[0].length),
    };
  }

  return null;
}

function buildListTree(
  entries: ParsedListLine[],
  startIdx: number,
  expectedOrdered: boolean,
  minIndent: number,
): { list: ListNode; nextIdx: number } {
  const items: ListItemNode[] = [];
  let idx = startIdx;

  while (idx < entries.length) {
    const entry = entries[idx];
    if (!entry || entry.indent < minIndent) {
      break;
    }
    if (entry.indent === minIndent && entry.ordered !== expectedOrdered) {
      break;
    }
    if (entry.indent > minIndent) {
      const lastItem = items[items.length - 1];
      if (lastItem) {
        const nested = buildListTree(
          entries,
          idx,
          entry.ordered,
          entry.indent,
        );
        lastItem.children.push(nested.list);
        idx = nested.nextIdx;
        continue;
      }
    }
    items.push({ text: entry.text, children: [] });
    idx += 1;
  }

  return {
    list: { ordered: expectedOrdered, items },
    nextIdx: idx,
  };
}

function renderListNode(
  node: ListNode,
  key: string,
  options: InlineOptions,
): ReactNode {
  const ListTag = node.ordered ? 'ol' : 'ul';
  return (
    <ListTag
      key={key}
      className={cn(
        node.ordered ? 'list-decimal' : 'list-disc',
        'space-y-1 pl-5',
      )}
    >
      {node.items.map((item, idx) => (
        <li key={`${key}-${idx}`} className="space-y-1">
          {renderInline(item.text, options)}
          {item.children.map((child, childIdx) =>
            renderListNode(child, `${key}-${idx}-c${childIdx}`, options),
          )}
        </li>
      ))}
    </ListTag>
  );
}

type MarkdownBlockData =
  | { kind: 'code'; lang: string; text: string; startLine: number }
  | { kind: 'hr'; lang: ''; text: ''; startLine: number }
  | { kind: 'h1' | 'h2' | 'h3' | 'h4'; lang: ''; text: string; startLine: number }
  | { kind: 'blockquote'; lang: ''; text: string; startLine: number }
  | { kind: 'checklist'; lang: ''; text: string; startLine: number }
  | { kind: 'list'; lang: ''; text: string; startLine: number }
  | { kind: 'p'; lang: ''; text: string; startLine: number };

function parseMarkdownBlocks(content: string): MarkdownBlockData[] {
  if (!content.trim()) {
    return [];
  }

  const lines = content.split(LINE_BREAK_REGEX);
  const blocks: MarkdownBlockData[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmedLine = line.trim();

    if (!trimmedLine) {
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('```')) {
      const lang = trimmedLine.slice(3).trim();
      const start = i;
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length && (lines[i] ?? '').trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({
        kind: 'code',
        lang,
        text: codeLines.join('\n'),
        startLine: start,
      });
      continue;
    }

    if (HR_REGEX.test(trimmedLine)) {
      blocks.push({ kind: 'hr', lang: '', text: '', startLine: i });
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('#### ')) {
      blocks.push({
        kind: 'h4',
        lang: '',
        text: trimmedLine.slice(5),
        startLine: i,
      });
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('### ')) {
      blocks.push({
        kind: 'h3',
        lang: '',
        text: trimmedLine.slice(4),
        startLine: i,
      });
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('## ')) {
      blocks.push({
        kind: 'h2',
        lang: '',
        text: trimmedLine.slice(3),
        startLine: i,
      });
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('# ')) {
      blocks.push({
        kind: 'h1',
        lang: '',
        text: trimmedLine.slice(2),
        startLine: i,
      });
      i += 1;
      continue;
    }

    if (trimmedLine.startsWith('>')) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push(
          (lines[i] ?? '').trim().replace(BLOCKQUOTE_PREFIX_REGEX, ''),
        );
        i += 1;
      }
      blocks.push({
        kind: 'blockquote',
        lang: '',
        text: quoteLines.join('\n'),
        startLine: start,
      });
      continue;
    }

    if (CHECKLIST_REGEX.test(trimmedLine)) {
      const rawItems: string[] = [];
      const start = i;
      while (i < lines.length) {
        const candidate = (lines[i] ?? '').trim();
        if (!CHECKLIST_REGEX.test(candidate)) break;
        rawItems.push(candidate);
        i += 1;
      }
      blocks.push({
        kind: 'checklist',
        lang: '',
        text: rawItems.join('\n'),
        startLine: start,
      });
      continue;
    }

    if (
      UNORDERED_LIST_PREFIX_REGEX.test(trimmedLine) ||
      ORDERED_LIST_PREFIX_REGEX.test(trimmedLine)
    ) {
      const start = i;
      const rawListLines: string[] = [];
      let scan = i;
      while (scan < lines.length) {
        const rawLine = lines[scan] ?? '';
        if (!parseListLine(rawLine)) {
          break;
        }
        rawListLines.push(rawLine);
        scan += 1;
      }
      if (rawListLines.length > 0) {
        blocks.push({
          kind: 'list',
          lang: '',
          text: rawListLines.join('\n'),
          startLine: start,
        });
        i = scan;
        continue;
      }
    }

    const paragraphLines: string[] = [];
    const start = i;
    while (i < lines.length) {
      const candidate = (lines[i] ?? '').trim();
      if (isBlockStarter(candidate)) {
        break;
      }
      paragraphLines.push(candidate);
      i += 1;
    }

    blocks.push({
      kind: 'p',
      lang: '',
      text: paragraphLines.join(' '),
      startLine: start,
    });
  }

  return blocks;
}

interface MarkdownBlockProps {
  kind: MarkdownBlockData['kind'];
  lang: string;
  text: string;
  startLine: number;
  variant: 'compact' | 'document';
  onWikilinkClick?: (target: string) => void;
  existingNoteTitles?: ReadonlySet<string>;
  onToggleChecklist?: (lineIndex: number, checked: boolean) => void;
}

const MarkdownBlock = memo(function MarkdownBlock({
  kind,
  lang,
  text,
  startLine,
  variant,
  onWikilinkClick,
  existingNoteTitles,
  onToggleChecklist,
}: MarkdownBlockProps) {
  const inlineOpts: InlineOptions = {
    variant,
    onWikilinkClick,
    existingNoteTitles,
  };

  switch (kind) {
    case 'code':
      return (
        <div className="overflow-hidden rounded-lg border border-border bg-secondary/45">
          {lang ? (
            <div className="border-b border-border/60 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              {lang}
            </div>
          ) : null}
          <pre className="scrollbar-subtle overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
            <code>{text}</code>
          </pre>
        </div>
      );

    case 'hr':
      return <hr className="my-3 border-border" />;

    case 'h4':
      return (
        <h6
          className={cn(
            'font-semibold tracking-tight text-foreground',
            variant === 'document' ? 'pt-2 text-sm' : 'text-xs',
          )}
        >
          {renderInline(text, inlineOpts)}
        </h6>
      );

    case 'h3':
      return (
        <h5
          className={cn(
            'font-semibold tracking-tight text-foreground',
            variant === 'document' ? 'pt-2.5 text-[15px]' : 'text-xs',
          )}
        >
          {renderInline(text, inlineOpts)}
        </h5>
      );

    case 'h2':
      return (
        <h4
          className={cn(
            'font-semibold tracking-tight text-foreground',
            variant === 'document' ? 'pt-3 text-base' : 'text-[13px]',
          )}
        >
          {renderInline(text, inlineOpts)}
        </h4>
      );

    case 'h1':
      return (
        <h3
          className={cn(
            'font-semibold tracking-tight text-foreground',
            variant === 'document'
              ? 'border-b border-border/50 pb-1.5 pt-2 text-lg'
              : 'text-sm',
          )}
        >
          {renderInline(text, inlineOpts)}
        </h3>
      );

    case 'blockquote': {
      const quoteLines = text.split('\n');
      return (
        <blockquote
          className={cn(
            'border-l-2 border-accent-brand/60 pl-3 font-serif italic text-foreground/85',
            variant === 'document' ? 'text-[15px] leading-relaxed' : 'text-[13px]',
          )}
        >
          {quoteLines.map((qLine, idx) =>
            qLine ? (
              <p key={idx}>{renderInline(qLine, inlineOpts)}</p>
            ) : (
              <div key={idx} className="h-1.5" />
            ),
          )}
        </blockquote>
      );
    }

    case 'checklist': {
      const rawItems = text.split('\n');
      return (
        <ul className="list-none space-y-1.5 pl-0">
          {rawItems.map((rawItem, offset) => {
            const match = CHECKLIST_REGEX.exec(rawItem);
            if (!match) return null;
            const lineIndex = startLine + offset;
            const checked = (match[1] ?? '').toLowerCase() === 'x';
            const itemText = match[2] ?? '';
            return (
              <li key={lineIndex} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!onToggleChecklist}
                  aria-label={
                    itemText
                      ? `${checked ? 'Marcar como pendiente' : 'Marcar como completada'}: ${itemText}`
                      : checked
                        ? 'Tarea completada'
                        : 'Tarea pendiente'
                  }
                  onChange={(e) =>
                    onToggleChecklist?.(lineIndex, e.target.checked)
                  }
                  className="mt-1 size-3.5 shrink-0 cursor-pointer accent-accent-brand disabled:cursor-default"
                />
                <span
                  className={cn(checked && 'text-muted-foreground line-through')}
                >
                  {renderInline(itemText, inlineOpts)}
                </span>
              </li>
            );
          })}
        </ul>
      );
    }

    case 'list': {
      const entries: ParsedListLine[] = [];
      for (const rawLine of text.split('\n')) {
        const parsed = parseListLine(rawLine);
        if (parsed) entries.push(parsed);
      }
      const first = entries[0];
      if (!first) return null;
      const { list } = buildListTree(entries, 0, first.ordered, first.indent);
      return renderListNode(list, `list-${startLine}`, inlineOpts);
    }

    case 'p':
      return (
        <p className="leading-relaxed">{renderInline(text, inlineOpts)}</p>
      );
  }
});

/**
 * Pure React Markdown renderer with zero HTML injection for highlight notes and Obsidian-style documents.
 */
export const MarkdownPreview = memo(function MarkdownPreview({
  content,
  className,
  variant = 'compact',
  onWikilinkClick,
  existingNoteTitles,
  onToggleChecklist,
}: MarkdownPreviewProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div
      className={cn(
        variant === 'document'
          ? 'space-y-3 text-[13.5px] leading-relaxed text-foreground/90'
          : 'space-y-2 text-xs leading-relaxed text-muted-foreground',
        className,
      )}
    >
      {blocks.map((block, idx) => (
        <MarkdownBlock
          key={`${block.kind}-${idx}`}
          kind={block.kind}
          lang={block.lang}
          text={block.text}
          startLine={block.kind === 'checklist' ? block.startLine : 0}
          variant={variant}
          onWikilinkClick={onWikilinkClick}
          existingNoteTitles={existingNoteTitles}
          onToggleChecklist={onToggleChecklist}
        />
      ))}
    </div>
  );
});
