//! Fast-path verifier for the session SQLite storage preparation step.
//!
//! The TypeScript `--prepare-storage` worker boots the full agent bundle
//! (~16 MB) just to open the session database and find that every migration is
//! already applied. This library reproduces that decision for the common
//! already-migrated case and reports `fallback` for every situation the full
//! TypeScript worker must handle (missing database, pending migrations,
//! checksum mismatch, non-WAL journal mode, config overrides, ...).
//!
//! It never writes to the database: the connection is opened `query_only`.

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use std::path::{Path, PathBuf};

const MANIFEST_JSON: &str = include_str!("migrations_manifest.json");

#[derive(Debug, Deserialize)]
struct Manifest {
    version: u32,
    #[serde(rename = "defaultDbRelativePath")]
    default_db_relative_path: String,
    migrations: Vec<MigrationEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MigrationEntry {
    id: String,
    #[serde(default)]
    previous_ids: Vec<String>,
    checksum: String,
}

/// Result of a successful fast-path verification.
pub struct Ready {
    pub path: PathBuf,
}

fn manifest() -> Result<Manifest, String> {
    let manifest: Manifest = serde_json::from_str(MANIFEST_JSON).map_err(|_| "manifest_invalid".to_string())?;
    if manifest.version != 1 {
        return Err("manifest_version".to_string());
    }
    Ok(manifest)
}

fn home_dir(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    for key in ["USERPROFILE", "HOME"] {
        if let Some(value) = env(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
    }
    match (env("HOMEDRIVE"), env("HOMEPATH")) {
        (Some(drive), Some(path)) if !drive.trim().is_empty() && !path.trim().is_empty() => {
            Some(PathBuf::from(format!("{}{}", drive.trim(), path.trim())))
        }
        _ => None,
    }
}

/// Resolve the default session database path the same way the agent CLI does.
///
/// Any configuration source that could change `storage.sessionDbPath` makes the
/// fast path bail out so the TypeScript worker keeps owning those cases:
/// - `ZCODE_SESSION_DB_PATH` / `ZCODE_SESSION_DB` environment overrides
/// - the user config file (`~/.zcode/cli/config.json`) setting `storage.sessionDbPath`
///
/// Project config files are not loaded by the `--prepare-storage` entrypoint
/// (`createConfig({ env })` is called without a working directory).
fn resolve_session_db_path(env: &dyn Fn(&str) -> Option<String>, manifest: &Manifest) -> Result<PathBuf, String> {
    for key in ["ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB"] {
        if env(key).map(|value| !value.trim().is_empty()).unwrap_or(false) {
            return Err("env_override".to_string());
        }
    }
    let home = home_dir(env).ok_or_else(|| "no_home".to_string())?;
    // 与 Host/CLI 的 resolveZCodeDataBaseDir 一致：ZCODE_DATA_BASE_DIR 优先，空值回退 homedir。
    let data_base_dir = env("ZCODE_DATA_BASE_DIR")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.clone());
    // 兼容旧 .zcode/cli 与当前 .reactor/cli 两处用户配置：任一设置了 storage.sessionDbPath 都回退 Worker。
    for user_config in [
        home.join(".reactor").join("cli").join("config.json"),
        home.join(".zcode").join("cli").join("config.json"),
    ] {
        if !user_config.exists() {
            continue;
        }
        let text = std::fs::read_to_string(&user_config).map_err(|_| "config_unreadable".to_string())?;
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|_| "config_unparsable".to_string())?;
        let configured = value.get("storage").and_then(|storage| storage.get("sessionDbPath")).and_then(|v| v.as_str());
        if configured.map(|path| !path.trim().is_empty()).unwrap_or(false) {
            return Err("config_override".to_string());
        }
    }
    let mut path = data_base_dir;
    for part in manifest.default_db_relative_path.split('/') {
        if !part.is_empty() {
            path.push(part);
        }
    }
    Ok(path)
}

