//! Message bookmarks are library metadata. Entry row IDs can change or be
//! reused by a source rebuild, so the bookmark points to the indexed content.
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const PAGE_SIZE: usize = 40;
const HASH_BUDGET: usize = 32 * 1024 * 1024;
const MAX_CANDIDATES: usize = 100_000;
const CHANGED: &str = "This message changed. Reopen it and try again.";
const MISSING: &str = "The original message could not be located in the current transcript.";
const ENTRY_COLUMNS: &str =
    "id,ordinal,external_entry_id,occurred_at,kind,role,search_text,payload_json";
const BOOKMARKS: &str = "SELECT b.bookmark_key,b.session_id,substr(s.title,1,160),a.family,substr(s.host,1,160),
    b.role,b.kind,b.label,b.excerpt,b.created_at FROM message_bookmark b JOIN session s ON s.id=b.session_id JOIN agent a ON a.id=s.agent_id";

pub(crate) fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS message_bookmark (
            bookmark_key TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))) CHECK(length(bookmark_key)=32),
            session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL CHECK(ordinal>=0),
            fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
            external_entry_id TEXT, occurred_at TEXT, kind TEXT NOT NULL, role TEXT,
            label TEXT NOT NULL CHECK(length(label)<=120),
            excerpt TEXT NOT NULL CHECK(length(excerpt)<=180),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(session_id,fingerprint,ordinal)
        );
        CREATE INDEX IF NOT EXISTS message_bookmark_recent_idx ON message_bookmark(created_at DESC,bookmark_key DESC);",
    )
}

pub(crate) fn migrate_lookup(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE INDEX IF NOT EXISTS entry_bookmark_lengths_idx ON entry(
        session_id,coalesce(octet_length(search_text),0),coalesce(octet_length(payload_json),0),ordinal
    )")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    key: String,
    session_id: i64,
    title: Option<String>,
    agent: String,
    host: Option<String>,
    role: Option<String>,
    kind: String,
    label: String,
    excerpt: String,
    created_at: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    created_at: String,
    key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkPage {
    items: Vec<Bookmark>,
    next_cursor: Option<Cursor>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryBookmark {
    fingerprint: String,
    bookmark: Option<Bookmark>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    session_id: i64,
    entry_id: i64,
    position: i64,
    session_token: Option<String>,
}

struct Anchor {
    ordinal: i64,
    hash: String,
    legacy_hash: Option<String>,
    external_id: Option<String>,
    time: Option<String>,
    kind: String,
    role: Option<String>,
}

fn sql<T>(result: rusqlite::Result<T>) -> Result<T, String> {
    result.map_err(|error| error.to_string())
}

fn valid_key(key: &str) -> bool {
    key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn read_bookmark(row: &Row<'_>) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        key: row.get(0)?,
        session_id: row.get(1)?,
        title: row.get(2)?,
        agent: row.get(3)?,
        host: row.get(4)?,
        role: row.get(5)?,
        kind: row.get(6)?,
        label: row.get(7)?,
        excerpt: row.get(8)?,
        created_at: row.get(9)?,
    })
}

fn bookmark(conn: &Connection, key: &str) -> Result<Option<Bookmark>, String> {
    sql(conn
        .query_row(
            &format!("{BOOKMARKS} WHERE b.bookmark_key=?"),
            [key],
            read_bookmark,
        )
        .optional())
}

pub fn list(conn: &Connection, cursor: Option<Cursor>) -> Result<BookmarkPage, String> {
    if cursor
        .as_ref()
        .is_some_and(|cursor| !valid_key(&cursor.key) || cursor.created_at.len() > 32)
    {
        return Err("Invalid bookmark page.".into());
    }
    let mut statement = sql(conn.prepare(&format!(
        "{BOOKMARKS} WHERE (?1 IS NULL OR (b.created_at,b.bookmark_key)<(?1,?2))
         ORDER BY b.created_at DESC,b.bookmark_key DESC LIMIT ?3"
    )))?;
    let mut items = sql(sql(statement.query_map(
        params![
            cursor.as_ref().map(|value| &value.created_at),
            cursor.as_ref().map(|value| &value.key),
            PAGE_SIZE as i64 + 1
        ],
        read_bookmark,
    ))?
    .collect::<rusqlite::Result<Vec<_>>>())?;
    let next_cursor = if items.len() > PAGE_SIZE {
        items.pop();
        items.last().map(|last| Cursor {
            created_at: last.created_at.clone(),
            key: last.key.clone(),
        })
    } else {
        None
    };
    Ok(BookmarkPage { items, next_cursor })
}

// Hash each complete, length-delimited field. A late tool invocation result
// lives in a separate row and does not change the underlying call's anchor.
fn fingerprint(row: &Row<'_>, budget: &mut usize) -> rusqlite::Result<Option<(String, String)>> {
    let mut lengths = [0; 2];
    let mut digest = Sha256::new();
    digest.update(b"hession-message-bookmark-v1\0");
    for index in 2..8 {
        let value = row.get_ref(index)?;
        if matches!(value, rusqlite::types::ValueRef::Null) {
            digest.update([0]);
        } else {
            let bytes = value
                .as_str()
                .map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        index,
                        value.data_type(),
                        Box::new(error),
                    )
                })?
                .as_bytes();
            if index >= 6 {
                lengths[index - 6] = bytes.len();
            }
            let Some(remaining) = budget.checked_sub(bytes.len()) else {
                return Ok(None);
            };
            *budget = remaining;
            digest.update([1]);
            digest.update((bytes.len() as u64).to_le_bytes());
            digest.update(bytes);
        }
    }
    let hash = format!("{:x}", digest.finalize());
    Ok(Some((
        format!("v3{:07x}{:07x}{}", lengths[0], lengths[1], &hash[..48]),
        format!("v2{}", &hash[..62]),
    )))
}

