use crate::db::dto::{
    SeedSampleContentSectionPayload, SeedSampleFlashcardPayload, SeedSampleHighlightPayload,
    SeedSampleItemPayload, SeedSampleLibraryPayload, SeedSampleShelfPayload, SeedSampleTagPayload,
};
use crate::db::repos::book_content::{compress_section_text_with, new_section_compressor};
use crate::db::repos::{
    clean_book_content_text, validate_file_format, validate_flashcard_type,
    validate_highlight_color, validate_item_status, validate_item_type, validate_shelf_category,
    MAX_BOOK_CONTENT_SECTION_CHARS,
};
use crate::error::AppError;
use crate::srs::DEFAULT_EASE_FACTOR;
use crate::time;
use crate::validation::{
    validate_hex_color, validate_iso_date_key, validate_item_file_path, validate_item_rating,
    validate_publication_year,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

fn days_ago_iso(days: u64) -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let target_secs = now_secs.saturating_sub(days.saturating_mul(86_400));
    time::format_unix_millis_iso(target_secs, 0)
}

pub fn default_sample_seed_payload(local_date: Option<String>) -> SeedSampleLibraryPayload {
    let shelves = vec![
        SeedSampleShelfPayload {
            key: "projects".to_string(),
            name: "Projects".to_string(),
            parent_key: None,
            category: "project".to_string(),
            sort_order: 1,
        },
        SeedSampleShelfPayload {
            key: "areas".to_string(),
            name: "Areas".to_string(),
            parent_key: None,
            category: "area".to_string(),
            sort_order: 2,
        },
        SeedSampleShelfPayload {
            key: "authors".to_string(),
            name: "Authors".to_string(),
            parent_key: None,
            category: "author".to_string(),
            sort_order: 3,
        },
        SeedSampleShelfPayload {
            key: "dialogic".to_string(),
            name: "Dialogic Studio".to_string(),
            parent_key: Some("projects".to_string()),
            category: "project".to_string(),
            sort_order: 1,
        },
        SeedSampleShelfPayload {
            key: "flowstate".to_string(),
            name: "Flowstate".to_string(),
            parent_key: Some("projects".to_string()),
            category: "project".to_string(),
            sort_order: 2,
        },
        SeedSampleShelfPayload {
            key: "systems".to_string(),
            name: "Design & Systems".to_string(),
            parent_key: Some("areas".to_string()),
            category: "area".to_string(),
            sort_order: 1,
        },
        SeedSampleShelfPayload {
            key: "philosophy".to_string(),
            name: "Philosophy".to_string(),
            parent_key: Some("areas".to_string()),
            category: "area".to_string(),
            sort_order: 2,
        },
        SeedSampleShelfPayload {
            key: "baldwin".to_string(),
            name: "James Baldwin".to_string(),
            parent_key: Some("authors".to_string()),
            category: "author".to_string(),
            sort_order: 1,
        },
        SeedSampleShelfPayload {
            key: "meadows".to_string(),
            name: "Donella Meadows".to_string(),
            parent_key: Some("authors".to_string()),
            category: "author".to_string(),
            sort_order: 2,
        },
    ];

    let tags = vec![
        SeedSampleTagPayload {
            key: "local-first".to_string(),
            name: "local-first".to_string(),
            color: "#d4a373".to_string(),
        },
        SeedSampleTagPayload {
            key: "architecture".to_string(),
            name: "architecture".to_string(),
            color: "#7d9b76".to_string(),
        },
        SeedSampleTagPayload {
            key: "strategy".to_string(),
            name: "strategy".to_string(),
            color: "#6d8aa6".to_string(),
        },
        SeedSampleTagPayload {
            key: "essays".to_string(),
            name: "essays".to_string(),
            color: "#b57468".to_string(),
        },
    ];

    let items = vec![
        SeedSampleItemPayload {
            slug: "agile-strategy-guide".to_string(),
            title: "Agile Strategy Guide".to_string(),
            author: "Dialogic Press".to_string(),
            item_type: "summary".to_string(),
            status: "reference".to_string(),
            file_format: "pdf".to_string(),
            page_count: 42,
            current_page: 42,
            notes: "Síntesis práctica sobre decisiones estratégicas iterativas y posicionamiento."
                .to_string(),
            opened_at: Some(days_ago_iso(2)),
            rating: Some(4),
            publication_year: Some(2023),
            started_at: Some(days_ago_iso(12)),
            shelves: vec!["dialogic".to_string()],
            tags: vec!["strategy".to_string()],
        },
        SeedSampleItemPayload {
            slug: "anduril-comms-strategy".to_string(),
            title: "Anduril Comms Strategy: 18 Rules".to_string(),
            author: "Lulu Cheng Meservey".to_string(),
            item_type: "article".to_string(),
            status: "reading".to_string(),
            file_format: "pdf".to_string(),
            page_count: 14,
            current_page: 8,
            notes: "Reglas directas de narrativa y comunicación estratégica sin fricción."
                .to_string(),
            opened_at: Some(days_ago_iso(1)),
            rating: Some(4),
            publication_year: Some(2024),
            started_at: Some(days_ago_iso(4)),
            shelves: vec!["dialogic".to_string()],
            tags: vec!["strategy".to_string(), "essays".to_string()],
        },
        SeedSampleItemPayload {
            slug: "artists-struggle-for-integrity".to_string(),
            title: "The Artist's Struggle for Integrity".to_string(),
            author: "James Baldwin".to_string(),
            item_type: "article".to_string(),
            status: "finished".to_string(),
            file_format: "pdf".to_string(),
            page_count: 19,
            current_page: 19,
            notes: "Sobre la responsabilidad del creador frente a su propio oficio.".to_string(),
            opened_at: None,
            rating: Some(5),
            publication_year: Some(1963),
            started_at: Some(days_ago_iso(18)),
            shelves: vec![
                "dialogic".to_string(),
                "baldwin".to_string(),
                "philosophy".to_string(),
            ],
            tags: vec!["essays".to_string()],
        },
        SeedSampleItemPayload {
            slug: "effectual-entrepreneurship".to_string(),
            title: "Effectual Entrepreneurship".to_string(),
            author: "Stuart Read".to_string(),
            item_type: "book".to_string(),
            status: "reading".to_string(),
            file_format: "epub".to_string(),
            page_count: 268,
            current_page: 112,
            notes:
                "Principios de efectuación: partir de los medios disponibles en lugar de predecir."
                    .to_string(),
            opened_at: Some(days_ago_iso(3)),
            rating: Some(4),
            publication_year: Some(2011),
            started_at: Some(days_ago_iso(10)),
            shelves: vec!["dialogic".to_string()],
            tags: vec!["strategy".to_string()],
        },
        SeedSampleItemPayload {
            slug: "strategic-independent".to_string(),
            title: "Strategic Independent".to_string(),
            author: "Tom Critchlow".to_string(),
            item_type: "book".to_string(),
            status: "to_read".to_string(),
            file_format: "epub".to_string(),
            page_count: 184,
            current_page: 0,
            notes: "Modelo mental para consultoría independiente y pensamiento sistémico."
                .to_string(),
            opened_at: None,
            rating: None,
            publication_year: Some(2022),
            started_at: None,
            shelves: vec!["dialogic".to_string(), "systems".to_string()],
            tags: vec!["strategy".to_string()],
        },
        SeedSampleItemPayload {
            slug: "pip-decks-storyteller".to_string(),
            title: "PIP Decks: Storyteller Tactics".to_string(),
            author: "Charles Burdett".to_string(),
            item_type: "course".to_string(),
            status: "reference".to_string(),
            file_format: "pdf".to_string(),
            page_count: 54,
            current_page: 21,
            notes: "Baraja visual de estructuras narrativas para presentaciones y ensayos."
                .to_string(),
            opened_at: None,
            rating: Some(4),
            publication_year: Some(2021),
            started_at: None,
            shelves: vec!["dialogic".to_string()],
            tags: vec!["strategy".to_string()],
        },
        SeedSampleItemPayload {
            slug: "pip-decks-brand-tactics".to_string(),
            title: "PIP Decks: Brand Tactics".to_string(),
            author: "Jarek Durnian".to_string(),
            item_type: "course".to_string(),
            status: "reference".to_string(),
            file_format: "pdf".to_string(),
            page_count: 54,
            current_page: 10,
            notes: "Sistema táctico de posicionamiento y coherencia visual.".to_string(),
            opened_at: None,
            rating: None,
            publication_year: Some(2022),
            started_at: None,
            shelves: vec!["dialogic".to_string()],
            tags: vec!["strategy".to_string()],
        },
        SeedSampleItemPayload {
            slug: "thinking-in-systems".to_string(),
            title: "Thinking in Systems: A Primer".to_string(),
            author: "Donella H. Meadows".to_string(),
            item_type: "book".to_string(),
            status: "finished".to_string(),
            file_format: "epub".to_string(),
            page_count: 240,
            current_page: 240,
            notes: "Stocks, flujos, bucles de retroalimentación y puntos de apalancamiento."
                .to_string(),
            opened_at: Some(days_ago_iso(5)),
            rating: Some(5),
            publication_year: Some(2008),
            started_at: Some(days_ago_iso(24)),
            shelves: vec!["meadows".to_string(), "systems".to_string()],
            tags: vec!["architecture".to_string()],
        },
        SeedSampleItemPayload {
            slug: "local-first-software".to_string(),
            title: "Local-First Software: You Own Your Data".to_string(),
            author: "Martin Kleppmann et al.".to_string(),
            item_type: "paper".to_string(),
            status: "reference".to_string(),
            file_format: "pdf".to_string(),
            page_count: 25,
            current_page: 25,
            notes: "Manifiesto fundacional sobre CRDTs, propiedad de datos y apps sin nube."
                .to_string(),
            opened_at: Some(days_ago_iso(0)),
            rating: Some(5),
            publication_year: Some(2019),
            started_at: Some(days_ago_iso(7)),
            shelves: vec!["systems".to_string(), "flowstate".to_string()],
            tags: vec!["local-first".to_string(), "architecture".to_string()],
        },
        SeedSampleItemPayload {
            slug: "sqlite-fts5-internals".to_string(),
            title: "SQLite FTS5 Extension & Ranking Notes".to_string(),
            author: "D. Richard Hipp".to_string(),
            item_type: "paper".to_string(),
            status: "to_read".to_string(),
            file_format: "pdf".to_string(),
            page_count: 32,
            current_page: 0,
            notes: "Notas técnicas sobre BM25, tokenización unicode61 y tablas externas."
                .to_string(),
            opened_at: None,
            rating: None,
            publication_year: Some(2024),
            started_at: None,
            shelves: vec!["systems".to_string()],
            tags: vec!["local-first".to_string(), "architecture".to_string()],
        },
        SeedSampleItemPayload {
            slug: "phenomenology-of-the-hand".to_string(),
            title: "Phenomenology of the Hand".to_string(),
            author: "Helena Vance".to_string(),
            item_type: "paper".to_string(),
            status: "inbox".to_string(),
            file_format: "pdf".to_string(),
            page_count: 28,
            current_page: 0,
            notes: "Por clasificar dentro del proyecto Flowstate.".to_string(),
            opened_at: None,
            rating: None,
            publication_year: Some(2025),
            started_at: None,
            shelves: vec!["flowstate".to_string(), "philosophy".to_string()],
            tags: vec!["essays".to_string()],
        },
        SeedSampleItemPayload {
            slug: "reading-notes-inbox-draft".to_string(),
            title: "Apuntes sobre Arquitectura Minimalista".to_string(),
            author: "Borrador personal".to_string(),
            item_type: "unsorted".to_string(),
            status: "inbox".to_string(),
            file_format: "pdf".to_string(),
            page_count: 9,
            current_page: 0,
            notes: "Recién ingresado a Inbox para etiquetar y mover a una estantería.".to_string(),
            opened_at: None,
            rating: None,
            publication_year: None,
            started_at: None,
            shelves: vec![],
            tags: vec!["architecture".to_string()],
        },
    ];

    SeedSampleLibraryPayload {
        shelves,
        tags,
        items,
        highlights: vec![
            SeedSampleHighlightPayload {
                item_slug: "local-first-software".to_string(),
                quote_text: "In local-first software, the availability of your data does not depend on any server remaining online.".to_string(),
                note_markdown: "Principio base de Librory: el disco local y SQLite son la única fuente de verdad.".to_string(),
                page_number: 4,
                color: "amber".to_string(),
            },
            SeedSampleHighlightPayload {
                item_slug: "thinking-in-systems".to_string(),
                quote_text: "Purposes are deduced from behavior, not from rhetoric or stated goals.".to_string(),
                note_markdown: "Observar cómo se navega realmente la biblioteca importa más que la taxonomía teórica.".to_string(),
                page_number: 14,
                color: "sage".to_string(),
            },
        ],
        flashcards: vec![
            SeedSampleFlashcardPayload {
                item_slug: "local-first-software".to_string(),
                highlight_index: Some(0),
                card_type: "cloze".to_string(),
                front_markdown: "In local-first software, the {{availability of your data}} does not depend on {{any server remaining online}}.".to_string(),
                back_markdown: "Principio base de Librory: el disco local y SQLite son la única fuente de verdad.".to_string(),
                source_quote: "In local-first software, the availability of your data does not depend on any server remaining online.".to_string(),
                page_number: Some(4),
                highlight_color: Some("amber".to_string()),
            },
            SeedSampleFlashcardPayload {
                item_slug: "thinking-in-systems".to_string(),
                highlight_index: Some(1),
                card_type: "qa".to_string(),
                front_markdown: "Según Donella Meadows, ¿a partir de qué se deduce el propósito real de un sistema?".to_string(),
                back_markdown: "A partir de su comportamiento observable en la práctica, no de su retórica ni de los objetivos declarados.".to_string(),
                source_quote: "Purposes are deduced from behavior, not from rhetoric or stated goals.".to_string(),
                page_number: Some(14),
                highlight_color: Some("sage".to_string()),
            },
        ],
        content_sections: vec![
            SeedSampleContentSectionPayload {
                item_slug: "local-first-software".to_string(),
                page_number: 4,
                section_title: "Seven Ideals for Local-First Software".to_string(),
                content: "In local-first software, the availability of your data does not depend on any server remaining online. Full-text indexing stays on your own machine with zero cloud lock-in and instant offline search.".to_string(),
            },
            SeedSampleContentSectionPayload {
                item_slug: "local-first-software".to_string(),
                page_number: 12,
                section_title: "Ownership and Long-Term Preservation".to_string(),
                content: "Unlike SaaS silos where your archive can vanish when a startup pivots, storing EPUB, PDF, and SQLite databases locally guarantees agency over your personal library for decades.".to_string(),
            },
            SeedSampleContentSectionPayload {
                item_slug: "thinking-in-systems".to_string(),
                page_number: 14,
                section_title: "Chapter 1: The Basics — Stocks, Flows, and Feedback".to_string(),
                content: "Purposes are deduced from behavior, not from rhetoric or stated goals. A balancing feedback loop seeks equilibrium and resists sudden shocks inside complex adaptive systems.".to_string(),
            },
            SeedSampleContentSectionPayload {
                item_slug: "sqlite-fts5-internals".to_string(),
                page_number: 9,
                section_title: "External Content Tables and BM25 Ranking".to_string(),
                content: "An external-content FTS5 virtual table uses content_rowid to mirror paragraphs without duplicating raw document pages inside internal shadow storage, ranking matches with BM25.".to_string(),
            },
            SeedSampleContentSectionPayload {
                item_slug: "effectual-entrepreneurship".to_string(),
                page_number: 38,
                section_title: "Bird-in-Hand and Affordable Loss".to_string(),
                content: "Expert entrepreneurs start with who they are, what they know, and whom they know, iterating collaboratively with committed stakeholders rather than waiting for predictive forecasts.".to_string(),
            },
        ],
        local_date,
    }
}

