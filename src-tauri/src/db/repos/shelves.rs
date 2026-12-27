use crate::db::dto::{CreateShelfInput, Shelf, ShelfWithCount, UpdateShelfInput};
use crate::db::repos::{
    clean_bounded_text, dedup_bulk_ids, map_shelf, validate_shelf_category, SHELF_COLUMNS,
};
use crate::error::AppError;
use crate::time;
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, Transaction,
};
use std::collections::{HashMap, HashSet};

pub fn aggregate_shelf_counts(
    shelves: Vec<Shelf>,
    links: Vec<(String, String)>,
) -> Vec<ShelfWithCount> {
    let shelf_count = shelves.len();
    let mut shelf_idx_by_id: HashMap<&str, usize> = HashMap::with_capacity(shelf_count);
    for (idx, shelf) in shelves.iter().enumerate() {
        shelf_idx_by_id.insert(shelf.id.as_str(), idx);
    }

    let mut children: Vec<Vec<usize>> = vec![Vec::new(); shelf_count];
    for (idx, shelf) in shelves.iter().enumerate() {
        if let Some(ref pid) = shelf.parent_id {
            if let Some(&parent_idx) = shelf_idx_by_id.get(pid.as_str()) {
                children[parent_idx].push(idx);
            }
        }
    }

    let mut item_intern: HashMap<String, u32> = HashMap::new();
    let mut next_item_id: u32 = 0;
    let mut direct_items: Vec<Vec<u32>> = vec![Vec::new(); shelf_count];
    for (item_id, shelf_id) in links {
        if let Some(&s_idx) = shelf_idx_by_id.get(shelf_id.as_str()) {
            let interned = *item_intern.entry(item_id).or_insert_with(|| {
                let assigned = next_item_id;
                next_item_id = next_item_id.saturating_add(1);
                assigned
            });
            direct_items[s_idx].push(interned);
        }
    }

    drop(shelf_idx_by_id);
    drop(item_intern);

    let mut visited_gen: Vec<u32> = vec![0; shelf_count];
    let mut current_gen: u32 = 0;
    let mut stack: Vec<usize> = Vec::new();
    let mut distinct_items: HashSet<u32> = HashSet::new();

    shelves
        .into_iter()
        .enumerate()
        .map(|(idx, shelf)| {
            let direct_count = direct_items[idx].len() as i64;
            let total_count = if children[idx].is_empty() {
                direct_count
            } else {
                current_gen = current_gen.wrapping_add(1);
                if current_gen == 0 {
                    visited_gen.fill(0);
                    current_gen = 1;
                }
                stack.clear();
                distinct_items.clear();
                stack.push(idx);
                visited_gen[idx] = current_gen;
                while let Some(node) = stack.pop() {
                    for &item_u32 in &direct_items[node] {
                        distinct_items.insert(item_u32);
                    }
                    for &child in &children[node] {
                        if visited_gen[child] != current_gen {
                            visited_gen[child] = current_gen;
                            stack.push(child);
                        }
                    }
                }
                distinct_items.len() as i64
            };
            ShelfWithCount {
                shelf,
                direct_item_count: direct_count,
                item_count: total_count,
            }
        })
        .collect()
}

pub fn expand_shelf_descendants(shelves: &[Shelf], root_id: &str) -> Vec<String> {
    let mut children_by_parent: HashMap<&str, Vec<&str>> = HashMap::new();
    for shelf in shelves {
        if let Some(ref pid) = shelf.parent_id {
            children_by_parent
                .entry(pid.as_str())
                .or_default()
                .push(shelf.id.as_str());
        }
    }

    let mut result = Vec::new();
    let mut visited = HashSet::new();
    let mut stack = vec![root_id];
    visited.insert(root_id);
    while let Some(current) = stack.pop() {
        result.push(current.to_string());
        if let Some(children) = children_by_parent.get(current) {
            for &child in children {
                if visited.insert(child) {
                    stack.push(child);
                }
            }
        }
    }
    result
}

pub type ItemShelfLink = (String, String);