fn capture(conn: &Connection, session_id: i64, entry_id: i64) -> Result<Anchor, String> {
    let mut statement = sql(conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS} FROM entry WHERE id=? AND session_id=?"
    )))?;
    let mut rows = sql(statement.query(params![entry_id, session_id]))?;
    let row = sql(rows.next())?.ok_or(CHANGED)?;
    let mut budget = HASH_BUDGET;
    let (hash, legacy_hash) =
        sql(fingerprint(row, &mut budget))?.ok_or("This message is too large to bookmark.")?;
    Ok(Anchor {
        ordinal: sql(row.get(1))?,
        hash,
        legacy_hash: Some(legacy_hash),
        external_id: sql(row.get(2))?,
        time: sql(row.get(3))?,
        kind: sql(row.get(4))?,
        role: sql(row.get(5))?,
    })
}

// Compare the complete anchor fields before accepting an ordinal hint.
fn unique_entry(conn: &Connection, session_id: i64, entry_id: i64) -> Result<bool, String> {
    sql(conn.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM entry other
         WHERE other.session_id=?1 AND other.id<>target.id
           AND other.external_entry_id IS target.external_entry_id
           AND other.occurred_at IS target.occurred_at
           AND other.kind=target.kind AND other.role IS target.role
           AND other.search_text IS target.search_text AND other.payload_json IS target.payload_json)
         FROM entry target WHERE target.session_id=?1 AND target.id=?2",
        params![session_id,entry_id], |row| row.get(0),
    ))
}

