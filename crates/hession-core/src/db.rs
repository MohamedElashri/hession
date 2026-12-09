//! Local-first SQLite storage: core session tables plus the analytics and
//! pricing schemas.
//!
//! WAL readers use independent snapshots; short writes share a priority gate.
//! Permission hardening: data dir `0700`, db file `0600` (unix, best-effort).
//!
//! `init_schema` creates missing tables and indexes without clearing saved data.
//! Bundled SQLite provides FTS5 with the `unicode61 remove_diacritics` tokenizer.

use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

// Errors

/// All database errors flow through this type (`thiserror`, as required).
#[derive(Debug, thiserror::Error)]
pub enum DbError {
    /// Wrapped rusqlite failure with the operation that caused it.
    #[error("sqlite error ({context}): {source}")]
    Sqlite {
        context: String,
        #[source]
        source: rusqlite::Error,
    },
    /// Filesystem failure (mkdir/chmod).
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    /// Plain message error (validation / unexpected state).
    #[error("{0}")]
    Message(String),
}

/// Crate-local `Result` so signatures read `-> Result<T>`.
pub type Result<T> = std::result::Result<T, DbError>;

fn sqlite_err(context: impl Into<String>, source: rusqlite::Error) -> DbError {
    DbError::Sqlite {
        context: context.into(),
        source,
    }
}

// Paths & permissions

/// Milliseconds for `busy_timeout`.
pub const BUSY_TIMEOUT_MS: u64 = 5000;

#[derive(Default)]
struct Writers {
    active: bool,
    users_waiting: usize,
}

fn writers() -> &'static (Mutex<Writers>, Condvar) {
    static WRITERS: OnceLock<(Mutex<Writers>, Condvar)> = OnceLock::new();
    WRITERS.get_or_init(|| (Mutex::new(Writers::default()), Condvar::new()))
}

/// Serialize writes without holding a database read snapshot while waiting.
/// Interactive actions take the next slot ahead of import/analytics batches.
#[derive(Debug)]
pub struct WriteGuard {
    _process: Option<crate::locking::LibraryLock>,
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        let (state, ready) = writers();
        state.lock().unwrap_or_else(|e| e.into_inner()).active = false;
        ready.notify_all();
    }
}

struct WaitingUser(bool);

impl WaitingUser {
    fn new(interactive: bool) -> Self {
        if interactive {
            let (state, ready) = writers();
            state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .users_waiting += 1;
            ready.notify_all();
        }
        Self(interactive)
    }

    fn acquired(&mut self, state: &mut Writers) {
        if self.0 {
            state.users_waiting -= 1;
            self.0 = false;
        }
    }
}

impl Drop for WaitingUser {
    fn drop(&mut self) {
        if self.0 {
            let (state, ready) = writers();
            state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .users_waiting -= 1;
            ready.notify_all();
        }
    }
}

fn acquire_write(conn: &Connection, interactive: bool) -> Result<WriteGuard> {
    if !conn.is_autocommit() {
        return Err(DbError::Message(
            "Acquire the library write guard before starting a database transaction".into(),
        ));
    }
    // Register intent without holding a mutex during OS lock acquisition.
    let mut waiting = WaitingUser::new(interactive);
    let deadline = Instant::now() + Duration::from_millis(BUSY_TIMEOUT_MS);
    loop {
        let process =
            process_write_lock_for(conn, deadline.saturating_duration_since(Instant::now()))?;
        let version = schema_version(conn)?;
        if version != SCHEMA_VERSION {
            return Err(DbError::Message(format!("Library schema changed to {version}; reopen the current Hession version before writing")));
        }
        let (state, ready) = writers();
        let mut active = state.lock().unwrap_or_else(|e| e.into_inner());
        if !active.active && (interactive || active.users_waiting == 0) {
            waiting.acquired(&mut active);
            active.active = true;
            return Ok(WriteGuard { _process: process });
        }
        // Never wait for an interactive writer while holding the file lock it
        // needs. Release both gates before waiting, then recheck on acquisition.
        drop(active);
        drop(process);
        let mut active = state.lock().unwrap_or_else(|e| e.into_inner());
        while active.active || (!interactive && active.users_waiting > 0) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(DbError::Io(std::io::Error::new(
                    std::io::ErrorKind::WouldBlock,
                    "Library write queue is busy; finish the other operation and retry",
                )));
            }
            active = ready
                .wait_timeout(active, remaining)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
    }
}