fn verify_ready(db_path: &Path, manifest: &Manifest) -> Result<Ready, String> {
    match std::fs::metadata(db_path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err("db_not_file".to_string()),
        Err(_) => return Err("db_missing".to_string()),
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| "open_failed".to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(2_000))
        .map_err(|_| "busy_timeout".to_string())?;
    conn.pragma_update(None, "query_only", "ON")
        .map_err(|_| "query_only".to_string())?;

    let journal: String = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .map_err(|_| "journal_read".to_string())?;
    if !journal.eq_ignore_ascii_case("wal") {
        return Err("journal_mode".to_string());
    }

    let has_journal_table: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "schema_read".to_string())?;
    if has_journal_table == 0 {
        return Err("missing_journal".to_string());
    }

    let mut statement = conn
        .prepare("SELECT checksum FROM schema_migration WHERE id = ?1")
        .map_err(|_| "prepare_failed".to_string())?;
    for migration in &manifest.migrations {
        let canonical: Option<String> = statement
            .query_row([&migration.id], |row| row.get(0))
            .optional()
            .map_err(|_| "query_failed".to_string())?;
        match canonical {
            Some(checksum) if checksum == migration.checksum => {}
            Some(_) => return Err(format!("checksum_mismatch:{}", migration.id)),
            None => return Err(format!("pending_migration:{}", migration.id)),
        }
        for previous in &migration.previous_ids {
            let alias: Option<String> = statement
                .query_row([previous], |row| row.get(0))
                .optional()
                .map_err(|_| "query_failed".to_string())?;
            if let Some(checksum) = alias {
                if checksum != migration.checksum {
                    return Err(format!("checksum_mismatch:{previous}"));
                }
            }
        }
    }
    drop(statement);
    drop(conn);
    Ok(Ready { path: db_path.to_path_buf() })
}