fn locate(
    conn: &Connection,
    session_id: i64,
    ordinal_hint: i64,
    anchor: &Anchor,
) -> Result<Option<(i64, i64)>, String> {
    let mut budget = HASH_BUDGET;
    let mut statement = sql(conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS} FROM entry WHERE session_id=? AND ordinal=?"
    )))?;
    let mut rows = sql(statement.query(params![session_id, ordinal_hint]))?;
    if let Some(row) = sql(rows.next())? {
        if sql(fingerprint(row, &mut budget))?
            .is_some_and(|(current, legacy)| current == anchor.hash || legacy == anchor.hash)
        {
            let id = sql(row.get(0))?;
            return Ok(unique_entry(conn, session_id, id)?.then_some((id, ordinal_hint)));
        }
    }
    // When preceding records were inserted or removed, accept a unique exact
    // match within this session. Bound bytes as well as rows and allow ordinary
    // long runs of timestamp-free messages to participate in the lookup.
    // The fingerprint embeds both cell lengths to avoid reading and hashing
    // unrelated bodies. Legacy anchors still use the bounded scan.
    let length_filter = anchor.hash.strip_prefix("v3").and_then(|encoded| {
        let search = i64::from_str_radix(encoded.get(..7)?, 16).ok()?;
        let payload = i64::from_str_radix(encoded.get(7..14)?, 16).ok()?;
        Some((search, payload))
    });
    let lengths = if length_filter.is_some() {
        " AND coalesce(octet_length(search_text),0)=?8 AND coalesce(octet_length(payload_json),0)=?9"
    } else {
        ""
    };
    let mut statement = sql(conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS} FROM entry WHERE session_id=?1 AND ordinal<>?2 AND external_entry_id IS ?3
         AND occurred_at IS ?4 AND kind=?5 AND role IS ?6{lengths} ORDER BY ordinal LIMIT ?7"
    )))?;
    let mut values: Vec<&dyn rusqlite::ToSql> = vec![
        &session_id,
        &ordinal_hint,
        &anchor.external_id,
        &anchor.time,
        &anchor.kind,
        &anchor.role,
    ];
    let limit = MAX_CANDIDATES as i64 + 1;
    values.push(&limit);
    if let Some((ref search, ref payload)) = length_filter {
        values.extend([
            search as &dyn rusqlite::ToSql,
            payload as &dyn rusqlite::ToSql,
        ]);
    }
    let mut rows = sql(statement.query(rusqlite::params_from_iter(values)))?;
    let mut found = None;
    let mut count = 0;
    while let Some(row) = sql(rows.next())? {
        count += 1;
        if count > MAX_CANDIDATES {
            return Ok(None);
        }
        let Some((current, legacy)) = sql(fingerprint(row, &mut budget))? else {
            return Ok(None);
        };
        if current == anchor.hash || legacy == anchor.hash {
            if found.is_some() {
                return Ok(None);
            }
            found = Some((sql(row.get(0))?, sql(row.get(1))?));
        }
    }
    Ok(found)
}

fn existing_key(
    conn: &Connection,
    session_id: i64,
    entry_id: i64,
    anchor: &Anchor,
) -> Result<Option<String>, String> {
    let mut statement = sql(conn.prepare(
        "SELECT bookmark_key,ordinal FROM message_bookmark WHERE session_id=? AND fingerprint IN (?,?) ORDER BY ordinal"
    ))?;
    let candidates = sql(sql(statement.query_map(
        params![session_id, anchor.hash, anchor.legacy_hash],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
    ))?
    .collect::<rusqlite::Result<Vec<_>>>())?;
    if let [(key, old_ordinal)] = candidates.as_slice() {
        if locate(conn, session_id, *old_ordinal, anchor)?.is_some_and(|(id, _)| id == entry_id) {
            return Ok(Some(key.clone()));
        }
    }
    Ok(None)
}

pub fn inspect(
    conn: &Connection,
    session_id: i64,
    entry_id: i64,
    read_token: Option<&str>,
) -> Result<EntryBookmark, String> {
    let current = crate::session_changes::token(conn, session_id)
        .as_deref()
        .and_then(crate::session_changes::bookmark_token)
        .ok_or(CHANGED)?;
    if read_token
        .and_then(crate::session_changes::bookmark_token)
        .as_deref()
        != Some(&current)
    {
        return Err(CHANGED.into());
    }
    let anchor = capture(conn, session_id, entry_id)?;
    let bookmark = existing_key(conn, session_id, entry_id, &anchor)?
        .map(|key| bookmark(conn, &key))
        .transpose()?
        .flatten();
    Ok(EntryBookmark {
        fingerprint: anchor.hash,
        bookmark,
    })
}

