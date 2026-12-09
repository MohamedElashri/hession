use hession_core::{
    db,
    search::{search_snapshot, SearchRequest, SearchScope},
    session_review::{edit, openable_link, read, work_link, ArchiveScope, ReviewEdit},
};
use rusqlite::Connection;

fn library() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    db::init_schema(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO agent(id,family,product) VALUES(1,'codex','Codex'),(2,'claude','Claude');
         INSERT INTO session(id,agent_id,source_uri,external_id,title) VALUES
           (1,1,'file:///codex.jsonl','codex','Review retry behavior'),
           (2,2,'file:///claude.jsonl','claude','Investigate timeout');",
    )
    .unwrap();
    conn
}

#[test]
fn links_are_canonical_and_cannot_retarget_to_other_protocols_or_host_credentials() {
    assert_eq!(
        work_link(" HTTPS://GitHub.com/Owner/Project/pull/0042/?secret=hidden#review ").as_deref(),
        Some("https://github.com/owner/project/pull/42"),
    );
    assert_eq!(
        work_link("https://gitlab.cern.ch/Group/Subgroup/Project/-/merge_requests/12#note_1")
            .as_deref(),
        Some("https://gitlab.cern.ch/Group/Subgroup/Project/-/merge_requests/12"),
    );
    for candidate in [
        "https://github.com.evil.example/o/r/pull/1",
        "https://someone:password@github.com/o/r/pull/1",
        "https://gitlab.com/o/../r/-/issues/1",
        "https://github.com/o/r/pull/0",
        "http://github.com/o/r/pull/1",
        "javascript:alert(1)",
        "https://github.com/o/r/pull/1\nhttps://github.com/o/r/pull/2",
        "https://gitlab.com/o/r/-/issues/1?line=with space",
    ] {
        assert!(work_link(candidate).is_none(), "accepted {candidate:?}");
    }
}

#[test]
fn reviewed_edits_survive_source_updates_and_stale_edits_do_not_overwrite_them() {
    let mut conn = library();
    let original = read(&conn, 1).unwrap();
    let tx = conn.transaction().unwrap();
    tx.execute("UPDATE session SET title='Reindexed' WHERE id=1", [])
        .unwrap();
    let noted = edit(
        &tx,
        1,
        &original.token,
        ReviewEdit::Note {
            note: "  Check retries next 🧪\n  Verify the timeout.  ".into(),
        },
    )
    .unwrap();
    assert_eq!(noted.note, "Check retries next 🧪\n  Verify the timeout.");
    assert!(edit(
        &tx,
        1,
        &original.token,
        ReviewEdit::Archive { archived: true }
    )
    .is_err());
    let archived = edit(&tx, 1, &noted.token, ReviewEdit::Archive { archived: true }).unwrap();
    assert!(archived.archived);
    assert!(edit(
        &tx,
        1,
        &archived.token,
        ReviewEdit::Note {
            note: "a\0b".into()
        }
    )
    .is_err());
    tx.commit().unwrap();
    assert_eq!(read(&conn, 1).unwrap().note, noted.note);
    conn.execute("DELETE FROM session WHERE id=1", []).unwrap();
    assert!(read(&conn, 1).is_err());
    assert_eq!(
        conn.query_row("SELECT count(*) FROM session_review", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn exact_link_filters_compose_with_archive_scope_and_open_only_attached_links() {
    let mut conn = library();
    let tx = conn.transaction().unwrap();
    let link = "https://github.com/o/r/issues/42";
    for id in [1, 2] {
        let token = read(&tx, id).unwrap().token;
        let attached = edit(&tx, id, &token, ReviewEdit::AddLink { url: link.into() }).unwrap();
        assert_eq!(openable_link(&tx, id, link).unwrap(), link);
        assert!(openable_link(&tx, id, "https://github.com/o/r/issues/43").is_err());
        assert_eq!(
            edit(
                &tx,
                id,
                &attached.token,
                ReviewEdit::AddLink {
                    url: format!("{link}#details")
                }
            )
            .unwrap()
            .token,
            attached.token
        );
        if id == 1 {
            edit(
                &tx,
                id,
                &attached.token,
                ReviewEdit::Archive { archived: true },
            )
            .unwrap();
        }
    }
    let mut request = SearchRequest::default();
    request.filters.work_link = link.into();
    for (scope, ids) in [
        (ArchiveScope::Active, vec![2]),
        (ArchiveScope::Archived, vec![1]),
        (ArchiveScope::All, vec![2, 1]),
    ] {
        request.filters.archive_scope = scope;
        let page = search_snapshot(&tx, &request, &SearchScope::all()).unwrap();
        assert_eq!(
            page.results
                .iter()
                .map(|result| result.session_id)
                .collect::<Vec<_>>(),
            ids
        );
        assert!(page.results.iter().all(|result| result.entry_id.is_none()));
    }
    let archived = read(&tx, 1).unwrap();
    let restored = edit(
        &tx,
        1,
        &archived.token,
        ReviewEdit::Archive { archived: false },
    )
    .unwrap();
    let removed = edit(
        &tx,
        1,
        &restored.token,
        ReviewEdit::RemoveLink { url: link.into() },
    )
    .unwrap();
    assert!(!removed.archived);
    assert!(removed.links.is_empty());
    assert!(openable_link(&tx, 1, link).is_err());
}
