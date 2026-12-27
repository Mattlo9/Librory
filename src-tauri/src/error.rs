use rusqlite::ErrorCode;
use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_ERROR", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("NOT_FOUND", message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("CONFLICT", message)
    }

    pub fn database(message: impl Into<String>) -> Self {
        Self::new("DATABASE_ERROR", message)
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new("IO_ERROR", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("INTERNAL_ERROR", message)
    }

    /// Maps `rusqlite::Error` into a sanitized user-facing Spanish message without
    /// leaking internal SQLite table, column, trigger, or constraint identifiers.
    pub fn from_sqlite(context: &str, err: rusqlite::Error) -> Self {
        match err {
            rusqlite::Error::QueryReturnedNoRows => {
                Self::not_found(format!("{context}: registro no encontrado."))
            }
            rusqlite::Error::SqliteFailure(sqlite_err, _) => match sqlite_err.code {
                ErrorCode::ConstraintViolation => Self::conflict(format!(
                    "{context}: los datos incumplen una restricción de integridad."
                )),
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => Self::database(format!(
                    "{context}: la base de datos está ocupada temporalmente."
                )),
                ErrorCode::AuthorizationForStatementDenied => Self::validation(format!(
                    "{context}: operación denegada por políticas de seguridad."
                )),
                ErrorCode::DiskFull => {
                    Self::io(format!("{context}: no hay espacio suficiente en disco."))
                }
                ErrorCode::ReadOnly => {
                    Self::database(format!("{context}: la conexión es de solo lectura."))
                }
                _ => Self::database(format!("{context}: error de base de datos.")),
            },
            rusqlite::Error::InvalidColumnType(_, _, _)
            | rusqlite::Error::InvalidColumnIndex(_)
            | rusqlite::Error::InvalidColumnName(_) => {
                Self::internal(format!("{context}: formato de columna inesperado."))
            }
            _ => Self::database(format!("{context}: error de base de datos.")),
        }
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for AppError {}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.message)
    }
}

impl From<String> for AppError {
    fn from(message: String) -> Self {
        Self::validation(message)
    }
}

impl From<&str> for AppError {
    fn from(message: &str) -> Self {
        Self::validation(message)
    }
}

impl From<AppError> for String {
    fn from(err: AppError) -> Self {
        err.message
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_errors_do_not_leak_internal_schema_details() {
        let err = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error {
                code: ErrorCode::ConstraintViolation,
                extended_code: std::num::NonZeroI32::new(787).unwrap(),
            },
            Some("FOREIGN KEY constraint failed on flashcards.item_id".to_string()),
        );
        let mapped = AppError::from_sqlite("Error guardando flashcard", err);
        assert_eq!(mapped.code, "CONFLICT");
        assert!(!mapped.message.contains("flashcards"));
        assert!(!mapped.message.contains("FOREIGN KEY"));
        assert!(mapped.message.starts_with("Error guardando flashcard:"));
    }

    #[test]
    fn serializes_as_plain_string_for_ipc_compatibility() {
        let err = AppError::validation("Dato inválido.");
        let json = serde_json::to_string(&err).unwrap();
        assert_eq!(json, "\"Dato inválido.\"");
    }
}
