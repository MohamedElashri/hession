//! Bounded desktop reads for session navigation.

use std::time::{Duration, Instant};

use hession_core::{db, search::VISIBLE_CONVERSATION_KINDS, session_changes, sql::query_all};
use rusqlite::{types::Value as SqlValue, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::{commands::db_path_of, AppState};

const PREVIEW_CHARACTERS: usize = 1_200;
const PREVIEW_PARTS: usize = 16;
// Support Unicode spacing in prompts as well as common ASCII whitespace.
const PREVIEW_BLANKS: &str = "\t\n\x0b\x0c\r \u{85}\u{a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
const BRANCH_LIMIT: usize = 12;
const RECENT_SESSION_LIMIT: usize = 12;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedSessionId {
    id: i64,
    library_identity: String,
    nonce: String,
}

fn recently_opened(conn: &Connection, sessions: &[OpenedSessionId]) -> Result<Value, String> {
    if sessions.len() > RECENT_SESSION_LIMIT
        || sessions.iter().any(|session| {
            session.id <= 0 || session.library_identity.len() > 128 || session.nonce.len() != 32
        })
    {
        return Err("Invalid recently opened session list".into());
    }
    let request = serde_json::to_string(sessions).map_err(|error| error.to_string())?;
    let sessions = query_all(
        conn,
        "SELECT s.id,substr(s.title,1,320) AS title,substr(s.cwd,1,512) AS cwd,
            substr(w.path,1,512) AS project
         FROM json_each(?1) wanted
         JOIN library_revision library ON library.id=1
            AND library.identity=json_extract(wanted.value,'$.libraryIdentity')
         JOIN session s ON s.id=json_extract(wanted.value,'$.id')
         JOIN index_read_revision r ON r.session_id=s.id AND r.nonce=json_extract(wanted.value,'$.nonce')
         LEFT JOIN session_review review ON review.session_id=s.id
         LEFT JOIN workspace w ON w.id=s.workspace_id
         WHERE s.is_subagent=0 AND COALESCE(review.archived,0)=0
         GROUP BY s.id ORDER BY MIN(wanted.key)",
        &[SqlValue::Text(request)],
    )?;
    Ok(json!({ "sessions": sessions }))
}

#[tauri::command]
pub async fn get_recently_opened_sessions(
    state: State<'_, AppState>,
    sessions: Vec<OpenedSessionId>,
) -> Result<Value, String> {
    let path = db_path_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open_read_only(&path).map_err(|error| error.to_string())?;
        recently_opened(&conn, &sessions)
    })
    .await
    .map_err(|error| format!("Could not read recently opened sessions: {error}"))?
}

async fn read_session<F>(state: State<'_, AppState>, id: String, read: F) -> Result<Value, String>
where
    F: FnOnce(&Connection, i64) -> Result<Value, String> + Send + 'static,
{
    let session_id = id
        .parse::<i64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or("Session not found")?;
    let path = db_path_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = db::open_read_only(&path).map_err(|error| error.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(3);
        conn.progress_handler(10_000, Some(move || Instant::now() > deadline))
            .map_err(|error| error.to_string())?;
        let snapshot = conn.transaction().map_err(|error| error.to_string())?;
        let result = read(&snapshot, session_id)?;
        snapshot.commit().map_err(|error| error.to_string())?;
        Ok(result)
    })
    .await
    .map_err(|error| format!("Could not read the session: {error}"))?
}