pub fn list_shelves_raw(
    tx: &Transaction<'_>,
) -> Result<(Vec<Shelf>, Vec<ItemShelfLink>), AppError> {
    let shelves_sql = format!(
        "SELECT {SHELF_COLUMNS} FROM shelves ORDER BY sort_order ASC, name COLLATE NOCASE ASC"
    );
    let shelves: Vec<Shelf> = {
        let mut stmt_s = tx
            .prepare_cached(&shelves_sql)
            .map_err(|err| AppError::from_sqlite("Error preparando estanterías", err))?;
        let rows = stmt_s
            .query_map([], map_shelf)
            .map_err(|err| AppError::from_sqlite("Error consultando estanterías", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo estanterías", err))?
    };

    let links: Vec<(String, String)> = {
        let mut stmt_l = tx
            .prepare_cached("SELECT item_id, shelf_id FROM item_shelves")
            .map_err(|err| {
                AppError::from_sqlite("Error consultando vínculos de estanterías", err)
            })?;
        let rows = stmt_l
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|err| AppError::from_sqlite("Error leyendo vínculos de estanterías", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo vínculos de estanterías", err))?
    };

    Ok((shelves, links))
}

pub fn create_shelf(conn: &Connection, input: CreateShelfInput) -> Result<Shelf, AppError> {
    let name = clean_bounded_text(input.name.trim(), 160);
    if name.is_empty() {
        return Err(AppError::validation(
            "El nombre de la estantería no puede estar vacío.",
        ));
    }
    let category =
        validate_shelf_category(input.category.as_deref().unwrap_or("custom"))?.to_string();
    let sort_order = input.sort_order.unwrap_or(0);
    let id = uuid::Uuid::new_v4().to_string();
    let now = time::utc_now_iso();

    let sql = format!(
        "INSERT INTO shelves (id, name, parent_id, category, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         RETURNING {SHELF_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando creación de estantería", err))?;
    stmt.query_row(
        params![id, name, input.parent_id, category, sort_order, now, now],
        map_shelf,
    )
    .map_err(|err| AppError::from_sqlite("Error creando estantería", err))
}

pub struct PreparedShelfUpdate {
    pub new_parent_check: Option<String>,
    pub assignments: Vec<String>,
    pub values: Vec<Value>,
}

pub fn prepare_shelf_update(
    id: &str,
    patch: UpdateShelfInput,
) -> Result<PreparedShelfUpdate, AppError> {
    let new_parent_check = match &patch.parent_id {
        Some(Some(new_parent)) => {
            if new_parent == id {
                return Err(AppError::validation(
                    "Una estantería no puede ser su propio padre.",
                ));
            }
            Some(new_parent.clone())
        }
        _ => None,
    };

    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(name) = patch.name {
        let trimmed = clean_bounded_text(name.trim(), 160);
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "El nombre de la estantería no puede estar vacío.",
            ));
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("name = ?{}", values.len()));
    }
    if let Some(parent_opt) = patch.parent_id {
        match parent_opt {
            Some(pid) => values.push(Value::Text(pid)),
            None => values.push(Value::Null),
        }
        assignments.push(format!("parent_id = ?{}", values.len()));
    }
    if let Some(category) = patch.category {
        validate_shelf_category(&category)?;
        values.push(Value::Text(category));
        assignments.push(format!("category = ?{}", values.len()));
    }
    if let Some(sort_order) = patch.sort_order {
        values.push(Value::Integer(sort_order));
        assignments.push(format!("sort_order = ?{}", values.len()));
    }

    Ok(PreparedShelfUpdate {
        new_parent_check,
        assignments,
        values,
    })
}

pub fn apply_shelf_update(
    tx: &Transaction<'_>,
    id: &str,
    mut prepared: PreparedShelfUpdate,
) -> Result<Option<Shelf>, AppError> {
    if let Some(ref new_parent) = prepared.new_parent_check {
        let creates_cycle: bool = {
            let mut stmt = tx
                .prepare_cached(
                    "WITH RECURSIVE descendants(sid) AS (
                        SELECT ?1
                        UNION
                        SELECT s.id FROM shelves s INNER JOIN descendants d ON s.parent_id = d.sid
                     )
                     SELECT EXISTS(SELECT 1 FROM descendants WHERE sid = ?2)",
                )
                .map_err(|err| {
                    AppError::from_sqlite("Error verificando ciclos de estantería", err)
                })?;
            stmt.query_row(params![id, new_parent], |r| r.get::<_, i64>(0))
                .map(|v| v != 0)
                .map_err(|err| {
                    AppError::from_sqlite("Error verificando ciclos de estantería", err)
                })?
        };
        if creates_cycle {
            return Err(AppError::validation(
                "No se puede mover una estantería dentro de sus propias sub-estanterías.",
            ));
        }
    }

    if prepared.assignments.is_empty() {
        let select_sql = format!("SELECT {SHELF_COLUMNS} FROM shelves WHERE id = ?1 LIMIT 1");
        let mut stmt = tx
            .prepare_cached(&select_sql)
            .map_err(|err| AppError::from_sqlite("Error consultando estantería", err))?;
        return stmt
            .query_row(params![id], map_shelf)
            .optional()
            .map_err(|err| AppError::from_sqlite("Error leyendo estantería", err));
    }

    let now = time::utc_now_iso();
    prepared.values.push(Value::Text(now));
    prepared
        .assignments
        .push(format!("updated_at = ?{}", prepared.values.len()));
    prepared.values.push(Value::Text(id.to_string()));

    let update_sql = format!(
        "UPDATE shelves SET {} WHERE id = ?{} RETURNING {SHELF_COLUMNS}",
        prepared.assignments.join(", "),
        prepared.values.len()
    );
    let mut stmt = tx.prepare(&update_sql).map_err(|err| {
        AppError::from_sqlite("Error preparando actualización de estantería", err)
    })?;
    stmt.query_row(params_from_iter(prepared.values.iter()), map_shelf)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error actualizando estantería", err))
}

