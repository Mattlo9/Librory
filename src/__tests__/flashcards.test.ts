import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { buildAnkiTsv } from '@/features/flashcards/lib/ankiExport';
import {
  addDaysToIsoDate,
  buildHighlightCardDraft,
  computeSm2Preview,
  DEFAULT_EASE_FACTOR,
  formatIntervalShort,
  hasClozeTokens,
  MAX_EASE_FACTOR,
  MAX_INTERVAL_DAYS,
  MIN_EASE_FACTOR,
  normalizeClozeForAnki,
  parseClozeSegments,
  readDailyDigestState,
  selectDailyHighlightDigest,
  wrapSelectionInCloze,
  writeDailyDigestState,
} from '@/features/flashcards/lib/srs';
import type {
  Flashcard,
  FlashcardState,
  FlashcardWithItem,
  HighlightWithItem,
} from '@/types/domain';

function makeCardState(
  overrides: Partial<
    Pick<
      Flashcard,
      'state' | 'repetitions' | 'interval_days' | 'ease_factor' | 'lapses'
    >
  > = {},
): Pick<
  Flashcard,
  'state' | 'repetitions' | 'interval_days' | 'ease_factor' | 'lapses'
> {
  return {
    state: 'new',
    repetitions: 0,
    interval_days: 0,
    ease_factor: DEFAULT_EASE_FACTOR,
    lapses: 0,
    ...overrides,
  };
}

function makeFlashcardWithItem(
  overrides: Partial<FlashcardWithItem> = {},
): FlashcardWithItem {
  return {
    id: 'fc-1',
    highlight_id: 'hl-1',
    item_id: 'book-1',
    card_type: 'qa',
    front_markdown: '¿Cuál es el principio clave?',
    back_markdown: 'Los datos permanecen en disco local.',
    source_quote: 'Data lives on your local disk.',
    page_number: 12,
    highlight_color: 'amber',
    state: 'new',
    due_date: '2026-12-12',
    interval_days: 0,
    ease_factor: 2.5,
    repetitions: 0,
    lapses: 0,
    is_suspended: 0,
    last_reviewed_at: null,
    created_at: '2026-12-12T10:00:00.000Z',
    updated_at: '2026-12-12T10:00:00.000Z',
    item_title: 'Local-First Software',
    item_author: 'Martin Kleppmann',
    item_file_format: 'pdf',
    item_file_path: 'books/book-1.pdf',
    ...overrides,
  };
}

function makeHighlight(
  id: string,
  overrides: Partial<HighlightWithItem> = {},
): HighlightWithItem {
  return {
    id,
    item_id: 'item-1',
    quote_text: `Cita importante ${id}`,
    note_markdown: `Nota ${id}`,
    page_number: 5,
    location_cfi: null,
    color: 'amber',
    created_at: '2026-12-12T10:00:00.000Z',
    updated_at: '2026-12-12T10:00:00.000Z',
    item_title: 'Thinking in Systems',
    item_author: 'Donella Meadows',
    item_type: 'book',
    item_file_format: 'epub',
    item_file_path: 'books/item-1.epub',
    ...overrides,
  };
}

