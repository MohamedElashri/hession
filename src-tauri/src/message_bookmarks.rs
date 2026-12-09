use crate::{db, AppState};
use hession_core::message_bookmarks::{
    self, Bookmark, BookmarkPage, Cursor, EntryBookmark, Target,
};
use rusqlite::{Connection, TransactionBehavior};
use tauri::State;

async fn in_snapshot<T: Send + 'static>(
    state: State<'_, AppState>,
    write: bool,
    action: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = state
        .db_path
        .lock()
        .map_err(|error| error.to_string())?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut connection = db::open_db(&path).map_err(|error| error.to_string())?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        connection
            .progress_handler(10_000, Some(move || std::time::Instant::now() >= deadline))
            .map_err(|error| error.to_string())?;
        let _writer = write
            .then(|| db::user_write(&connection))
            .transpose()
            .map_err(|error| error.to_string())?;
        let mode = if write {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        };
        let transaction = connection
            .transaction_with_behavior(mode)
            .map_err(|error| error.to_string())?;
        let result = action(&transaction)?;
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_message_bookmarks(
    state: State<'_, AppState>,
    cursor: Option<Cursor>,
) -> Result<BookmarkPage, String> {
    in_snapshot(state, false, move |conn| {
        message_bookmarks::list(conn, cursor)
    })
    .await
}

#[tauri::command]
pub async fn inspect_message_bookmark(
    state: State<'_, AppState>,
    session_id: i64,
    entry_id: i64,
    read_token: Option<String>,
) -> Result<EntryBookmark, String> {
    in_snapshot(state, false, move |conn| {
        message_bookmarks::inspect(conn, session_id, entry_id, read_token.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn save_message_bookmark(
    state: State<'_, AppState>,
    session_id: i64,
    entry_id: i64,
    fingerprint: String,
    label: String,
) -> Result<Bookmark, String> {
    in_snapshot(state, true, move |conn| {
        message_bookmarks::save(conn, session_id, entry_id, &fingerprint, &label)
    })
    .await
}

#[tauri::command]
pub async fn edit_message_bookmark(
    state: State<'_, AppState>,
    key: String,
    label: Option<String>,
) -> Result<Option<Bookmark>, String> {
    in_snapshot(state, true, move |conn| {
        message_bookmarks::edit(conn, &key, label.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn resolve_message_bookmark(
    state: State<'_, AppState>,
    key: String,
) -> Result<Target, String> {
    in_snapshot(state, false, move |conn| {
        message_bookmarks::resolve(conn, &key)
    })
    .await
}
