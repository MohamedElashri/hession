use crate::{db, AppState};
use hession_core::session_review::{self, ReviewEdit, SessionReview};
use rusqlite::TransactionBehavior;
use std::path::PathBuf;
use tauri::State;

fn database(state: &AppState) -> Result<PathBuf, String> {
    state
        .db_path
        .lock()
        .map(|path| path.clone())
        .map_err(|_| "Could not access the library.".into())
}

#[tauri::command]
pub async fn get_session_review(
    state: State<'_, AppState>,
    id: i64,
) -> Result<SessionReview, String> {
    let path = database(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = db::open_read_only(&path).map_err(|error| error.to_string())?;
        let tx = conn.transaction().map_err(|error| error.to_string())?;
        session_review::read(&tx, id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn edit_session_review(
    state: State<'_, AppState>,
    id: i64,
    token: String,
    edit: ReviewEdit,
) -> Result<SessionReview, String> {
    let path = database(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = db::open_db(&path).map_err(|error| error.to_string())?;
        let _writer = db::user_write(&conn).map_err(|error| error.to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let updated = session_review::edit(&tx, id, &token, edit)?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(updated)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_session_work_link(
    state: State<'_, AppState>,
    id: i64,
    url: String,
) -> Result<(), String> {
    let path = database(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open_read_only(&path).map_err(|error| error.to_string())?;
        let url = session_review::openable_link(&conn, id, &url)?;
        let opener = if cfg!(target_os = "macos") {
            "/usr/bin/open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(opener)
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open the work link: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}