fn clean_label(label: &str) -> Result<&str, String> {
    let label = label.trim();
    if label.chars().count() > 120 || label.chars().any(char::is_control) {
        return Err("Use a label of up to 120 characters on one line.".into());
    }
    Ok(label)
}

pub fn save(
    conn: &Connection,
    session_id: i64,
    entry_id: i64,
    expected: &str,
    label: &str,
) -> Result<Bookmark, String> {
    let label = clean_label(label)?;
    let anchor = capture(conn, session_id, entry_id)?;
    if anchor.hash != expected {
        return Err(CHANGED.into());
    }
    if !unique_entry(conn, session_id, entry_id)? {
        return Err("Several messages have identical recorded content, so this one cannot be bookmarked reliably.".into());
    }
    if let Some(key) = existing_key(conn, session_id, entry_id, &anchor)? {
        return edit(conn, &key, Some(label))?
            .ok_or_else(|| "This bookmark has been removed.".into());
    }
    let count: i64 = sql(conn.query_row(
        "SELECT count(*) FROM message_bookmark WHERE session_id=?",
        [session_id],
        |row| row.get(0),
    ))?;
    if count >= 500 {
        return Err("This session already has 500 message bookmarks.".into());
    }
    let excerpt: String = sql(conn.query_row(
        "SELECT COALESCE(
            (SELECT substr(text,1,180) FROM content_part WHERE entry_id=?1 AND kind IN ('text','tool_result')
             AND text IS NOT NULL AND text<>'' ORDER BY ordinal LIMIT 1),
            (SELECT substr(tool_name,1,180) FROM tool_invocation WHERE entry_id=?1 ORDER BY id LIMIT 1), '')",
        [entry_id], |row| row.get(0),
    ))?;
    let excerpt = excerpt.split_whitespace().collect::<Vec<_>>().join(" ");
    let key: String = sql(conn.query_row(
        "INSERT INTO message_bookmark(session_id,ordinal,fingerprint,external_entry_id,occurred_at,kind,role,label,excerpt)
         VALUES(?,?,?,?,?,?,?,?,?) RETURNING bookmark_key",
        params![session_id,anchor.ordinal,anchor.hash,anchor.external_id,anchor.time,anchor.kind,anchor.role,label,excerpt],|row| row.get(0),
    ))?;
    bookmark(conn, &key)?.ok_or_else(|| "Could not read the saved bookmark.".into())
}

pub fn edit(conn: &Connection, key: &str, label: Option<&str>) -> Result<Option<Bookmark>, String> {
    if !valid_key(key) {
        return Err("Invalid bookmark reference.".into());
    }
    if let Some(label) = label {
        let updated = sql(conn.execute(
            "UPDATE message_bookmark SET label=? WHERE bookmark_key=?",
            params![clean_label(label)?, key],
        ))?;
        if updated == 0 {
            return Err("This bookmark has been removed.".into());
        }
        return bookmark(conn, key);
    }
    sql(conn.execute("DELETE FROM message_bookmark WHERE bookmark_key=?", [key]))?;
    Ok(None)
}

