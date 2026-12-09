//! Thin desktop adapter. The shared core owns parsing, bounds and snapshots.
use crate::AppState;
use hession_core::{
    db,
    search::{SearchError, SearchPage, SearchRequest, SearchScope},
    session_changes,
};
use serde::Serialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::State;

static SEARCH_WORKERS: AtomicUsize = AtomicUsize::new(0);
#[derive(Debug)]
struct SearchPermit;
impl Drop for SearchPermit {
    fn drop(&mut self) {
        SEARCH_WORKERS.fetch_sub(1, Ordering::Release);
    }
}
fn search_worker() -> Result<SearchPermit, SearchIpcError> {
    let mut active = SEARCH_WORKERS.load(Ordering::Acquire);
    loop {
        if active >= 2 {
            return Err(SearchIpcError {
                kind: "busy",
                message: "Search workers are busy. Wait briefly and retry.".into(),
                position: None,
            });
        }
        match SEARCH_WORKERS.compare_exchange(
            active,
            active + 1,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => return Ok(SearchPermit),
            Err(current) => active = current,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIpcError {
    kind: &'static str,
    message: String,
    position: Option<usize>,
}
impl From<SearchError> for SearchIpcError {
    fn from(error: SearchError) -> Self {
        let (kind, position) = match &error {
            SearchError::Syntax(e) => ("syntax", Some(e.position)),
            SearchError::StaleCursor => ("stale_cursor", None),
            SearchError::InvalidCursor => ("invalid_cursor", None),
            SearchError::TimedOut => ("timeout", None),
            SearchError::Invalid(_) => ("invalid_request", None),
            _ => ("search", None),
        };
        Self {
            kind,
            message: error.to_string(),
            position,
        }
    }
}
#[tauri::command]
pub async fn developer_search(
    request: SearchRequest,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, SearchIpcError> {
    let permit = search_worker()?;
    let path = state
        .db_path
        .lock()
        .map_err(|_| SearchIpcError {
            kind: "state",
            message: "App state lock was poisoned".into(),
            position: None,
        })?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        fn read(
            path: &std::path::Path,
            request: &SearchRequest,
        ) -> Result<serde_json::Value, SearchError> {
            let mut connection = db::open_read_only(path)?;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            connection
                .progress_handler(10_000, Some(move || std::time::Instant::now() >= deadline))?;
            let snapshot = connection.transaction()?;
            let page: SearchPage =
                hession_core::search::search_snapshot(&snapshot, request, &SearchScope::all())?;
            let mut response = serde_json::to_value(&page)
                .map_err(|error| SearchError::Invalid(error.to_string()))?;
            if let Some(results) = response["results"].as_array_mut() {
                let mut revisions = std::collections::BTreeMap::new();
                for (result, hit) in results.iter_mut().zip(page.results) {
                    if hit.entry_id.is_some() {
                        let token = revisions.entry(hit.session_id).or_insert_with(|| {
                            session_changes::token(&snapshot, hit.session_id)
                                .as_deref()
                                .and_then(session_changes::bookmark_token)
                        });
                        result["sessionToken"] = serde_json::json!(token);
                    }
                }
            }
            Ok(response)
        }
        read(&path, &request).map_err(|error| match &error {
            SearchError::Sql(rusqlite::Error::SqliteFailure(code, _))
                if code.code == rusqlite::ErrorCode::OperationInterrupted =>
            {
                SearchError::TimedOut
            }
            _ => error,
        })
    })
    .await
    .map_err(|error| SearchIpcError {
        kind: "worker",
        message: format!("Search worker failed: {error}"),
        position: None,
    })?
    .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_admission_is_bounded_and_released_without_queueing() {
        let first = search_worker().unwrap();
        let second = search_worker().unwrap();
        assert_eq!(search_worker().unwrap_err().kind, "busy");
        drop(first);
        let replacement = search_worker().unwrap();
        drop(second);
        drop(replacement);
        assert_eq!(SEARCH_WORKERS.load(Ordering::Acquire), 0);
    }
}
