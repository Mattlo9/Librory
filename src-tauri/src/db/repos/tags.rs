use crate::db::dto::{CreateTagInput, Tag, TagWithCount, UpdateTagInput};
use crate::db::repos::{clean_bounded_text, map_tag, TAG_COLUMNS};
use crate::error::AppError;
use crate::time;
use crate::validation::validate_hex_color;
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};

pub fn list_tags_with_counts(conn: &Connection) -> Result<Vec<TagWithCount>, AppError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT t.id, t.name, t.color, t.created_at, COUNT(it.item_id) AS item_count
             FROM tags t
             LEFT JOIN item_tags it ON it.tag_id = t.id
             GROUP BY t.id
             ORDER BY t.name COLLATE NOCASE ASC",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando etiquetas", err))?;

    let rows = stmt
        .query_map([], |r| {
            Ok(TagWithCount {
                tag: map_tag(r)?,
                item_count: r.get(4)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error listando etiquetas", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo etiquetas", err))?;

    Ok(rows)
}

pub fn create_tag(conn: &Connection, input: CreateTagInput) -> Result<Tag, AppError> {
    let name = clean_bounded_text(input.name.trim(), 80);
    if name.is_empty() {
        return Err(AppError::validation(
            "El nombre de la etiqueta no puede estar vacío.",
        ));
    }
    if let Some(ref color) = input.color {
        validate_hex_color(color).map_err(AppError::validation)?;
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = time::utc_now_iso();
    let sql = format!(
        "INSERT INTO tags (id, name, color, created_at)
         VALUES (?1, ?2, ?3, ?4)
         RETURNING {TAG_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando creación de etiqueta", err))?;
    stmt.query_row(params![id, name, input.color, now], map_tag)
        .map_err(|err| AppError::from_sqlite("Error creando etiqueta", err))
}

pub fn update_tag(
    conn: &Connection,
    id: &str,
    patch: UpdateTagInput,
) -> Result<Option<Tag>, AppError> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(name) = patch.name {
        let trimmed = clean_bounded_text(name.trim(), 80);
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "El nombre de la etiqueta no puede estar vacío.",
            ));
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("name = ?{}", values.len()));
    }
    if let Some(color_opt) = patch.color {
        match color_opt {
            Some(color) => {
                validate_hex_color(&color).map_err(AppError::validation)?;
                values.push(Value::Text(color));
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("color = ?{}", values.len()));
    }

    if assignments.is_empty() {
        let sql = format!("SELECT {TAG_COLUMNS} FROM tags WHERE id = ?1 LIMIT 1");
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error consultando etiqueta", err))?;
        return stmt
            .query_row(params![id], map_tag)
            .optional()
            .map_err(|err| AppError::from_sqlite("Error leyendo etiqueta", err));
    }

    values.push(Value::Text(id.to_string()));
    let sql = format!(
        "UPDATE tags SET {} WHERE id = ?{} RETURNING {TAG_COLUMNS}",
        assignments.join(", "),
        values.len()
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando actualización de etiqueta", err))?;
    stmt.query_row(params_from_iter(values.iter()), map_tag)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error actualizando etiqueta", err))
}

pub fn delete_tag(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM tags WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de etiqueta", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando etiqueta", err))?;
    Ok(())
}

pub fn assign_tag_to_item(conn: &Connection, item_id: &str, tag_id: &str) -> Result<(), AppError> {
    conn.prepare_cached(
        "INSERT INTO item_tags (item_id, tag_id) VALUES (?1, ?2)
         ON CONFLICT(item_id, tag_id) DO NOTHING",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando asignación de etiqueta", err))?
    .execute(params![item_id, tag_id])
    .map_err(|err| AppError::from_sqlite("Error asignando etiqueta", err))?;
    Ok(())
}

pub fn remove_tag_from_item(
    conn: &Connection,
    item_id: &str,
    tag_id: &str,
) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM item_tags WHERE item_id = ?1 AND tag_id = ?2")
        .map_err(|err| AppError::from_sqlite("Error preparando desasignación de etiqueta", err))?
        .execute(params![item_id, tag_id])
        .map_err(|err| AppError::from_sqlite("Error quitando etiqueta", err))?;
    Ok(())
}