describe('SM-2 spaced repetition scheduling', () => {
  test('maintains strict ordering Again < Hard < Good < Easy across all card states', () => {
    const states: Array<{
      state: FlashcardState;
      repetitions: number;
      interval_days: number;
      ease_factor: number;
      lapses: number;
    }> = [
      { state: 'new', repetitions: 0, interval_days: 0, ease_factor: 2.5, lapses: 0 },
      {
        state: 'learning',
        repetitions: 1,
        interval_days: 1,
        ease_factor: 2.3,
        lapses: 0,
      },
      {
        state: 'review',
        repetitions: 2,
        interval_days: 6,
        ease_factor: 2.5,
        lapses: 0,
      },
      {
        state: 'review',
        repetitions: 4,
        interval_days: 20,
        ease_factor: MIN_EASE_FACTOR,
        lapses: 2,
      },
      {
        state: 'relearning',
        repetitions: 0,
        interval_days: 0,
        ease_factor: 1.8,
        lapses: 1,
      },
    ];

    for (const card of states) {
      const r1 = computeSm2Preview(card, 1, '2026-12-12');
      const r2 = computeSm2Preview(card, 2, '2026-12-12');
      const r3 = computeSm2Preview(card, 3, '2026-12-12');
      const r4 = computeSm2Preview(card, 4, '2026-12-12');

      expect(r1.nextIntervalDays).toBeLessThan(r2.nextIntervalDays);
      expect(r2.nextIntervalDays).toBeLessThan(r3.nextIntervalDays);
      expect(r3.nextIntervalDays).toBeLessThan(r4.nextIntervalDays);
      expect(r1.nextEaseFactor).toBeGreaterThanOrEqual(MIN_EASE_FACTOR);
      expect(r4.nextEaseFactor).toBeLessThanOrEqual(MAX_EASE_FACTOR);
    }
  });

  test('increments lapses only on review/relearning and clamps bounds', () => {
    const newCard = makeCardState({ state: 'new', lapses: 0 });
    expect(computeSm2Preview(newCard, 1, '2026-12-12').nextLapses).toBe(0);
    expect(computeSm2Preview(newCard, 1, '2026-12-12').nextState).toBe('learning');

    const learningCard = makeCardState({ state: 'learning', lapses: 0 });
    expect(computeSm2Preview(learningCard, 1, '2026-12-12').nextLapses).toBe(0);

    const reviewCard = makeCardState({
      state: 'review',
      repetitions: 3,
      interval_days: 14,
      ease_factor: 1.35,
      lapses: 1,
    });
    const again = computeSm2Preview(reviewCard, 1, '2026-12-12');
    expect(again.nextLapses).toBe(2);
    expect(again.nextState).toBe('relearning');
    expect(again.nextEaseFactor).toBe(MIN_EASE_FACTOR);
    expect(again.nextIntervalDays).toBe(0);
    expect(again.nextDueDate).toBe('2026-12-12');

    const hugeIntervalCard = makeCardState({
      state: 'review',
      repetitions: 12,
      interval_days: 3400,
      ease_factor: MAX_EASE_FACTOR,
      lapses: 0,
    });
    const easyHuge = computeSm2Preview(hugeIntervalCard, 4, '2026-12-12');
    expect(easyHuge.nextIntervalDays).toBe(MAX_INTERVAL_DAYS);
    expect(easyHuge.nextEaseFactor).toBe(MAX_EASE_FACTOR);
  });

  test('handles leap years, month/year boundaries, and rejects invalid dates', () => {
    expect(addDaysToIsoDate('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysToIsoDate('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDaysToIsoDate('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');

    expect(() => addDaysToIsoDate('2026-02-29', 1)).toThrow();
    expect(() => addDaysToIsoDate('2026-13-01', 1)).toThrow();
    expect(() => addDaysToIsoDate('not-a-date', 1)).toThrow();

    expect(formatIntervalShort(0)).toBe('hoy');
    expect(formatIntervalShort(1)).toBe('1 d');
    expect(formatIntervalShort(6)).toBe('6 d');
    expect(formatIntervalShort(14)).toBe('2 sem');
    expect(formatIntervalShort(60)).toBe('2 m');
    expect(formatIntervalShort(365)).toBe('1 a');
  });
});

describe('Cloze parser and editor helpers', () => {
  test('parses standard, numbered, and hinted clozes cleanly', () => {
    const segs = parseClozeSegments(
      'En {{local-first}} los datos usan {{c2::CRDTs::estructura}} sin servidor.',
    );
    expect(segs).toEqual([
      { kind: 'text', text: 'En ' },
      {
        kind: 'cloze',
        index: 1,
        answer: 'local-first',
        hint: null,
        raw: '{{local-first}}',
      },
      { kind: 'text', text: ' los datos usan ' },
      {
        kind: 'cloze',
        index: 2,
        answer: 'CRDTs',
        hint: 'estructura',
        raw: '{{c2::CRDTs::estructura}}',
      },
      { kind: 'text', text: ' sin servidor.' },
    ]);

    expect(hasClozeTokens('Sin huecos aquí')).toBe(false);
    expect(hasClozeTokens('{{}} vacío')).toBe(false);
    expect(hasClozeTokens('Con {{hueco}} válido')).toBe(true);
    expect(normalizeClozeForAnki('Usa {{SQLite}} y {{c3::FTS5::índice}}')).toBe(
      'Usa {{c1::SQLite}} y {{c3::FTS5::índice}}',
    );
  });

  test('stays strictly linear O(N) on adversarial unclosed braces', () => {
    const adversarial = `${'{{'.repeat(25_000)}texto`;
    const t0 = performance.now();
    const segs = parseClozeSegments(adversarial);
    const elapsedMs = performance.now() - t0;

    expect(segs.length).toBe(1);
    expect(segs[0]).toEqual({ kind: 'text', text: adversarial });
    expect(elapsedMs).toBeLessThan(100);
  });

  test('wrapSelectionInCloze trims outer whitespace and preserves indices', () => {
    const res = wrapSelectionInCloze('La memoria es selectiva.', 3, 11);
    expect(res).toEqual({
      nextText: 'La {{memoria}} es selectiva.',
      cursorStart: 5,
      cursorEnd: 12,
    });
    expect(wrapSelectionInCloze('Hola   mundo', 4, 7)).toBe(null);
  });
});

describe('Daily highlight digest and draft generation', () => {
  test('rotates deterministically across days and prioritizes unconverted highlights', () => {
    const highlights = Array.from({ length: 12 }, (_, idx) =>
      makeHighlight(`hl-${idx + 1}`),
    );
    const converted = new Set<string>(['hl-1', 'hl-2', 'hl-3', 'hl-4']);
    const reviewedToday = new Set<string>();

    const dayA1 = selectDailyHighlightDigest(
      highlights,
      '2026-12-12',
      reviewedToday,
      converted,
      5,
    );
    const dayA2 = selectDailyHighlightDigest(
      highlights,
      '2026-12-12',
      reviewedToday,
      converted,
      5,
    );
    expect(dayA1.items.map((h) => h.id)).toEqual(dayA2.items.map((h) => h.id));
    expect(dayA1.items.length).toBe(5);
    // Unconverted highlights (hl-5..hl-12) must fill all 5 slots before converted ones
    for (const entry of dayA1.items) {
      expect(converted.has(entry.id)).toBe(false);
    }

    const dayB = selectDailyHighlightDigest(
      highlights,
      '2026-12-13',
      reviewedToday,
      converted,
      5,
    );
    expect(dayB.items.map((h) => h.id)).not.toEqual(
      dayA1.items.map((h) => h.id),
    );

    const reviewedOne = new Set<string>([dayA1.items[0]!.id]);
    const dayAAfterReview = selectDailyHighlightDigest(
      highlights,
      '2026-12-12',
      reviewedOne,
      converted,
      5,
    );
    expect(dayAAfterReview.pending.length).toBe(4);
    expect(
      dayAAfterReview.pending.some((h) => h.id === dayA1.items[0]!.id),
    ).toBe(false);
  });

  test('builds tailored initial drafts for qa, cloze, and recall', () => {
    const hl = makeHighlight('h1', {
      quote_text: 'La simplicidad precede a la escala.',
      note_markdown: '¿Qué debe preceder a la escala?',
    });
    expect(buildHighlightCardDraft(hl, 'qa')).toEqual({
      front: '¿Qué debe preceder a la escala?',
      back: 'La simplicidad precede a la escala.',
    });
    expect(buildHighlightCardDraft(hl, 'cloze')).toEqual({
      front: 'La simplicidad precede a la escala.',
      back: '¿Qué debe preceder a la escala?',
    });
    expect(buildHighlightCardDraft(hl, 'recall')).toEqual({
      front: 'La simplicidad precede a la escala.',
      back: '¿Qué debe preceder a la escala?',
    });
  });

  test('persists daily digest state safely and resets on a new day', () => {
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocalStorage = g.localStorage;
    const prevWindow = g.window;
    const backing = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
      removeItem: (k: string) => {
        backing.delete(k);
      },
      clear: () => backing.clear(),
      key: (idx: number) => Array.from(backing.keys())[idx] ?? null,
      get length() {
        return backing.size;
      },
    } as Storage;

    g.localStorage = mockStorage;
    g.window = { localStorage: mockStorage };

    try {
      writeDailyDigestState({
        date: '2026-12-12',
        dailySize: 10,
        reviewedIds: ['h1', 'h2'],
      });
      expect(readDailyDigestState('2026-12-12')).toEqual({
        date: '2026-12-12',
        dailySize: 10,
        reviewedIds: ['h1', 'h2'],
      });
      // Next day resets reviewedIds while preserving dailySize
      expect(readDailyDigestState('2026-12-13')).toEqual({
        date: '2026-12-13',
        dailySize: 10,
        reviewedIds: [],
      });
    } finally {
      if (prevLocalStorage === undefined) delete g.localStorage;
      else g.localStorage = prevLocalStorage;
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
    }
  });
});

describe('Anki TSV export formatting and escaping', () => {
  test('emits #notetype column:1, #tags column:4, renders Markdown HTML, escapes CR, and includes source_quote for all types', () => {
    const qaCard = makeFlashcardWithItem({
      card_type: 'qa',
      front_markdown:
        '¿Qué hace <script>alert(1)</script>?\tSegunda parte\r\n**Negrita** y `código`',
      back_markdown: 'Responde & escapa "comillas"\rLínea tras CR',
      source_quote: 'Cita fuente en tarjeta QA',
      item_title: 'Diseño & Sistemas 101',
      item_author: 'A. Autor',
      page_number: 42,
    });
    const recallCard = makeFlashcardWithItem({
      id: 'fc-recall',
      card_type: 'recall',
      front_markdown: 'Concepto *clave* del capítulo',
      back_markdown: '- Punto uno\n- Punto dos',
      source_quote: 'Concepto *clave* del capítulo',
      item_title: 'Sistemas',
      item_author: '',
      page_number: 8,
    });
    const clozeCard = makeFlashcardWithItem({
      id: 'fc-2',
      card_type: 'cloze',
      front_markdown: 'En {{local-first}} el disco es {{c2::primario::clave}}.',
      back_markdown: 'Nota breve',
      source_quote: 'En local-first el disco es primario.',
      item_title: 'Arquitectura',
      item_author: '',
      item_file_format: 'epub',
      page_number: 3,
    });

    const tsv = buildAnkiTsv([qaCard, recallCard, clozeCard]);
    const lines = tsv.trimEnd().split('\n');

    expect(lines[0]).toBe('#separator:tab');
    expect(lines[1]).toBe('#html:true');
    expect(lines[2]).toBe('#notetype column:1');
    expect(lines[3]).toBe('#tags column:4');
    expect(lines.length).toBe(7);

    const row1Cols = lines[4]!.split('\t');
    expect(row1Cols.length).toBe(4);
    expect(row1Cols[0]).toBe('Basic');
    expect(row1Cols[1]).toBe(
      '¿Qué hace &lt;script&gt;alert(1)&lt;/script&gt;?    Segunda parte<br><strong>Negrita</strong> y <code>código</code>',
    );
    expect(row1Cols[2]).toContain(
      'Responde &amp; escapa &quot;comillas&quot;<br>Línea tras CR',
    );
    expect(row1Cols[2]).toContain('<blockquote>Cita fuente en tarjeta QA</blockquote>');
    expect(row1Cols[2]).toContain(
      '<em>Diseño &amp; Sistemas 101 (A. Autor), pág. 42</em>',
    );
    expect(row1Cols[2]!.includes('\r')).toBe(false);
    expect(row1Cols[3]).toBe('librory librory::qa book::diseno_sistemas_101');

    const row2Cols = lines[5]!.split('\t');
    expect(row2Cols.length).toBe(4);
    expect(row2Cols[0]).toBe('Basic');
    expect(row2Cols[1]).toBe('Concepto <em>clave</em> del capítulo');
    expect(row2Cols[2]).toContain('<ul><li>Punto uno</li><li>Punto dos</li></ul>');
    // Duplicated source_quote equal to front_markdown is omitted
    expect(row2Cols[2]).not.toContain('<blockquote>');
    expect(row2Cols[3]).toBe('librory librory::recall book::sistemas');

    const row3Cols = lines[6]!.split('\t');
    expect(row3Cols.length).toBe(4);
    expect(row3Cols[0]).toBe('Cloze');
    expect(row3Cols[1]).toBe(
      'En {{c1::local-first}} el disco es {{c2::primario::clave}}.',
    );
    expect(row3Cols[2]).toContain(
      '<blockquote>En local-first el disco es primario.</blockquote>',
    );
    expect(row3Cols[2]).toContain('cap. 3');
    expect(row3Cols[3]).toBe('librory librory::cloze book::arquitectura');
  });

  test('renders adversarial Markdown inputs in strictly linear O(N) time without tab/CR leaks', () => {
    const adversarial =
      '**a '.repeat(8000) + '`unclosed '.repeat(2000) + '\r\n\t' + '_x '.repeat(4000);
    const card = makeFlashcardWithItem({
      front_markdown: adversarial,
      back_markdown: '```ts\nconst x = 1 < 2;\n```',
      source_quote: '',
    });

    const t0 = performance.now();
    const tsv = buildAnkiTsv([card]);
    const elapsedMs = performance.now() - t0;

    const lines = tsv.trimEnd().split('\n');
    expect(lines.length).toBe(5);
    const cols = lines[4]!.split('\t');
    expect(cols.length).toBe(4);
    expect(cols[1]!.includes('\r')).toBe(false);
    expect(cols[2]).toContain('<pre><code>const x = 1 &lt; 2;</code></pre>');
    expect(elapsedMs).toBeLessThan(150);
  });
});

describe('SQLite migration 007 flashcards schema, triggers & FTS5 integrity', () => {
  test('applies all 7 migrations and enforces constraints, FTS5, SET NULL and CASCADE', async () => {
    const db = new Database(':memory:');
    db.exec('PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON;');

    const migrationFiles = [
      '001_initial_schema.sql',
      '002_add_favorites.sql',
      '003_add_study_sessions.sql',
      '004_add_notes.sql',
      '005_security_hardening.sql',
      '006_performance_indexes_and_fts.sql',
      '007_add_flashcards.sql',
    ];

    for (const file of migrationFiles) {
      const sql = await Bun.file(
        new URL(`../../src-tauri/migrations/${file}`, import.meta.url),
      ).text();
      db.exec(sql);
    }

    // Verify empty flashcards stats COALESCE to 0 (never NULL)
    const emptyStats = db
      .query(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date <= ?1 THEN 1 ELSE 0 END), 0) AS due_today,
          COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'new' THEN 1 ELSE 0 END), 0) AS new_cards,
          COALESCE(SUM(CASE WHEN is_suspended = 0 AND state IN ('learning', 'relearning') THEN 1 ELSE 0 END), 0) AS learning_cards,
          COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'review' AND interval_days >= 21 THEN 1 ELSE 0 END), 0) AS mature_cards,
          COALESCE(SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END), 0) AS suspended_cards,
          COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date = ?2 THEN 1 ELSE 0 END), 0) AS due_tomorrow
         FROM flashcards`,
      )
      .get('2026-12-12', '2026-12-13') as Record<string, number>;
    expect(emptyStats).toEqual({
      total: 0,
      due_today: 0,
      new_cards: 0,
      learning_cards: 0,
      mature_cards: 0,
      suspended_cards: 0,
      due_tomorrow: 0,
    });

    db.query(
      `INSERT INTO items (id, title, author, file_path, file_format)
       VALUES ('b1', 'Libro de Prueba', 'Autor', 'books/b1.pdf', 'pdf')`,
    ).run();
    db.query(
      `INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
       VALUES ('h1', 'b1', 'La epistemología práctica exige constancia.', 'Idea clave', 7, 'amber')`,
    ).run();

    // Valid flashcards + review insertion (verifying due queue order & navigation counts)
    db.query(
      `INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, highlight_color, state, due_date)
       VALUES ('fc1', 'h1', 'b1', 'qa', '¿Qué exige la epistemología práctica?', 'Constancia diaria.', 'La epistemología práctica exige constancia.', 7, 'amber', 'new', '2026-12-12')`,
    ).run();
    db.query(
      `INSERT INTO flashcards (id, item_id, card_type, front_markdown, state, due_date, is_suspended)
       VALUES ('fc2', 'b1', 'recall', 'Tarjeta reaprendiendo', 'relearning', '2026-12-12', 0)`,
    ).run();
    db.query(
      `INSERT INTO flashcards (id, item_id, card_type, front_markdown, state, due_date, is_suspended)
       VALUES ('fc3', 'b1', 'recall', 'Tarjeta suspendida', 'new', '2026-12-12', 1)`,
    ).run();
    db.query(
      `INSERT INTO flashcard_reviews (id, flashcard_id, rating, prev_interval_days, next_interval_days, prev_ease_factor, next_ease_factor, review_duration_ms, local_date)
       VALUES ('rev1', 'fc1', 3, 0, 2, 2.5, 2.5, 1400, '2026-12-12')`,
    ).run();

    const navCounts = db
      .query(
        `SELECT
          (SELECT COUNT(*) FROM items WHERE status = 'inbox') AS inbox,
          (SELECT COUNT(*) FROM items) AS all_items,
          (SELECT COUNT(*) FROM highlights) AS highlights,
          (SELECT COUNT(*) FROM flashcards WHERE is_suspended = 0 AND due_date <= COALESCE(?1, date('now', 'localtime'))) AS due_flashcards`,
      )
      .get('2026-12-12') as {
      inbox: number;
      all_items: number;
      highlights: number;
      due_flashcards: number;
    };
    expect(navCounts).toEqual({
      inbox: 1,
      all_items: 1,
      highlights: 1,
      due_flashcards: 2,
    });

    const orderedDue = db
      .query(
        `SELECT f.id
         FROM flashcards f
         LEFT JOIN items i ON i.id = f.item_id
         WHERE f.is_suspended = 0 AND f.due_date <= ?1
         ORDER BY f.due_date ASC,
           CASE f.state
             WHEN 'relearning' THEN 0
             WHEN 'learning' THEN 1
             WHEN 'review' THEN 2
             ELSE 3
           END ASC,
           f.created_at ASC`,
      )
      .all('2026-12-12') as Array<{ id: string }>;
    expect(orderedDue.map((r) => r.id)).toEqual(['fc2', 'fc1']);

    // Security triggers & CHECK constraints reject bad payloads
    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date) VALUES ('bad-date', 'Front', '12/12/2026')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, card_type, front_markdown, due_date) VALUES ('bad-type', 'invalid', 'Front', '2026-12-12')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date, ease_factor) VALUES ('bad-ef', 'Front', '2026-12-12', 1.1)`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date, page_number) VALUES ('bad-page', 'Front', '2026-12-12', 0)`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date) VALUES ('bad-front', '   ', '2026-12-12')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcard_reviews (id, flashcard_id, rating, local_date) VALUES ('bad-rev', 'fc1', 5, '2026-12-12')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO flashcard_reviews (id, flashcard_id, rating, local_date) VALUES ('bad-rev-date', 'fc1', 3, 'bad-date')`,
        )
        .run(),
    ).toThrow();

    // Accent-insensitive FTS5 search & update sync
    const ftsHit = db
      .query(
        `SELECT f.id FROM flashcards_fts
         INNER JOIN flashcards f ON f.rowid = flashcards_fts.rowid
         WHERE flashcards_fts MATCH '"epistemologia"*'`,
      )
      .all() as Array<{ id: string }>;
    expect(ftsHit).toEqual([{ id: 'fc1' }]);

    db.query(
      `UPDATE flashcards SET front_markdown = '¿Qué demanda la síntesis filosófica?' WHERE id = 'fc1'`,
    ).run();
    const oldHit = db
      .query(
        `SELECT COUNT(*) AS c FROM flashcards_fts WHERE flashcards_fts MATCH '"epistemologia"*'`,
      )
      .get() as { c: number };
    expect(oldHit.c).toBe(1); // still present in source_quote
    const newHit = db
      .query(
        `SELECT COUNT(*) AS c FROM flashcards_fts WHERE flashcards_fts MATCH '"sintesis"*'`,
      )
      .get() as { c: number };
    expect(newHit.c).toBe(1);

    // Deleting the highlight preserves the flashcard (ON DELETE SET NULL)
    db.query(`DELETE FROM highlights WHERE id = 'h1'`).run();
    const fcAfterHlDelete = db
      .query(`SELECT highlight_id FROM flashcards WHERE id = 'fc1'`)
      .get() as { highlight_id: string | null } | null;
    expect(fcAfterHlDelete).toEqual({ highlight_id: null });

    // Deleting the item cascades to flashcard, review history, and FTS5 index
    db.query(`DELETE FROM items WHERE id = 'b1'`).run();
    const fcCount = db
      .query(`SELECT COUNT(*) AS c FROM flashcards`)
      .get() as { c: number };
    const revCount = db
      .query(`SELECT COUNT(*) AS c FROM flashcard_reviews`)
      .get() as { c: number };
    const ftsCount = db
      .query(`SELECT COUNT(*) AS c FROM flashcards_fts_docsize`)
      .get() as { c: number };
    expect(fcCount.c).toBe(0);
    expect(revCount.c).toBe(0);
    expect(ftsCount.c).toBe(0);

    // Built-in FTS5 integrity check must succeed cleanly
    db.exec(
      `INSERT INTO flashcards_fts(flashcards_fts) VALUES('integrity-check');`,
    );
    db.close();
  });
});