pub fn user_write(conn: &Connection) -> Result<WriteGuard> {
    acquire_write(conn, true)
}

pub fn background_write(conn: &Connection) -> Result<WriteGuard> {
    acquire_write(conn, false)
}

pub fn user_write_pending() -> bool {
    writers()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .users_waiting
        > 0
}

/// Imported/derived data can be rebuilt. NORMAL avoids an fsync per source;
/// interactive annotations keep FULL durability on their own connections.
pub fn configure_bulk_writer(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA cache_size=-32768;")
        .map_err(|e| sqlite_err("configure bulk writer", e))
}

/// Data directory: `$<PREFIX>_DATA_DIR` or `~/.<slug>` (see `crate::brand`).
pub fn data_dir() -> PathBuf {
    let leaf = format!(".{}", crate::brand::SLUG);
    if let Some(dir) = std::env::var_os(crate::brand::env_var("DATA_DIR")) {
        // Preserve an explicit non-UTF8 override so opening fails clearly instead
        // of silently selecting the user's default library.
        match dir.to_str() {
            Some(value) if !value.trim().is_empty() => return PathBuf::from(value.trim()),
            None => return PathBuf::from(dir),
            _ => (),
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(&leaf);
        }
    }
    PathBuf::from(leaf)
}

/// Full database path: `<data_dir>/sessions.sqlite`.
pub fn db_path() -> PathBuf {
    data_dir().join("sessions.sqlite")
}

#[cfg(unix)]
fn chmod_path(path: &Path, mode: u32) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    Ok(())
}

fn ensure_dir_permissions(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    chmod_path(dir, 0o700)?;
    Ok(())
}

fn ensure_file_permissions(file: &Path) -> Result<()> {
    #[cfg(unix)]
    chmod_path(file, 0o600)?;
    Ok(())
}

// Open

#[derive(PartialEq, Eq)]
struct DatabaseIdentity {
    device: u64,
    inode: u64,
}

fn database_identity(path: &Path) -> Result<DatabaseIdentity> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::metadata(path)?;
    Ok(DatabaseIdentity {
        device: metadata.dev(),
        inode: metadata.ino(),
    })
}

/// A guard must be acquired before any transaction/read snapshot. In-memory
/// fixture libraries need only the in-process gate.
fn process_write_lock(conn: &Connection) -> Result<Option<crate::locking::LibraryLock>> {
    process_write_lock_for(conn, Duration::from_millis(BUSY_TIMEOUT_MS))
}

fn process_write_lock_for(
    conn: &Connection,
    timeout: Duration,
) -> Result<Option<crate::locking::LibraryLock>> {
    let path = conn.path().ok_or_else(|| DbError::Message(
        "Cannot resolve the library filename as UTF-8; reopen it through a UTF-8 path before writing".into(),
    ))?;
    if path.is_empty() {
        return Ok(None);
    }
    crate::locking::LibraryLock::acquire(Path::new(path), crate::locking::LockKind::Write, timeout)
        .map(Some)
        .map_err(DbError::Io)
}

fn configured_connection(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path).map_err(|e| sqlite_err("open database", e))?;
    ensure_file_permissions(path)?;
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|e| sqlite_err("set busy_timeout", e))?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|e| sqlite_err("set foreign_keys", e))?;
    conn.set_prepared_statement_cache_capacity(128);
    conn.pragma_update(None, "wal_autocheckpoint", 4096)
        .map_err(|e| sqlite_err("configure WAL checkpoint interval", e))?;
    Ok(conn)
}

