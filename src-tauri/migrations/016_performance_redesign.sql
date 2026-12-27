-- 16. Performance redesign: note_links backlink index, covering study/junction indexes, bookmark/item sort indexes

CREATE TABLE IF NOT EXISTS note_links (
    source_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    target_title_norm TEXT NOT NULL,
    PRIMARY KEY (source_id, target_title_norm)
);

CREATE INDEX IF NOT EXISTS idx_note_links_target
    ON note_links(target_title_norm, source_id);

DROP INDEX IF EXISTS idx_study_sessions_focus_date;
CREATE INDEX IF NOT EXISTS idx_study_sessions_focus_covering
    ON study_sessions(local_date ASC, local_hour, duration_seconds, completed, item_id)
    WHERE phase = 'focus';

DROP INDEX IF EXISTS idx_item_shelves_shelf;
CREATE INDEX IF NOT EXISTS idx_item_shelves_shelf_item
    ON item_shelves(shelf_id, item_id);

DROP INDEX IF EXISTS idx_item_tags_tag;
CREATE INDEX IF NOT EXISTS idx_item_tags_tag_item
    ON item_tags(tag_id, item_id);

CREATE INDEX IF NOT EXISTS idx_bookmarks_updated_at
    ON bookmarks(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_items_author_title
    ON items(author COLLATE NOCASE, title COLLATE NOCASE);