pub fn validate_seed_payload(payload: &SeedSampleLibraryPayload) -> Result<Vec<String>, AppError> {
    for shelf in &payload.shelves {
        validate_shelf_category(&shelf.category)?;
    }
    for tag in &payload.tags {
        validate_hex_color(&tag.color).map_err(AppError::validation)?;
    }
    let mut item_paths = Vec::with_capacity(payload.items.len());
    for spec in &payload.items {
        validate_item_type(&spec.item_type)?;
        validate_item_status(&spec.status)?;
        validate_file_format(&spec.file_format)?;
        let file_path = format!("sample/{}.{}", spec.slug, spec.file_format);
        validate_item_file_path(&file_path).map_err(AppError::validation)?;
        if let Some(rating) = spec.rating {
            validate_item_rating(rating).map_err(AppError::validation)?;
        }
        if let Some(year) = spec.publication_year {
            validate_publication_year(year).map_err(AppError::validation)?;
        }
        item_paths.push(file_path);
    }
    for hl in &payload.highlights {
        validate_highlight_color(&hl.color)?;
    }
    for fc in &payload.flashcards {
        validate_flashcard_type(&fc.card_type)?;
        if let Some(p) = fc.page_number {
            if p <= 0 {
                return Err(AppError::validation(
                    "El número de página de la flashcard de ejemplo debe ser positivo.",
                ));
            }
        }
        if let Some(ref c) = fc.highlight_color {
            validate_highlight_color(c)?;
        }
    }
    for sec in &payload.content_sections {
        if sec.page_number <= 0 {
            return Err(AppError::validation(
                "El número de página de la sección de ejemplo debe ser positivo.",
            ));
        }
        if sec.content.trim().is_empty() {
            return Err(AppError::validation(
                "El contenido de la sección de ejemplo no puede estar vacío.",
            ));
        }
    }
    if let Some(ref d) = payload.local_date {
        validate_iso_date_key(d).map_err(AppError::validation)?;
    }
    Ok(item_paths)
}