/// Open and explicitly migrate an application library. Established WAL readers
/// do not acquire the process write lock; initialization takes it before the
/// process-local cache mutex so independent writers cannot race migrations.
pub fn open_db(path: &Path) -> Result<Connection> {
    if path.to_str().is_none() {
        return Err(DbError::Message("Library paths must be valid UTF-8".into()));
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        ensure_dir_permissions(parent)?;
    }
    type Initialized = HashMap<PathBuf, (DatabaseIdentity, Connection)>;
    static INITIALIZED: OnceLock<Mutex<Initialized>> = OnceLock::new();
    let cache = INITIALIZED.get_or_init(|| Mutex::new(HashMap::new()));
    let key = if path.exists() {
        fs::canonicalize(path)?
    } else {
        fs::canonicalize(
            path.parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new(".")),
        )?
        .join(
            path.file_name()
                .ok_or_else(|| DbError::Message("Invalid database path".into()))?,
        )
    };
    let validate = |initialized: &Initialized| -> Result<bool> {
        if let Some((identity, _)) = initialized.get(&key) {
            if !path.exists() || *identity != database_identity(path)? {
                return Err(DbError::Message(format!("The database file was replaced while {} was running. Close the app and restore the database with its matching journal files before reopening.", crate::brand::NAME)));
            }
            return Ok(true);
        }
        Ok(false)
    };
    let ready = {
        let initialized = cache.lock().map_err(|_| {
            DbError::Message("Could not access database initialization state".into())
        })?;
        validate(&initialized)?
    };
    if ready {
        let conn = configured_connection(path)?;
        let version = schema_version(&conn)?;
        if version != SCHEMA_VERSION {
            return Err(DbError::Message(format!(
                "Library schema changed to {version}; close and reopen the current Hession version"
            )));
        }
        return Ok(conn);
    }
    // A second desktop process may be starting while a CLI writer is active.
    // A current WAL library needs no migration or journal-mode write: attach
    // independent readers without waiting for the process write gate.
    if path.is_file() {
        let conn = configured_connection(path)?;
        let version = schema_version(&conn)?;
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .map_err(|e| sqlite_err("inspect journal mode", e))?;
        if version == SCHEMA_VERSION && mode == "wal" {
            let mut initialized = cache.lock().map_err(|_| {
                DbError::Message("Could not access database initialization state".into())
            })?;
            if !validate(&initialized)? {
                let keepalive =
                    Connection::open(path).map_err(|e| sqlite_err("keep WAL open", e))?;
                keepalive
                    .query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
                    .map_err(|e| sqlite_err("attach idle WAL connection", e))?;
                initialized.insert(key, (database_identity(path)?, keepalive));
            }
            return Ok(conn);
        }
    }
    let _process = crate::locking::LibraryLock::acquire(
        &key,
        crate::locking::LockKind::Write,
        Duration::from_millis(BUSY_TIMEOUT_MS),
    )?;
    let mut initialized = cache
        .lock()
        .map_err(|_| DbError::Message("Could not access database initialization state".into()))?;
    let ready = validate(&initialized)?;
    let conn = configured_connection(path)?;
    if !ready {
        let mode: String = conn
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
            .map_err(|e| sqlite_err("enable WAL", e))?;
        if mode != "wal" {
            return Err(DbError::Message(
                "The database must be on a local filesystem that supports SQLite WAL.".into(),
            ));
        }
        init_schema_unlocked(&conn)?;
        let keepalive = Connection::open(path).map_err(|e| sqlite_err("keep WAL open", e))?;
        keepalive
            .query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
            .map_err(|e| sqlite_err("attach idle WAL connection", e))?;
        initialized.insert(key, (database_identity(path)?, keepalive));
    }
    Ok(conn)
}

// Schema

