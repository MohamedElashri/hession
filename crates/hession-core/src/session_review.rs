//! Local session annotations. These records are independent of source imports.
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

const MAX_LINKS: i64 = 20;

pub(crate) fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_review (
            session_id INTEGER PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
            note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=4000 AND octet_length(note)<=16000),
            archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
         );
         CREATE TABLE IF NOT EXISTS session_work_link (
            session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            url TEXT NOT NULL CHECK(octet_length(url) BETWEEN 1 AND 2048),
            PRIMARY KEY(session_id,url)
         );
         CREATE INDEX IF NOT EXISTS session_work_link_url_idx ON session_work_link(url,session_id);",
    )
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveScope {
    #[default]
    All,
    Active,
    Archived,
}

impl ArchiveScope {
    /// Predicate on the caller's `s` session alias. The unfiltered programmatic
    /// default retains complete history, including sessions hidden in the GUI.
    pub fn predicate(self) -> Option<&'static str> {
        match self {
            Self::All => None,
            Self::Active => Some("NOT EXISTS(SELECT 1 FROM session_review r WHERE r.session_id=s.id AND r.archived=1)"),
            Self::Archived => Some("EXISTS(SELECT 1 FROM session_review r WHERE r.session_id=s.id AND r.archived=1)"),
        }
    }
}

/// Recognize a single public GitHub or GitLab-shaped HTTPS work item. Dropping
/// query parameters and fragments avoids storing tokens or review anchors.
pub fn work_link(input: &str) -> Option<String> {
    static PATH: OnceLock<Regex> = OnceLock::new();
    let input = input.trim();
    if input.len() > 2_048 || input.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let captures = PATH
        .get_or_init(|| {
            Regex::new(concat!(
                r"^(?i:https)://([A-Za-z0-9.-]+)",
                r"((?:/[A-Za-z0-9_.-]+){2,})/([0-9]{1,20})/?(?:[?#].*)?$"
            ))
            .expect("fixed work-link pattern")
        })
        .captures(input)?;
    let host = captures[1].to_ascii_lowercase();
    if !host.contains('.')
        || host.len() > 253
        || host.split('.').any(|part| {
            part.is_empty() || part.len() > 63 || part.starts_with('-') || part.ends_with('-')
        })
    {
        return None;
    }
    let mut path = captures[2].to_owned();
    let segments = path[1..].split('/').collect::<Vec<_>>();
    if segments
        .iter()
        .any(|segment| matches!(*segment, "." | ".."))
    {
        return None;
    }
    if host == "github.com" && segments.len() == 3 && matches!(segments[2], "issues" | "pull") {
        path.make_ascii_lowercase();
    } else if segments.len() < 4
        || segments[segments.len() - 2] != "-"
        || !matches!(segments[segments.len() - 1], "issues" | "merge_requests")
        || host == "github.com"
    {
        return None;
    }
    let number = captures[3].trim_start_matches('0');
    (!number.is_empty()).then(|| format!("https://{host}{path}/{number}"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionReview {
    pub note: String,
    pub archived: bool,
    pub links: Vec<String>,
    pub token: String,
}

fn sql<T>(result: rusqlite::Result<T>) -> Result<T, String> {
    result.map_err(|error| error.to_string())
}

pub fn read(conn: &Connection, session_id: i64) -> Result<SessionReview, String> {
    let (identity, uri, external, note, archived): (String, String, String, String, bool) =
        sql(conn
            .query_row(
                "SELECT l.identity,s.source_uri,COALESCE(s.external_id,''),
                    COALESCE(r.note,''),COALESCE(r.archived,0)
             FROM session s CROSS JOIN library_revision l ON l.id=1
             LEFT JOIN session_review r ON r.session_id=s.id WHERE s.id=?",
                [session_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional())?
        .ok_or("Session no longer available.")?;
    let mut query = sql(conn.prepare_cached(
        "SELECT url FROM session_work_link WHERE session_id=? ORDER BY url LIMIT ?",
    ))?;
    let links = sql(sql(query.query_map(params![session_id, MAX_LINKS], |row| {
        row.get::<_, String>(0)
    }))?
    .collect::<rusqlite::Result<Vec<_>>>())?;
    let state = serde_json::to_vec(&(identity, uri, external, &note, archived, &links))
        .map_err(|error| error.to_string())?;
    let token = format!("{:x}", Sha256::digest(state));
    Ok(SessionReview {
        note,
        archived,
        links,
        token,
    })
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReviewEdit {
    Note { note: String },
    Archive { archived: bool },
    AddLink { url: String },
    RemoveLink { url: String },
}

/// Check the rendered annotations inside the same transaction as the write.
/// Unrelated transcript imports can proceed without invalidating a note draft.
pub fn edit(
    conn: &Connection,
    session_id: i64,
    token: &str,
    update: ReviewEdit,
) -> Result<SessionReview, String> {
    if conn.is_autocommit() {
        return Err("Editing a session requires a library write transaction.".into());
    }
    let review = read(conn, session_id)?;
    if token != review.token {
        return Err("Session details changed. Reload them before saving.".into());
    }
    match update {
        ReviewEdit::Note { note } => {
            let note = note.trim();
            if note.len() > 16_000
                || note.chars().count() > 4_000
                || note
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            {
                return Err("Use up to 4,000 characters of plain text for a session note.".into());
            }
            if note != review.note {
                sql(conn.execute(
                    "INSERT INTO session_review(session_id,note) VALUES (?,?)
                    ON CONFLICT(session_id) DO UPDATE SET note=excluded.note",
                    params![session_id, note],
                ))?;
            }
        }
        ReviewEdit::Archive { archived } => {
            if archived != review.archived {
                sql(conn.execute(
                    "INSERT INTO session_review(session_id,archived) VALUES (?,?)
                    ON CONFLICT(session_id) DO UPDATE SET archived=excluded.archived",
                    params![session_id, archived],
                ))?;
            }
        }
        ReviewEdit::AddLink { url } => {
            let url = work_link(&url).ok_or("Paste an HTTPS GitHub pull request or issue, or a GitLab merge request or issue URL.")?;
            if !review.links.contains(&url) {
                if review.links.len() >= MAX_LINKS as usize {
                    return Err(
                        "A session can have up to 20 work links. Remove one before adding another."
                            .into(),
                    );
                }
                sql(conn.execute(
                    "INSERT INTO session_work_link(session_id,url) VALUES (?,?)",
                    params![session_id, url],
                ))?;
            }
        }
        ReviewEdit::RemoveLink { url } => {
            // Deleting an existing stored string is safe even if a damaged
            // backup contains a URL that fails current validation.
            sql(conn.execute(
                "DELETE FROM session_work_link WHERE session_id=? AND url=?",
                params![session_id, url],
            ))?;
        }
    }
    read(conn, session_id)
}

pub fn openable_link(
    conn: &Connection,
    session_id: i64,
    requested: &str,
) -> Result<String, String> {
    let url = work_link(requested).ok_or("This work link is invalid.")?;
    let registered: bool = sql(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM session_work_link WHERE session_id=? AND url=?)",
        params![session_id, url],
        |row| row.get(0),
    ))?;
    registered
        .then_some(url)
        .ok_or_else(|| "This work link is no longer attached to the session.".into())
}