pub fn resolve(conn: &Connection, key: &str) -> Result<Target, String> {
    if !valid_key(key) {
        return Err("Invalid bookmark reference.".into());
    }
    let (session_id, anchor) = sql(conn.query_row(
        "SELECT session_id,ordinal,fingerprint,external_entry_id,occurred_at,kind,role FROM message_bookmark WHERE bookmark_key=?",
        [key], |row| Ok((row.get(0)?, Anchor { ordinal: row.get(1)?,hash:row.get(2)?,legacy_hash:None,external_id:row.get(3)?,
            time:row.get(4)?,kind:row.get(5)?,role:row.get(6)? })),
    ).optional())?.ok_or("This bookmark has been removed.")?;
    if !anchor.hash.starts_with("v2") && !anchor.hash.starts_with("v3") {
        return Err("This bookmark was saved without a unique message anchor. Open the message and bookmark it again.".into());
    }
    let (entry_id, ordinal) = locate(conn, session_id, anchor.ordinal, &anchor)?.ok_or(MISSING)?;
    let position = sql(conn.query_row(
        "SELECT count(*) FROM entry WHERE session_id=? AND ordinal<?",
        params![session_id, ordinal],
        |row| row.get(0),
    ))?;
    Ok(Target {
        session_id,
        entry_id,
        position,
        session_token: crate::session_changes::token(conn, session_id)
            .as_deref()
            .and_then(crate::session_changes::bookmark_token),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::init_schema(&conn).unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys=ON;
             INSERT INTO agent(id,family,product) VALUES(1,'codex','Codex');
             INSERT INTO session(id,agent_id,source_uri) VALUES(1,1,'file:///bookmark-fixture');",
        )
        .unwrap();
        conn
    }

    fn put(conn: &Connection, id: i64, position: i64, text: &str) {
        conn.execute(
            "INSERT INTO entry(id,session_id,ordinal,kind,role,search_text)
             VALUES(?,1,?,'message','assistant',?)",
            params![id, position, text],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO content_part(entry_id,ordinal,kind,text) VALUES(?,0,'text',?)",
            params![id, text],
        )
        .unwrap();
    }

    #[test]
    fn finds_moved_entry_and_never_uses_a_recycled_database_id() {
        let conn = library();
        put(&conn, 3, 10, "A long-lived decision 🦀");
        let read_token = format!(
            "{}:reading2:page:1:limit:100",
            crate::session_changes::token(&conn, 1).unwrap()
        );
        let fingerprint = inspect(&conn, 1, 3, Some(&read_token)).unwrap().fingerprint;
        let original = save(&conn, 1, 3, &fingerprint, "Decision").unwrap();

        conn.execute("DELETE FROM entry", []).unwrap();
        put(&conn, 3, 10, "Completely unrelated event");
        put(&conn, 6, 21, "A long-lived decision 🦀");
        let target = resolve(&conn, &original.key).unwrap();
        assert_eq!((target.entry_id, target.position), (6, 1));
        assert!(inspect(&conn, 1, 3, Some(&read_token)).is_err());
        assert!(save(&conn, 1, 3, &fingerprint, "Should fail").is_err());
        assert_eq!(
            save(&conn, 1, 6, &fingerprint, "").unwrap().key,
            original.key
        );
        assert_eq!(list(&conn, None).unwrap().items.len(), 1);

        put(&conn, 7, 22, "A long-lived decision 🦀");
        assert_eq!(resolve(&conn, &original.key).err().unwrap(), MISSING);
        conn.execute("DELETE FROM session WHERE id=1", []).unwrap();
        assert!(list(&conn, None).unwrap().items.is_empty());
    }
    #[test]
    fn a_duplicate_at_the_same_ordinal_and_unrelated_dimension_edits() {
        let conn = library();
        put(&conn, 3, 10, "Repeated message");
        let read_token = format!(
            "{}:reading2:page:1:limit:100",
            crate::session_changes::token(&conn, 1).unwrap()
        );
        conn.execute(
            "INSERT INTO workspace(path,display_name) VALUES('/other','Other')",
            [],
        )
        .unwrap();
        let fingerprint = inspect(&conn, 1, 3, Some(&read_token)).unwrap().fingerprint;
        let bookmark = save(&conn, 1, 3, &fingerprint, "Original").unwrap();
        put(&conn, 4, 11, "Repeated message");
        assert!(save(&conn, 1, 3, &fingerprint, "Ambiguous").is_err());
        assert_eq!(resolve(&conn, &bookmark.key).err().unwrap(), MISSING);
    }
}