pub fn seed_sample_library(
    tx: &Transaction<'_>,
    payload: &SeedSampleLibraryPayload,
    item_paths: &[String],
) -> Result<(), AppError> {
    let has_samples: bool = {
        let mut stmt = tx
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE file_path GLOB 'sample/*')")
            .map_err(|err| AppError::from_sqlite("Error verificando colección de ejemplo", err))?;
        stmt.query_row([], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error verificando colección de ejemplo", err))?
    };
    if has_samples {
        return Ok(());
    }

    let now = time::utc_now_iso();
    let mut shelf_id_by_key: HashMap<String, String> = HashMap::new();

    {
        let mut stmt_find_child = tx
            .prepare_cached(
                "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id = ?2 LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;
        let mut stmt_find_root = tx
            .prepare_cached(
                "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id IS NULL LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;
        let mut stmt_insert_shelf = tx
            .prepare_cached(
                "INSERT INTO shelves (id, name, parent_id, category, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;

        for shelf in &payload.shelves {
            let parent_id = shelf
                .parent_key
                .as_ref()
                .and_then(|pk| shelf_id_by_key.get(pk))
                .cloned();

            let existing_id: Option<String> = match &parent_id {
                Some(pid) => stmt_find_child
                    .query_row(params![shelf.name, pid], |r| r.get(0))
                    .optional()
                    .map_err(|err| AppError::from_sqlite("Error buscando estantería demo", err))?,
                None => stmt_find_root
                    .query_row(params![shelf.name], |r| r.get(0))
                    .optional()
                    .map_err(|err| AppError::from_sqlite("Error buscando estantería demo", err))?,
            };

            let resolved_id = match existing_id {
                Some(id) => id,
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_shelf
                        .execute(params![
                            id,
                            shelf.name,
                            parent_id,
                            shelf.category,
                            shelf.sort_order,
                            now,
                            now
                        ])
                        .map_err(|err| {
                            AppError::from_sqlite("Error insertando estantería demo", err)
                        })?;
                    id
                }
            };
            shelf_id_by_key.insert(shelf.key.clone(), resolved_id);
        }
    }

    let mut tag_id_by_key: HashMap<String, String> = HashMap::new();
    {
        let mut stmt_find_tag = tx
            .prepare_cached("SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE LIMIT 1")
            .map_err(|err| AppError::from_sqlite("Error preparando etiqueta demo", err))?;
        let mut stmt_insert_tag = tx
            .prepare_cached(
                "INSERT INTO tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando etiqueta demo", err))?;

        for tag in &payload.tags {
            let existing_id: Option<String> = stmt_find_tag
                .query_row(params![tag.name], |r| r.get(0))
                .optional()
                .map_err(|err| AppError::from_sqlite("Error buscando etiqueta demo", err))?;
            let resolved_id = match existing_id {
                Some(id) => id,
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_tag
                        .execute(params![id, tag.name, tag.color, now])
                        .map_err(|err| {
                            AppError::from_sqlite("Error insertando etiqueta demo", err)
                        })?;
                    id
                }
            };
            tag_id_by_key.insert(tag.key.clone(), resolved_id);
        }
    }

    let mut item_id_by_slug: HashMap<String, String> = HashMap::new();
    {
        let mut stmt_insert_item = tx
            .prepare_cached(
                "INSERT INTO items (
                    id, title, author, type, status, file_path, cover_path, file_format,
                    file_size, page_count, current_page, is_favorite, notes, rating,
                    publication_year, started_at, finished_at, last_opened_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, 0, ?8, ?9, 0, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando libro demo", err))?;
        let mut stmt_link_shelf = tx
            .prepare_cached(
                "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, shelf_id) DO NOTHING",
            )
            .map_err(|err| AppError::from_sqlite("Error vinculando estantería demo", err))?;
        let mut stmt_link_tag = tx
            .prepare_cached(
                "INSERT INTO item_tags (item_id, tag_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, tag_id) DO NOTHING",
            )
            .map_err(|err| AppError::from_sqlite("Error vinculando etiqueta demo", err))?;

        for (spec, file_path) in payload.items.iter().zip(item_paths.iter()) {
            let item_id = uuid::Uuid::new_v4().to_string();
            let finished_at = if spec.status == "finished" {
                Some(now.clone())
            } else {
                None
            };
            stmt_insert_item
                .execute(params![
                    item_id,
                    spec.title,
                    spec.author,
                    spec.item_type,
                    spec.status,
                    file_path,
                    spec.file_format,
                    spec.page_count.max(0),
                    spec.current_page.max(0),
                    spec.notes,
                    spec.rating,
                    spec.publication_year,
                    spec.started_at,
                    finished_at,
                    spec.opened_at,
                    now,
                ])
                .map_err(|err| AppError::from_sqlite("Error insertando libro demo", err))?;

            for sk in &spec.shelves {
                if let Some(shelf_id) = shelf_id_by_key.get(sk) {
                    stmt_link_shelf
                        .execute(params![item_id, shelf_id])
                        .map_err(|err| {
                            AppError::from_sqlite("Error asignando estantería demo", err)
                        })?;
                }
            }
            for tk in &spec.tags {
                if let Some(tag_id) = tag_id_by_key.get(tk) {
                    stmt_link_tag
                        .execute(params![item_id, tag_id])
                        .map_err(|err| {
                            AppError::from_sqlite("Error asignando etiqueta demo", err)
                        })?;
                }
            }
            item_id_by_slug.insert(spec.slug.clone(), item_id);
        }
    }

    let mut seeded_highlight_ids: Vec<Option<String>> =
        Vec::with_capacity(payload.highlights.len());
    {
        let mut stmt_insert_hl = tx
            .prepare_cached(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando subrayado demo", err))?;

        for hl in &payload.highlights {
            if let Some(item_id) = item_id_by_slug.get(&hl.item_slug) {
                let hl_id = uuid::Uuid::new_v4().to_string();
                stmt_insert_hl
                    .execute(params![
                        hl_id,
                        item_id,
                        hl.quote_text,
                        hl.note_markdown,
                        hl.page_number,
                        hl.color,
                        now
                    ])
                    .map_err(|err| AppError::from_sqlite("Error insertando subrayado demo", err))?;
                seeded_highlight_ids.push(Some(hl_id));
            } else {
                seeded_highlight_ids.push(None);
            }
        }
    }

    if !payload.flashcards.is_empty() {
        let sample_due_date = match payload.local_date {
            Some(ref d) => d.clone(),
            None => tx
                .query_row("SELECT date('now', 'localtime')", [], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|err| AppError::from_sqlite("Error resolviendo fecha demo", err))?,
        };
        let mut stmt_insert_fc = tx
            .prepare_cached(
                "INSERT INTO flashcards (
                    id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                    source_quote, page_number, highlight_color, state, due_date,
                    interval_days, ease_factor, repetitions, lapses, is_suspended,
                    last_reviewed_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando flashcard demo", err))?;

        for fc in &payload.flashcards {
            if let Some(item_id) = item_id_by_slug.get(&fc.item_slug) {
                let highlight_id = fc
                    .highlight_index
                    .and_then(|idx| seeded_highlight_ids.get(idx))
                    .and_then(|opt| opt.as_ref())
                    .cloned();
                let fc_id = uuid::Uuid::new_v4().to_string();
                stmt_insert_fc
                    .execute(params![
                        fc_id,
                        highlight_id,
                        item_id,
                        fc.card_type,
                        fc.front_markdown,
                        fc.back_markdown,
                        fc.source_quote,
                        fc.page_number,
                        fc.highlight_color,
                        sample_due_date,
                        DEFAULT_EASE_FACTOR,
                        now
                    ])
                    .map_err(|err| AppError::from_sqlite("Error insertando flashcard demo", err))?;
            }
        }
    }

    if !payload.content_sections.is_empty() {
        let mut stmt_insert_sec = tx
            .prepare_cached(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
                 VALUES (?1, ?2, ?3, '', ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando sección demo", err))?;
        let mut stmt_insert_fts = tx
            .prepare_cached(
                "INSERT INTO book_content_fts (rowid, section_title, content)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando FTS demo", err))?;
        let mut stmt_upsert_status = tx
            .prepare_cached(
                "INSERT INTO book_index_status (
                    item_id, status, section_count, word_count, error_message, indexed_at
                 ) VALUES (?1, 'indexed', ?2, ?3, '', ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estado demo", err))?;

        let mut compressor = new_section_compressor()?;
        let mut stats_by_item: HashMap<String, (i64, i64)> = HashMap::new();
        for sec in &payload.content_sections {
            if let Some(item_id) = item_id_by_slug.get(&sec.item_slug) {
                let clean_title = clean_book_content_text(sec.section_title.trim(), 256);
                let clean_body =
                    clean_book_content_text(sec.content.trim(), MAX_BOOK_CONTENT_SECTION_CHARS);
                let body_trimmed = clean_body.trim();
                if body_trimmed.is_empty() {
                    continue;
                }
                let compressed = compress_section_text_with(&mut compressor, body_trimmed)?;
                let words = body_trimmed.split_whitespace().count() as i64;
                stmt_insert_sec
                    .execute(params![item_id, sec.page_number, clean_title, compressed])
                    .map_err(|err| AppError::from_sqlite("Error insertando sección demo", err))?;
                let rowid = tx.last_insert_rowid();
                stmt_insert_fts
                    .execute(params![rowid, clean_title, body_trimmed])
                    .map_err(|err| AppError::from_sqlite("Error indexando sección demo", err))?;
                let entry = stats_by_item.entry(item_id.clone()).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += words;
            }
        }

        for (item_id, (sec_count, word_count)) in stats_by_item {
            stmt_upsert_status
                .execute(params![item_id, sec_count, word_count, now])
                .map_err(|err| AppError::from_sqlite("Error guardando estado demo", err))?;
        }
    }

    Ok(())
}

pub fn clear_sample_library_items(conn: &Connection) -> Result<Vec<String>, AppError> {
    let mut stmt = conn
        .prepare_cached("DELETE FROM items WHERE file_path GLOB 'sample/*' RETURNING id")
        .map_err(|err| AppError::from_sqlite("Error preparando limpieza de ejemplo", err))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|err| AppError::from_sqlite("Error limpiando colección de ejemplo", err))?;
    let mut deleted_ids = Vec::new();
    for row in rows {
        deleted_ids
            .push(row.map_err(|err| AppError::from_sqlite("Error leyendo IDs eliminados", err))?);
    }
    Ok(deleted_ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn clear_sample_library_returns_deleted_sample_ids_only() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('sample-1', 'Demo', 'Autor', 'sample/demo.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('real-1', 'Real', 'Autor', 'books/real.pdf', 'pdf')",
                [],
            )
            .unwrap();

            let deleted = clear_sample_library_items(conn)?;
            assert_eq!(deleted, vec!["sample-1".to_string()]);
            let remaining: i64 = conn
                .query_row("SELECT COUNT(*) FROM items WHERE id = 'real-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(remaining, 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn default_rust_sample_seed_populates_compressed_searchable_content() {
        let pool = DbPool::open_in_memory().unwrap();
        let payload = default_sample_seed_payload(Some("2026-12-15".to_string()));
        let item_paths = validate_seed_payload(&payload).unwrap();
        assert_eq!(item_paths.len(), 12);

        pool.with_write_tx(|tx| seed_sample_library(tx, &payload, &item_paths))
            .unwrap();

        pool.with_read_tx(|tx| {
            let hits = crate::db::repos::book_content::search_book_content_fts(
                tx,
                "cloud",
                None,
                None,
                None,
                Some(10),
                Some(0),
            )?;
            assert_eq!(hits.total_hits, 1);
            assert!(hits.hits[0].snippet.contains('\u{E000}'));
            Ok(())
        })
        .unwrap();
    }
}