fn preview_text(
    conn: &Connection,
    session_id: i64,
    role: &str,
    order: &str,
    session_token: Option<&str>,
) -> Result<Value, String> {
    let kinds = VISIBLE_CONVERSATION_KINDS
        .iter()
        .map(|kind| format!("'{kind}'"))
        .collect::<Vec<_>>()
        .join(",");
    // Both role and kind must be visible. A native reasoning event can have
    // assistant role and a text part; never fall back to combined search text.
    let byte_limit = (PREVIEW_CHARACTERS * 4 + 4) as i64;
    let mut candidates = conn
        .prepare(&format!(
            "SELECT e.id,e.ordinal FROM entry e WHERE e.session_id=?1 AND e.role=?2
         AND e.kind IN ({kinds}) AND EXISTS (
            SELECT 1 FROM content_part p WHERE p.entry_id=e.id AND p.kind='text'
            AND CASE WHEN octet_length(p.text)>?3 THEN 1 ELSE trim(p.text,?4)<>'' END
         ) ORDER BY e.ordinal {order} LIMIT 16"
        ))
        .map_err(|error| error.to_string())?;
    let events = candidates
        .query_map((session_id, role, byte_limit, PREVIEW_BLANKS), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut statement = conn
        .prepare(
            "SELECT substr(CAST(text AS BLOB),1,?2), octet_length(text)
         FROM content_part WHERE entry_id=?1 AND kind='text'
           AND CASE WHEN octet_length(text)>?2 THEN 1 ELSE trim(text,?4)<>'' END
         ORDER BY ordinal LIMIT ?3",
        )
        .map_err(|error| error.to_string())?;
    for event in events {
        let (entry_id, ordinal) = event.map_err(|error| error.to_string())?;
        let mut parts = statement
            .query((
                entry_id,
                byte_limit,
                PREVIEW_PARTS as i64 + 1,
                PREVIEW_BLANKS,
            ))
            .map_err(|error| error.to_string())?;
        let mut raw = String::new();
        let mut truncated = false;
        let mut count = 0;
        while let Some(row) = parts.next().map_err(|error| error.to_string())? {
            if count == PREVIEW_PARTS {
                truncated = true;
                break;
            }
            count += 1;
            let prefix: Vec<u8> = row.get(0).map_err(|error| error.to_string())?;
            let bytes: i64 = row.get(1).map_err(|error| error.to_string())?;
            if !raw.is_empty() {
                raw.push_str("\n\n");
            }
            let valid = match std::str::from_utf8(&prefix) {
                Ok(_) => prefix.len(),
                Err(error) => error.valid_up_to(),
            };
            raw.push_str(&String::from_utf8_lossy(&prefix[..valid]));
            if bytes > byte_limit {
                truncated = true;
                break;
            }
        }
        let text = if role == "user" {
            hession_core::prompt_projection::user_text_prefix(&raw, truncated)
        } else {
            raw
        };
        let text = text.trim_matches(|character| PREVIEW_BLANKS.contains(character));
        if text.is_empty() {
            continue;
        }
        let end = text
            .char_indices()
            .nth(PREVIEW_CHARACTERS)
            .map(|(index, _)| index);
        // The transcript is paged by row position, including hidden events.
        // Count only after selecting a visible entry and use the ordinal index.
        let position: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entry WHERE session_id=?1 AND ordinal<?2",
                (session_id, ordinal),
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        return Ok(json!({
            "text": &text[..end.unwrap_or(text.len())],
            "truncated": truncated || end.is_some(),
            "entryId": entry_id,
            "position": position,
            "sessionToken": session_token,
        }));
    }
    Ok(Value::Null)
}

fn quick_look(conn: &Connection, id: i64) -> Result<Value, String> {
    let title: Option<String> = conn
        .query_row(
            "SELECT substr(title,1,320) FROM session WHERE id=?",
            [id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or("Session not found")?;
    let session_token = session_changes::token(conn, id)
        .as_deref()
        .and_then(session_changes::bookmark_token);
    Ok(json!({
        "title": title.map(|title| hession_core::prompt_projection::user_text(&title).trim().to_owned()).filter(|title| !title.is_empty()),
        "firstPrompt": preview_text(conn, id, "user", "ASC", session_token.as_deref())?,
        "latestReply": preview_text(conn, id, "assistant", "DESC", session_token.as_deref())?,
    }))
}

#[tauri::command]
pub async fn get_session_quick_look(
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    read_session(state, id, quick_look).await
}

fn branch_sessions(conn: &Connection, id: i64, include_subagents: bool) -> Result<Value, String> {
    let source = conn
        .query_row(
            "SELECT s.workspace_id, s.host,
               (SELECT c.branch FROM session_context c WHERE c.session_id=s.id AND c.branch IS NOT NULL
                ORDER BY c.id DESC LIMIT 1),
               COALESCE(r.archived,0)
             FROM session s LEFT JOIN session_review r ON r.session_id=s.id WHERE s.id=?",
            [id],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or("Session not found")?;
    let (Some(workspace_id), host, Some(branch), source_archived) = source else {
        return Ok(json!({"branch": null, "sessions": [], "hasMore": false}));
    };
    if branch.trim().is_empty() {
        return Ok(json!({"branch": null, "sessions": [], "hasMore": false}));
    }
    // A branch name only identifies related work in the exact recorded worktree
    // and host. Checking the latest recorded branch excludes branch switches.
    let mut sessions = query_all(
        conn,
        "SELECT s.id,substr(s.title,1,320) AS title,a.family AS agent,a.product,
           s.last_event_at,s.started_at,COALESCE(r.archived,0) AS archived
         FROM session s JOIN agent a ON a.id=s.agent_id
         LEFT JOIN session_review r ON r.session_id=s.id
         WHERE s.workspace_id=?1 AND s.host IS ?2 AND s.id<>?3
           AND (?4 OR s.is_subagent=0) AND (?5 OR COALESCE(r.archived,0)=0)
           AND (SELECT c.branch FROM session_context c WHERE c.session_id=s.id
                AND c.branch IS NOT NULL ORDER BY c.id DESC LIMIT 1)=?6 COLLATE BINARY
         ORDER BY COALESCE(s.last_event_at,s.started_at,s.imported_at) DESC,s.id DESC LIMIT ?7",
        &[
            SqlValue::Integer(workspace_id),
            host.map_or(SqlValue::Null, SqlValue::Text),
            SqlValue::Integer(id),
            SqlValue::Integer(i64::from(include_subagents)),
            SqlValue::Integer(i64::from(source_archived)),
            SqlValue::Text(branch.clone()),
            SqlValue::Integer(BRANCH_LIMIT as i64 + 1),
        ],
    )?;
    let has_more = sessions.len() > BRANCH_LIMIT;
    sessions.truncate(BRANCH_LIMIT);
    Ok(json!({"branch": branch, "sessions": sessions, "hasMore": has_more}))
}

#[tauri::command]
pub async fn get_branch_sessions(
    state: State<'_, AppState>,
    id: String,
    include_subagents: bool,
) -> Result<Value, String> {
    read_session(state, id, move |conn, id| {
        branch_sessions(conn, id, include_subagents)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Connection) {
        let directory = tempfile::tempdir().unwrap();
        let conn = db::open_db(&directory.path().join("navigation.sqlite")).unwrap();
        conn.execute_batch(
            "INSERT INTO agent(id,family,product) VALUES
               (1,'codex','Codex'),(2,'claude','Claude Code');
             INSERT INTO workspace(id,path) VALUES (1,'/project'),(2,'/sibling-worktree');
             INSERT INTO session(id,agent_id,source_uri,workspace_id) VALUES (1,1,'fixture:1',1);",
        )
        .unwrap();
        (directory, conn)
    }

    #[test]
    fn recently_opened_resolves_current_rows_in_open_order_and_skips_stale_or_hidden_ids() {
        let (_directory, conn) = fixture();
        conn.execute_batch(
            "INSERT INTO session(id,agent_id,source_uri,title,host,is_subagent) VALUES
               (2,1,'fixture:2','Recently opened','test-host',0),
               (3,1,'fixture:3','Archived',NULL,0),
               (4,1,'fixture:4','Hidden',NULL,1),
               (5,1,'fixture:5','Other library',NULL,0);
             INSERT INTO session_review(session_id,archived) VALUES (3,1);",
        )
        .unwrap();
        let identity = hession_core::library_revision::current(&conn)
            .unwrap()
            .identity;
        let saved = |id| OpenedSessionId {
            id,
            library_identity: identity.clone(),
            nonce: conn
                .query_row(
                    "SELECT nonce FROM index_read_revision WHERE session_id=?",
                    [id],
                    |row| row.get(0),
                )
                .unwrap(),
        };
        let ids = [
            saved(2),
            saved(3),
            saved(1),
            saved(4),
            OpenedSessionId {
                library_identity: "old-library".into(),
                ..saved(5)
            },
        ];
        conn.execute("UPDATE session SET title='New title' WHERE id=2", [])
            .unwrap();
        let current = recently_opened(&conn, &ids).unwrap();
        assert_eq!(current["sessions"].as_array().unwrap().len(), 2);
        assert_eq!(current["sessions"][0]["id"], 2);
        assert_eq!(current["sessions"][0]["title"], "New title");
        assert_eq!(current["sessions"][1]["id"], 1);
        conn.execute_batch(
            "DELETE FROM session WHERE id=1;
             INSERT INTO session(id,agent_id,source_uri) VALUES(1,1,'fixture:replacement');",
        )
        .unwrap();
        let after_reuse = recently_opened(&conn, &ids).unwrap();
        assert_eq!(after_reuse["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(after_reuse["sessions"][0]["id"], 2);
        assert!(recently_opened(&conn, &vec![saved(2); RECENT_SESSION_LIMIT + 1]).is_err());
    }

    #[test]
    fn quick_look_uses_first_prompt_after_hidden_context() {
        let (_directory, conn) = fixture();
        conn.execute_batch(
            "INSERT INTO entry(id,session_id,ordinal,kind,role) VALUES
           (200,1,-2,'message','user'), (201,1,-1,'message','user');
           INSERT INTO content_part(entry_id,ordinal,kind,text) VALUES
           (200,0,'text','<environment_context>fixture private context</environment_context>'),
           (201,0,'text','<system-reminder>fixture private prompt'),
           (201,1,'text','</system-reminder><USER_REQUEST>Visible question</USER_REQUEST>');",
        )
        .unwrap();
        let preview = quick_look(&conn, 1).unwrap();
        assert_eq!(preview["firstPrompt"]["text"], "Visible question");
        assert_eq!(preview["firstPrompt"]["entryId"], 201);
        assert_eq!(preview["firstPrompt"]["position"], 1);
    }

    #[test]
    fn preview_reads_visible_parts_across_the_whole_transcript_with_bounded_unicode() {
        let (_directory, conn) = fixture();
        conn.execute_batch(
            "INSERT INTO entry(id,session_id,ordinal,kind,role,search_text) VALUES
               (1,1,1,'message','user','combined system and prompt data'),
               (2,1,2,'message','user','older text'),
               (3,1,3,'message','assistant','old reply'),
               (4,1,17,'message','assistant','combined tool and assistant data'),
               (5,1,18,'reasoning','assistant','hidden reasoning'),
               (6,1,19,'message','assistant','tool output only'),
               (7,1,20,'message','assistant','only whitespace');
             INSERT INTO content_part(entry_id,ordinal,kind,text) VALUES
               (1,0,'tool_result','private tool result'),(2,0,'text','  First usable prompt  '),
               (3,0,'text','old reply'),(4,0,'tool_call','hidden tool arguments'),
               (5,0,'text','hidden reasoning'),(6,0,'tool_result','private tool output'),
               (7,0,'text',char(9)||char(10)||char(160)||' ');
             WITH RECURSIVE suffix(id) AS (SELECT 21 UNION ALL SELECT id+1 FROM suffix WHERE id<245)
             INSERT INTO entry(id,session_id,ordinal,kind,role)
               SELECT id,1,id,'reasoning','assistant' FROM suffix;
             INSERT INTO content_part(entry_id,ordinal,kind,text)
               SELECT id,0,'text','hidden reasoning suffix' FROM entry WHERE id>=21;",
        )
        .unwrap();
        let unicode = "🧪".repeat(PREVIEW_CHARACTERS + 20);
        conn.execute(
            "INSERT INTO content_part(entry_id,ordinal,kind,text) VALUES (4,1,'text',?)",
            [&unicode],
        )
        .unwrap();
        let value = quick_look(&conn, 1).unwrap();
        let session_token =
            session_changes::bookmark_token(&session_changes::token(&conn, 1).unwrap());
        assert_eq!(
            value["firstPrompt"],
            json!({"text":"First usable prompt","truncated":false,"entryId":2,"position":1,"sessionToken":session_token})
        );
        assert_eq!(
            value["latestReply"],
            json!({"text":"🧪".repeat(PREVIEW_CHARACTERS),"truncated":true,"entryId":4,"position":3,"sessionToken":session_token})
        );
        assert_eq!(quick_look(&conn, 999).unwrap_err(), "Session not found");
    }

    #[test]
    fn preview_jumps_match_transcript_offsets_and_change_after_an_insertion() {
        let (_directory, conn) = fixture();
        conn.execute_batch(
            "INSERT INTO entry(id,session_id,ordinal,kind,role) VALUES
               (700,1,-700,'reasoning','assistant'), (10,1,-200,'message','user'),
               (25,1,1000,'message','assistant'), (9,1,2000,'reasoning','assistant');
             INSERT INTO content_part(entry_id,ordinal,kind,text) VALUES
               (10,0,'text','First prompt'), (25,0,'text','Latest reply'),
               (9,0,'text','Hidden later event');
             WITH RECURSIVE middle(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM middle WHERE n<100)
             INSERT INTO entry(id,session_id,ordinal,kind,role)
               SELECT 100+n,1,n,'reasoning','assistant' FROM middle;",
        )
        .unwrap();
        let preview = quick_look(&conn, 1).unwrap();
        assert_eq!(preview["firstPrompt"]["position"], 1);
        let reply = &preview["latestReply"];
        assert_eq!(reply["entryId"], 25);
        let position = reply["position"].as_i64().unwrap();
        assert_eq!(position, 102);
        let mut offset = 100;
        let page =
            hession_core::sessions::get_reading_session_from_conn(&conn, 1, 100, &mut offset)
                .unwrap();
        assert_eq!(page["entries"][(position - offset) as usize]["id"], 25);
        let before = reply["sessionToken"].as_str().unwrap();
        assert_eq!(preview["firstPrompt"]["sessionToken"], before);
        conn.execute(
            "INSERT INTO entry(id,session_id,ordinal,kind,role)
             VALUES(44,1,500,'reasoning','assistant')",
            [],
        )
        .unwrap();
        let updated = quick_look(&conn, 1).unwrap();
        assert_eq!(updated["latestReply"]["entryId"], 25);
        assert_eq!(updated["latestReply"]["position"], 103);
        assert_ne!(
            updated["latestReply"]["sessionToken"].as_str(),
            Some(before)
        );
    }

    #[test]
    fn branches_are_bounded_to_the_recorded_worktree_host_and_latest_branch() {
        let (_directory, conn) = fixture();
        conn.execute_batch(
            "INSERT INTO session(id,agent_id,source_uri,workspace_id,host,is_subagent) VALUES
               (2,2,'fixture:2',1,NULL,0), (3,2,'fixture:3',2,NULL,0), (4,2,'fixture:4',1,'remote',0),
               (5,2,'fixture:5',1,NULL,0), (6,2,'fixture:6',1,NULL,1), (7,2,'fixture:7',1,NULL,0),
               (8,2,'fixture:8',1,NULL,0), (9,2,'fixture:9',NULL,NULL,0), (10,2,'fixture:10',1,NULL,0);
             INSERT INTO session_context(session_id,branch) VALUES
               (1,'feature/UI'),(2,'feature/UI'),(3,'feature/UI'),(4,'feature/UI'),(5,'feature/UI'),
               (5,'main'),(6,'feature/UI'),(7,'feature/ui'),(8,'feature/UI'),(9,'feature/UI');
             INSERT INTO session_review(session_id,archived) VALUES (8,1);",
        )
        .unwrap();
        let sessions = branch_sessions(&conn, 1, false).unwrap();
        assert_eq!(sessions["branch"], "feature/UI");
        assert_eq!(sessions["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(sessions["sessions"][0]["id"], 2);
        assert_eq!(
            branch_sessions(&conn, 1, true).unwrap()["sessions"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(branch_sessions(&conn, 9, false).unwrap()["branch"].is_null());
        assert!(branch_sessions(&conn, 10, false).unwrap()["branch"].is_null());
        conn.execute(
            "INSERT INTO session_review(session_id,archived) VALUES (1,1)",
            [],
        )
        .unwrap();
        let archived_source = branch_sessions(&conn, 1, false).unwrap();
        assert!(archived_source["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|session| session["id"] == 8 && session["archived"] == 1));
        for id in 11..30 {
            conn.execute(
                "INSERT INTO session(id,agent_id,source_uri,workspace_id) VALUES (?,2,?,1)",
                (id, format!("fixture:{id}")),
            )
            .unwrap();
            conn.execute(
                "INSERT INTO session_context(session_id,branch) VALUES (?,'feature/UI')",
                [id],
            )
            .unwrap();
        }
        let bounded = branch_sessions(&conn, 1, false).unwrap();
        assert_eq!(bounded["hasMore"], true);
        assert_eq!(bounded["sessions"].as_array().unwrap().len(), BRANCH_LIMIT);
    }
}