/// Entry point used by `main.rs` and tests. `env` abstracts process environment
/// lookup so tests do not need to mutate the real process environment.
pub fn run(env: &dyn Fn(&str) -> Option<String>) -> (bool, Option<PathBuf>, Option<String>) {
    let manifest = match manifest() {
        Ok(manifest) => manifest,
        Err(reason) => return (false, None, Some(reason)),
    };
    let db_path = match resolve_session_db_path(env, &manifest) {
        Ok(path) => path,
        Err(reason) => return (false, None, Some(reason)),
    };
    match verify_ready(&db_path, &manifest) {
        Ok(ready) => (true, Some(ready.path), None),
        Err(reason) => (false, Some(db_path), Some(reason)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_home(tag: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "reactor-storage-prep-test-{}-{}-{}",
            std::process::id(),
            tag,
            n
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn env_with_home(home: &Path) -> impl Fn(&str) -> Option<String> {
        let value = home.to_string_lossy().to_string();
        move |key: &str| match key {
            "USERPROFILE" => Some(value.clone()),
            _ => None,
        }
    }

    fn db_path_for(home: &Path) -> PathBuf {
        home.join(".reactor").join("cli").join("db").join("db.sqlite")
    }

    fn create_migrated_db(home: &Path, manifest: &Manifest) {
        let path = db_path_for(home);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, app_version TEXT, time_applied INTEGER NOT NULL)",
        )
        .unwrap();
        for migration in &manifest.migrations {
            conn.execute(
                "INSERT INTO schema_migration (id, checksum, app_version, time_applied) VALUES (?1, ?2, 'test', 0)",
                rusqlite::params![migration.id, migration.checksum],
            )
            .unwrap();
        }
        drop(conn);
    }

    #[test]
    fn ready_when_all_migrations_applied() {
        let manifest = manifest().unwrap();
        let home = temp_home("ready");
        create_migrated_db(&home, &manifest);
        let env = env_with_home(&home);
        let (ready, path, reason) = run(&env);
        assert!(ready, "expected ready, got reason {reason:?}");
        assert_eq!(path.unwrap(), db_path_for(&home));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_when_database_missing() {
        let home = temp_home("missing");
        let env = env_with_home(&home);
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason.as_deref(), Some("db_missing"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_when_migration_pending() {
        let manifest = manifest().unwrap();
        let home = temp_home("pending");
        create_migrated_db(&home, &manifest);
        let conn = Connection::open(db_path_for(&home)).unwrap();
        let last = manifest.migrations.last().unwrap().id.clone();
        conn.execute("DELETE FROM schema_migration WHERE id = ?1", [&last]).unwrap();
        drop(conn);
        let env = env_with_home(&home);
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason, Some(format!("pending_migration:{last}")));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_when_checksum_mismatch() {
        let manifest = manifest().unwrap();
        let home = temp_home("checksum");
        create_migrated_db(&home, &manifest);
        let conn = Connection::open(db_path_for(&home)).unwrap();
        let first = manifest.migrations[0].id.clone();
        conn.execute("UPDATE schema_migration SET checksum = 'bad' WHERE id = ?1", [&first]).unwrap();
        drop(conn);
        let env = env_with_home(&home);
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason, Some(format!("checksum_mismatch:{first}")));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_when_journal_mode_is_not_wal() {
        let manifest = manifest().unwrap();
        let home = temp_home("rollback");
        let path = db_path_for(&home);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "journal_mode", "DELETE").unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, app_version TEXT, time_applied INTEGER NOT NULL)",
        )
        .unwrap();
        for migration in &manifest.migrations {
            conn.execute(
                "INSERT INTO schema_migration (id, checksum, app_version, time_applied) VALUES (?1, ?2, 'test', 0)",
                rusqlite::params![migration.id, migration.checksum],
            )
            .unwrap();
        }
        drop(conn);
        let env = env_with_home(&home);
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason.as_deref(), Some("journal_mode"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_on_env_override() {
        let home = temp_home("env");
        let value = home.to_string_lossy().to_string();
        let env = move |key: &str| match key {
            "USERPROFILE" => Some(value.clone()),
            "ZCODE_SESSION_DB_PATH" => Some("custom.sqlite".to_string()),
            _ => None,
        };
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason.as_deref(), Some("env_override"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fallback_on_user_config_override() {
        let manifest = manifest().unwrap();
        let home = temp_home("config");
        create_migrated_db(&home, &manifest);
        let config_dir = home.join(".zcode").join("cli");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(config_dir.join("config.json"), r#"{"storage":{"sessionDbPath":"D:/custom/db.sqlite"}}"#).unwrap();
        let env = env_with_home(&home);
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason.as_deref(), Some("config_override"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn ready_uses_zcode_data_base_dir_and_reactor_config() {
        let manifest = manifest().unwrap();
        let home = temp_home("datadir-home");
        let data_base = temp_home("datadir-base");
        let db_path = data_base.join(".reactor").join("cli").join("db").join("db.sqlite");
        std::fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, app_version TEXT, time_applied INTEGER NOT NULL)",
        )
        .unwrap();
        for migration in &manifest.migrations {
            conn.execute(
                "INSERT INTO schema_migration (id, checksum, app_version, time_applied) VALUES (?1, ?2, 'test', 0)",
                rusqlite::params![migration.id, migration.checksum],
            )
            .unwrap();
        }
        drop(conn);
        let home_value = home.to_string_lossy().to_string();
        let base_value = data_base.to_string_lossy().to_string();
        let env = move |key: &str| match key {
            "USERPROFILE" => Some(home_value.clone()),
            "ZCODE_DATA_BASE_DIR" => Some(base_value.clone()),
            _ => None,
        };
        let (ready, path, reason) = run(&env);
        assert!(ready, "expected ready via ZCODE_DATA_BASE_DIR, got {reason:?}");
        assert_eq!(path.unwrap(), db_path);
        // 当前 .reactor/cli/config.json 的 sessionDbPath 覆盖也必须回退 Worker。
        let config_dir = home.join(".reactor").join("cli");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(config_dir.join("config.json"), r#"{"storage":{"sessionDbPath":"D:/custom/db.sqlite"}}"#).unwrap();
        let (ready, _, reason) = run(&env);
        assert!(!ready);
        assert_eq!(reason.as_deref(), Some("config_override"));
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&data_base);
    }
}