pub fn delete_shelf(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM shelves WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de estantería", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando estantería", err))?;
    Ok(())
}

pub fn assign_item_to_shelf(
    conn: &Connection,
    item_id: &str,
    shelf_id: &str,
) -> Result<(), AppError> {
    conn.prepare_cached(
        "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
         ON CONFLICT(item_id, shelf_id) DO NOTHING",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando asignación a estantería", err))?
    .execute(params![item_id, shelf_id])
    .map_err(|err| AppError::from_sqlite("Error asignando libro a estantería", err))?;
    Ok(())
}

pub fn remove_item_from_shelf(
    conn: &Connection,
    item_id: &str,
    shelf_id: &str,
) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM item_shelves WHERE item_id = ?1 AND shelf_id = ?2")
        .map_err(|err| AppError::from_sqlite("Error preparando desasignación de estantería", err))?
        .execute(params![item_id, shelf_id])
        .map_err(|err| AppError::from_sqlite("Error quitando libro de estantería", err))?;
    Ok(())
}

pub fn bulk_assign_items_to_shelf(
    tx: &Transaction<'_>,
    item_ids: Vec<String>,
    shelf_id: &str,
) -> Result<(), AppError> {
    let unique = dedup_bulk_ids(item_ids)?;
    if unique.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|_| AppError::internal("Error serializando IDs en lote."))?;
    tx.prepare_cached(
        "INSERT INTO item_shelves (item_id, shelf_id)
         SELECT value, ?2 FROM json_each(?1)
         ON CONFLICT(item_id, shelf_id) DO NOTHING",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando asignación en lote", err))?
    .execute(params![ids_json, shelf_id])
    .map_err(|err| AppError::from_sqlite("Error asignando elementos en lote", err))?;
    Ok(())
}

pub fn bulk_remove_items_from_shelf(
    tx: &Transaction<'_>,
    item_ids: Vec<String>,
    shelf_id: &str,
) -> Result<(), AppError> {
    let unique = dedup_bulk_ids(item_ids)?;
    if unique.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|_| AppError::internal("Error serializando IDs en lote."))?;
    tx.prepare_cached(
        "DELETE FROM item_shelves
         WHERE shelf_id = ?1
           AND item_id IN (SELECT value FROM json_each(?2))",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando desasignación en lote", err))?
    .execute(params![shelf_id, ids_json])
    .map_err(|err| AppError::from_sqlite("Error quitando elementos en lote", err))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shelf_tree_u32_aggregation_counts_distinct_descendant_items() {
        let mk_shelf = |id: &str, parent_id: Option<&str>| Shelf {
            id: id.to_string(),
            name: id.to_string(),
            parent_id: parent_id.map(str::to_string),
            category: "custom".to_string(),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let shelves = vec![
            mk_shelf("root", None),
            mk_shelf("child_a", Some("root")),
            mk_shelf("child_b", Some("root")),
        ];
        let links = vec![
            ("item_1".to_string(), "child_a".to_string()),
            ("item_1".to_string(), "child_b".to_string()),
            ("item_2".to_string(), "child_b".to_string()),
            ("item_3".to_string(), "root".to_string()),
        ];

        let res = aggregate_shelf_counts(shelves, links);
        assert_eq!(res[0].direct_item_count, 1);
        assert_eq!(res[0].item_count, 3);
        assert_eq!(res[1].direct_item_count, 1);
        assert_eq!(res[1].item_count, 1);
        assert_eq!(res[2].direct_item_count, 2);
        assert_eq!(res[2].item_count, 2);
    }
}