/// Core tables + indexes + FTS + triggers.
const BASE_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS agent (
  id INTEGER PRIMARY KEY,
  family TEXT NOT NULL,
  product TEXT NOT NULL,
  install_root TEXT,
  UNIQUE(family, install_root)
);
CREATE TABLE IF NOT EXISTS workspace (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  display_name TEXT
);
CREATE TABLE IF NOT EXISTS repository (
  id INTEGER PRIMARY KEY,
  common_dir TEXT,
  remote_url TEXT
);
CREATE TABLE IF NOT EXISTS model (
  id INTEGER PRIMARY KEY,
  provider TEXT,
  model_key TEXT NOT NULL,
  display_name TEXT,
  UNIQUE(provider, model_key)
);
CREATE TABLE IF NOT EXISTS session (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agent(id),
  workspace_id INTEGER REFERENCES workspace(id),
  external_id TEXT,
  source_uri TEXT NOT NULL UNIQUE,
  source_format TEXT,
  source_version TEXT,
  agent_version TEXT,
  cwd TEXT,
  title TEXT,
  started_at TEXT,
  last_event_at TEXT,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source_size INTEGER,
  source_mtime REAL,
  raw_metadata_json TEXT,
  token_usage_json TEXT,
  metrics_json TEXT
);
CREATE INDEX IF NOT EXISTS session_started_idx ON session(started_at DESC);
CREATE INDEX IF NOT EXISTS session_workspace_idx ON session(workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS session_agent_idx ON session(agent_id, started_at DESC);
CREATE TABLE IF NOT EXISTS session_annotation (
  session_id INTEGER PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1))
);
CREATE TABLE IF NOT EXISTS session_tag (
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  label TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (session_id, label)
);
CREATE INDEX IF NOT EXISTS session_tag_label_idx ON session_tag(label);
CREATE TABLE IF NOT EXISTS sync_checkpoint (
  family TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  source_cutoff TEXT
);
-- `source_cutoff` records when the successful run started.
CREATE TABLE IF NOT EXISTS session_context (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  entry_id INTEGER REFERENCES entry(id) ON DELETE CASCADE,
  observed_at TEXT,
  cwd TEXT,
  repository_id INTEGER REFERENCES repository(id),
  branch TEXT,
  commit_sha TEXT,
  model_id INTEGER REFERENCES model(id),
  agent_role TEXT,
  permission_mode TEXT,
  raw_json TEXT
);
CREATE INDEX IF NOT EXISTS context_session_time_idx ON session_context(session_id, observed_at);
CREATE INDEX IF NOT EXISTS context_session_latest_idx ON session_context(session_id, id DESC);
CREATE INDEX IF NOT EXISTS context_entry_idx ON session_context(entry_id);
CREATE TABLE IF NOT EXISTS entry (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  external_entry_id TEXT,
  parent_entry_id TEXT,
  turn_id TEXT,
  occurred_at TEXT,
  kind TEXT NOT NULL,
  role TEXT,
  search_text TEXT NOT NULL DEFAULT '',
  payload_json TEXT,
  UNIQUE(session_id, ordinal)
);
CREATE INDEX IF NOT EXISTS entry_session_order_idx ON entry(session_id, ordinal);
CREATE INDEX IF NOT EXISTS entry_time_idx ON entry(occurred_at);
CREATE TABLE IF NOT EXISTS content_part (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT,
  data_json TEXT,
  UNIQUE(entry_id, ordinal)
);
CREATE TABLE IF NOT EXISTS tool_invocation (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  entry_id INTEGER REFERENCES entry(id) ON DELETE SET NULL,
  call_id TEXT,
  tool_name TEXT NOT NULL,
  command_text TEXT,
  arguments_json TEXT,
  result_text TEXT,
  status TEXT,
  exit_code INTEGER,
  started_at TEXT,
  ended_at TEXT,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS tool_name_idx ON tool_invocation(tool_name);
CREATE INDEX IF NOT EXISTS tool_session_idx ON tool_invocation(session_id);
CREATE INDEX IF NOT EXISTS tool_entry_idx ON tool_invocation(entry_id);
CREATE INDEX IF NOT EXISTS tool_call_idx ON tool_invocation(session_id,call_id);
CREATE TABLE IF NOT EXISTS file_activity (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  tool_invocation_id INTEGER REFERENCES tool_invocation(id) ON DELETE SET NULL,
  entry_id INTEGER REFERENCES entry(id) ON DELETE SET NULL,
  path TEXT NOT NULL,
  repository_path TEXT,
  action TEXT,
  evidence TEXT,
  confidence TEXT
);
CREATE INDEX IF NOT EXISTS file_path_idx ON file_activity(path);
CREATE INDEX IF NOT EXISTS file_session_idx ON file_activity(session_id);
CREATE INDEX IF NOT EXISTS file_entry_idx ON file_activity(entry_id);
CREATE INDEX IF NOT EXISTS file_tool_idx ON file_activity(tool_invocation_id);
CREATE INDEX IF NOT EXISTS session_activity_idx ON session(COALESCE(last_event_at,started_at) DESC,id DESC);
DROP TABLE IF EXISTS embedding;
-- Incremental sync state: a source is skipped when its current size and
-- modification time (milliseconds) still match the last successful import.
CREATE TABLE IF NOT EXISTS sync_state (
  source_uri TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE VIRTUAL TABLE IF NOT EXISTS entry_fts USING fts5(
  search_text, content='entry', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE IF NOT EXISTS entry_fts_vocab USING fts5vocab(entry_fts, 'row');
CREATE TRIGGER IF NOT EXISTS entry_ai AFTER INSERT ON entry BEGIN
  INSERT INTO entry_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS entry_ad AFTER DELETE ON entry BEGIN
  INSERT INTO entry_fts(entry_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;
CREATE TRIGGER IF NOT EXISTS entry_au AFTER UPDATE OF search_text ON entry BEGIN
  INSERT INTO entry_fts(entry_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  INSERT INTO entry_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;
"#;

/// Analytics schema.
const ANALYTICS_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS session_analytics (
  session_id INTEGER PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  agent_id INTEGER NOT NULL REFERENCES agent(id),
  workspace_id INTEGER REFERENCES workspace(id),
  started_at TEXT,
  last_event_at TEXT,
  duration_seconds REAL DEFAULT 0,
  model_name TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost REAL NOT NULL DEFAULT 0,
  user_turns INTEGER NOT NULL DEFAULT 0,
  assistant_turns INTEGER NOT NULL DEFAULT 0,
  total_turns INTEGER NOT NULL DEFAULT 0,
  tool_count INTEGER NOT NULL DEFAULT 0,
  tool_error_count INTEGER NOT NULL DEFAULT 0,
  calculated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS analytics_refresh_queue (
  session_id INTEGER PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS sa_time_idx ON session_analytics(started_at DESC);
CREATE INDEX IF NOT EXISTS sa_agent_idx ON session_analytics(agent_id, started_at DESC);
CREATE INDEX IF NOT EXISTS sa_ws_idx ON session_analytics(workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS sa_model_idx ON session_analytics(model_name);
CREATE INDEX IF NOT EXISTS tool_duration_idx ON tool_invocation(duration_ms DESC);
CREATE INDEX IF NOT EXISTS tool_status_idx ON tool_invocation(status);
CREATE INDEX IF NOT EXISTS tool_metrics_name_idx ON tool_invocation(tool_name,session_id,status,exit_code,duration_ms);
CREATE INDEX IF NOT EXISTS tool_metrics_status_idx ON tool_invocation(status,session_id);
CREATE INDEX IF NOT EXISTS tool_failures_idx ON tool_invocation(session_id,tool_name,exit_code,started_at)
  WHERE status='error' OR (exit_code IS NOT NULL AND exit_code!=0);
"#;

/// Pricing schema. (`source_url` default is `PRICING_SOURCE_URL`.)
const PRICING_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS model_pricing_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload_json TEXT NOT NULL,
  model_count INTEGER NOT NULL DEFAULT 0,
  source_url TEXT NOT NULL DEFAULT 'https://models.dev/api.json',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS model_price_overrides (
  provider TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL,
  display_name TEXT,
  in_per_1m REAL NOT NULL,
  out_per_1m REAL NOT NULL,
  cache_per_1m REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (provider, model_id)
);
"#;

/// Reimporting a session upserts its `session` row, so cached analytics for
/// that session must go away until they are recalculated.
const ANALYTICS_INVALIDATE: &str = r#"
CREATE TRIGGER IF NOT EXISTS session_analytics_invalidate AFTER UPDATE ON session BEGIN
  DELETE FROM session_analytics WHERE session_id = new.id;
END;
"#;

/// Create every table/index/trigger.
///
/// Safe to call on every boot (all DDL uses `IF NOT EXISTS`; columns are only
/// ever added). No destructive replacement of saved data is performed here.
pub fn init_schema(conn: &Connection) -> Result<()> {
    let _process = process_write_lock(conn)?;
    init_schema_unlocked(conn)
}

fn init_schema_unlocked(conn: &Connection) -> Result<()> {
    // user_version belongs to the portable-backup format, not app migrations.
    // Keep schema metadata separate so v0.4 backups remain compatible.
    conn.execute_batch("SAVEPOINT migrate_application_schema")
        .map_err(|e| sqlite_err("begin schema migration", e))?;
    let result = (|| {
        let version = schema_version(conn)?;
        if version > SCHEMA_VERSION {
            return Err(DbError::Message(format!(
                "Library schema {version} is newer than supported schema {SCHEMA_VERSION}. Upgrade Hession before opening it."
            )));
        }
        if version == 0 {
            conn.execute_batch(BASE_SCHEMA)
                .map_err(|e| sqlite_err("init base schema", e))?;
            conn.execute_batch(ANALYTICS_SCHEMA)
                .map_err(|e| sqlite_err("init analytics schema", e))?;
            conn.execute_batch(PRICING_SCHEMA)
                .map_err(|e| sqlite_err("init pricing schema", e))?;
            conn.execute_batch(ANALYTICS_INVALIDATE)
                .map_err(|e| sqlite_err("init analytics invalidate trigger", e))?;
            add_session_host(conn)?;
            crate::library_revision::install(conn)
                .map_err(|e| sqlite_err("track library revisions", e))?;
            conn.execute_batch(
                "CREATE TABLE application_schema (
                id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL CHECK(version>0)
            ); INSERT INTO application_schema VALUES(1,1);",
            )
            .map_err(|e| sqlite_err("record application schema", e))?;
        }
        if version < 2 {
            crate::indexing::migrate(conn).map_err(|e| sqlite_err("migrate indexing state", e))?;
            conn.execute("UPDATE application_schema SET version=2 WHERE id=1", [])
                .map_err(|e| sqlite_err("record indexing schema", e))?;
        }
        if version < 3 {
            crate::indexing::migrate_full_sources(conn)
                .map_err(|e| sqlite_err("migrate full-source state", e))?;
            conn.execute("UPDATE application_schema SET version=3 WHERE id=1", [])
                .map_err(|e| sqlite_err("record full-source schema", e))?;
        }
        if version < 4 {
            crate::session_kind::migrate(conn)
                .map_err(|e| sqlite_err("classify background sessions", e))?;
            conn.execute("UPDATE application_schema SET version=4 WHERE id=1", [])
                .map_err(|e| sqlite_err("record session classification schema", e))?;
        }
        if version < 5 {
            crate::session_kind::migrate_indexes(conn)
                .map_err(|e| sqlite_err("index session browsing and facets", e))?;
            conn.execute("UPDATE application_schema SET version=5 WHERE id=1", [])
                .map_err(|e| sqlite_err("record catalog index schema", e))?;
        }
        if version < 6 {
            crate::session_changes::migrate(conn)
                .map_err(|e| sqlite_err("track session read revisions", e))?;
            conn.execute("UPDATE application_schema SET version=6 WHERE id=1", [])
                .map_err(|e| sqlite_err("record read revision schema", e))?;
        }
        if version < 7 {
            crate::session_review::migrate(conn)
                .map_err(|e| sqlite_err("add local session review data", e))?;
            crate::library_revision::install(conn)
                .map_err(|e| sqlite_err("track session review revisions", e))?;
            conn.execute("UPDATE application_schema SET version=7 WHERE id=1", [])
                .map_err(|e| sqlite_err("record session review schema", e))?;
        }
        if version < 8 {
            crate::message_bookmarks::migrate(conn)
                .map_err(|e| sqlite_err("save message bookmarks", e))?;
            crate::library_revision::install(conn)
                .map_err(|e| sqlite_err("track message bookmark revisions", e))?;
            conn.execute("UPDATE application_schema SET version=8 WHERE id=1", [])
                .map_err(|e| sqlite_err("record message bookmarks schema", e))?;
        }
        if version < 9 {
            let mut orphaned = conn.prepare(
                "SELECT id,source_uri,cwd FROM session WHERE source_uri LIKE 'hession-sync://%'",
            ).map_err(|error| sqlite_err("inspect synced workspaces", error))?;
            let mut rows = orphaned
                .query([])
                .map_err(|error| sqlite_err("list synced sessions", error))?;
            while let Some(row) = rows
                .next()
                .map_err(|error| sqlite_err("read synced session", error))?
            {
                let (id, uri, cwd): (i64, String, Option<String>) = (
                    row.get(0)
                        .map_err(|error| sqlite_err("read synced session id", error))?,
                    row.get(1)
                        .map_err(|error| sqlite_err("read synced session source", error))?,
                    row.get(2)
                        .map_err(|error| sqlite_err("read synced session path", error))?,
                );
                let workspace = restore_synced_workspace(conn, &uri, cwd.as_deref())?;
                conn.execute(
                    "UPDATE session SET workspace_id=?1 WHERE id=?2",
                    params![workspace, id],
                )
                .map_err(|error| sqlite_err("isolate synced session workspace", error))?;
            }
            conn.execute("UPDATE application_schema SET version=9 WHERE id=1", [])
                .map_err(|error| sqlite_err("record synced workspace schema", error))?;
        }
        if version < 10 {
            crate::message_bookmarks::migrate_lookup(conn)
                .map_err(|error| sqlite_err("index message bookmark lookups", error))?;
            conn.execute("UPDATE application_schema SET version=10 WHERE id=1", [])
                .map_err(|error| sqlite_err("record bookmark lookup schema", error))?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = conn.execute_batch(
            "ROLLBACK TO migrate_application_schema; RELEASE migrate_application_schema",
        );
        return result;
    }
    conn.execute_batch("RELEASE migrate_application_schema")
        .map_err(|e| sqlite_err("commit schema migration", e))
}

/// Application schema version; deliberately independent of backup user_version.
pub const SCHEMA_VERSION: i64 = 10;

pub fn schema_version(conn: &Connection) -> Result<i64> {
    let present: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='application_schema')",
        [], |r| r.get(0),
    ).map_err(|e| sqlite_err("inspect application schema", e))?;
    if !present {
        return Ok(0);
    }
    let rows: Vec<(i64, i64)> = conn
        .prepare("SELECT id,version FROM application_schema LIMIT 2")
        .map_err(|e| sqlite_err("read application schema", e))?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| sqlite_err("read application schema", e))?
        .collect::<rusqlite::Result<_>>()
        .map_err(|e| sqlite_err("decode application schema", e))?;
    match rows.as_slice() {
        [(1, version)] if *version > 0 => Ok(*version),
        _ => Err(DbError::Message(
            "Invalid application schema metadata; restore a usable backup before reopening.".into(),
        )),
    }
}

/// Read commands must never create a database or silently migrate user data.
pub fn open_read_only(path: &Path) -> Result<Connection> {
    if path.to_str().is_none() {
        return Err(DbError::Message("Library paths must be valid UTF-8".into()));
    }
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| sqlite_err("open existing library read-only", e))?;
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|e| sqlite_err("configure read timeout", e))?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .map_err(|e| sqlite_err("configure read-only library", e))?;
    let version = schema_version(&conn)?;
    if version != SCHEMA_VERSION {
        return Err(DbError::Message(format!(
            "Library schema {version} requires an upgrade. Open the current Hession desktop or run hession index --once before querying. Expected schema {SCHEMA_VERSION}."
        )));
    }
    Ok(conn)
}

/// Additive column: SSH host a session was mirrored from (NULL = this machine).
fn add_session_host(conn: &Connection) -> Result<()> {
    let present: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('session') WHERE name='host')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| sqlite_err("inspect session columns", e))?;
    if !present {
        conn.execute_batch("ALTER TABLE session ADD COLUMN host TEXT")
            .map_err(|e| sqlite_err("add session host", e))?;
    }
    conn.execute_batch("CREATE INDEX IF NOT EXISTS session_host_idx ON session(host)")
        .map_err(|e| sqlite_err("index session host", e))
}

// Upserts

/// Insert-or-update an agent row, returning its id.
///
/// `ON CONFLICT(family, install_root) DO UPDATE SET product=excluded.product`.
/// `None` install root becomes `""`.
pub fn get_or_create_agent(
    conn: &Connection,
    family: &str,
    product: &str,
    install_root: Option<&str>,
) -> Result<i64> {
    let root = install_root.unwrap_or("");
    conn.execute(
        "INSERT INTO agent(family, product, install_root) VALUES (?1, ?2, ?3)
         ON CONFLICT(family, install_root) DO UPDATE SET product=excluded.product",
        params![family, product, root],
    )
    .map_err(|e| sqlite_err("upsert agent", e))?;
    conn.query_row(
        "SELECT id FROM agent WHERE family=?1 AND install_root=?2",
        params![family, root],
        |row| row.get(0),
    )
    .map_err(|e| sqlite_err("read agent id", e))
}

/// Insert-or-ignore a workspace row, returning its id (`None` for empty cwd).
///
/// `display_name` is the path basename (fallback cwd),
/// `ON CONFLICT(path) DO NOTHING`.
pub fn get_or_create_workspace(conn: &Connection, cwd: &str) -> Result<Option<i64>> {
    if cwd.is_empty() {
        return Ok(None);
    }
    let display = Path::new(cwd)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(cwd);
    if cwd.starts_with(SYNC_WORKSPACE_PREFIX) {
        return Ok(None);
    }
    upsert_workspace(conn, cwd, display)
}

const SYNC_WORKSPACE_PREFIX: &str = "hession-sync-workspace://";

pub fn get_or_create_synced_workspace(
    conn: &Connection,
    vault: &str,
    writer: &str,
    cwd: &str,
) -> Result<Option<i64>> {
    synced_workspace(conn, "writer", &[vault, writer, cwd], cwd)
}

/// Older snapshots and backups have no locally authenticated writer.
pub fn restore_synced_workspace(
    conn: &Connection,
    source_uri: &str,
    cwd: Option<&str>,
) -> Result<Option<i64>> {
    let portable = source_uri
        .strip_prefix("hession-sync://")
        .and_then(|value| value.split_once('/'))
        .map_or(source_uri, |(id, _)| id);
    let Some(cwd) = cwd else {
        return Ok(None);
    };
    synced_workspace(conn, "legacy", &[portable, cwd], cwd)
}

fn synced_workspace(
    conn: &Connection,
    scope: &str,
    identity: &[&str],
    cwd: &str,
) -> Result<Option<i64>> {
    use sha2::{Digest, Sha256};
    if cwd.is_empty() {
        return Ok(None);
    }
    let mut digest = Sha256::new();
    for field in identity {
        digest.update((field.len() as u64).to_le_bytes());
        digest.update(field.as_bytes());
    }
    upsert_workspace(
        conn,
        &format!("{SYNC_WORKSPACE_PREFIX}{scope}/{:x}", digest.finalize()),
        cwd,
    )
}

fn upsert_workspace(conn: &Connection, key: &str, display: &str) -> Result<Option<i64>> {
    conn.execute(
        "INSERT INTO workspace(path, display_name) VALUES (?1, ?2)
         ON CONFLICT(path) DO NOTHING",
        params![key, display],
    )
    .map_err(|e| sqlite_err("upsert workspace", e))?;
    conn.query_row(
        "SELECT id FROM workspace WHERE path=?1",
        params![key],
        |row| row.get::<_, i64>(0),
    )
    .map_err(|e| sqlite_err("read workspace id", e))
    .map(Some)
}

/// Insert-or-ignore a model row, returning its id (`None` for empty key).
///
/// `ON CONFLICT(provider, model_key) DO NOTHING`; `display_name` defaults
/// to the key.
pub fn get_or_create_model(
    conn: &Connection,
    provider: &str,
    model_key: &str,
) -> Result<Option<i64>> {
    if model_key.is_empty() {
        return Ok(None);
    }
    // Most records repeat the same model. Avoid preparing an upsert for every
    // record and only write when the model is first encountered.
    if let Some(id) = conn
        .prepare_cached("SELECT id FROM model WHERE provider=?1 AND model_key=?2")
        .map_err(|e| sqlite_err("prepare model lookup", e))?
        .query_row(params![provider, model_key], |row| row.get::<_, i64>(0))
        .optional()
        .map_err(|e| sqlite_err("read model id", e))?
    {
        return Ok(Some(id));
    }
    conn.execute(
        "INSERT INTO model(provider, model_key, display_name) VALUES (?1, ?2, ?3)
         ON CONFLICT(provider, model_key) DO NOTHING",
        params![provider, model_key, model_key],
    )
    .map_err(|e| sqlite_err("upsert model", e))?;
    conn.query_row(
        "SELECT id FROM model WHERE provider=?1 AND model_key=?2",
        params![provider, model_key],
        |row| row.get::<_, i64>(0),
    )
    .map_err(|e| sqlite_err("read model id", e))
    .map(Some)
}
