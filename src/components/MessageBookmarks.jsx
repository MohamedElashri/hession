import { useEffect, useRef, useState } from 'react';
import { Bookmark, Pencil, X } from 'lucide-react';
import { api } from '../api.js';
import { familyLabel } from '../labels.js';
import useModalDialog from './useModalDialog.js';
import '../styles/message-bookmarks.css';

export function MessageBookmarkButton({ onClick }) {
  if (!onClick) return null;
  return <button type="button" className="icon-button message-bookmark-button" title="Bookmark message"
    aria-label="Bookmark message" onClick={onClick}><Bookmark size={14}/></button>;
}

function bookmarkTitle(bookmark) {
  return bookmark.label || bookmark.excerpt ||
    (bookmark.role === 'user' ? 'Your message' : bookmark.role === 'assistant' ? 'Agent message' : 'Transcript event');
}

export default function MessageBookmarks({ entry, onClose, onOpen, onSaved }) {
  const dialog = useModalDialog();
  const [bookmarks, setBookmarks] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [editing, setEditing] = useState(null);
  const [ready, setReady] = useState(!entry);
  const [busy, setBusy] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [fingerprint, setFingerprint] = useState('');
  const pending = useRef(false);
  const editTitle = editing ? 'Edit message bookmark' : 'Bookmark message';
  const formOpen = Boolean(entry || editing);

  useEffect(() => {
    if (formOpen && ready) dialog.current?.querySelector('#message-bookmark-label')?.focus();
  }, [dialog, formOpen, ready]);

  useEffect(() => {
    let active = true;
    const request = entry ? api('inspect_message_bookmark', entry) : api('list_message_bookmarks');
    request.then(value => {
      if (!active) return;
      if (entry) {
        setEditing(value.bookmark);
        setLabel(value.bookmark?.label || '');
        setFingerprint(value.fingerprint);
        setReady(true);
      } else {
        setBookmarks(value.items);
        setCursor(value.nextCursor);
      }
    }).catch(failure => { if (active) setError(failure.message); })
      .finally(() => { if (active) { setBusy(false); setLoading(false); } });
    return () => { active = false; };
  }, [entry]);

  async function perform(action, apply) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { apply(await action()); }
    catch (failure) { setError(failure.message); }
    finally { pending.current = false; setBusy(false); }
  }

  function closeEditor() {
    const editedIndex = bookmarks.findIndex(bookmark => bookmark.key === editing?.key);
    setEditing(null);
    setError('');
    requestAnimationFrame(() => {
      const editButton = dialog.current?.querySelectorAll('.message-bookmark-edit')[editedIndex];
      const firstBookmark = dialog.current?.querySelector('.message-bookmark-open');
      const closeButton = dialog.current?.querySelector('.export-heading button');
      (editButton || firstBookmark || closeButton)?.focus();
    });
  }

  function finish(bookmark) {
    if (entry) {
      onSaved(bookmark ? 'Message bookmarked.' : 'Message bookmark removed.');
      onClose();
      return;
    }
    setBookmarks(items => bookmark
      ? items.map(item => item.key === bookmark.key ? bookmark : item)
      : items.filter(item => item.key !== editing.key));
    closeEditor();
  }

  function save(event) {
    event.preventDefault();
    perform(() => editing
      ? api('edit_message_bookmark', { key: editing.key, label })
      : api('save_message_bookmark', { sessionId: entry.sessionId, entryId: entry.entryId, fingerprint, label }), finish);
  }

  return <dialog ref={dialog} className="data-dialog message-bookmarks-dialog" aria-labelledby="message-bookmarks-title"
    onCancel={event => { event.preventDefault(); if (!pending.current) onClose(); }}>
    <div className="export-heading">
      <h2 id="message-bookmarks-title"><Bookmark size={17}/>{formOpen ? editTitle : 'Message bookmarks'}</h2>
      <button type="button" className="icon-button" disabled={busy && !loading} onClick={onClose} aria-label="Close message bookmarks"><X size={17}/></button>
    </div>
    {formOpen && ready && <form onSubmit={save} className="message-bookmark-form">
      <label htmlFor="message-bookmark-label">Label <span>(optional)</span></label>
      <input id="message-bookmark-label" type="text" maxLength={120} value={label} disabled={busy}
        onChange={event => setLabel(event.target.value)} placeholder="Why is this message worth keeping?"/>
      <div className="data-actions">
        {editing && <button type="button" className="btn" disabled={busy}
          onClick={() => perform(() => api('edit_message_bookmark', { key: editing.key, label: null }), finish)}>Remove bookmark</button>}
        <button type="button" className="btn" disabled={busy} onClick={() => {
          if (entry) onClose();
          else closeEditor();
        }}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy}>{editing ? 'Save label' : 'Save bookmark'}</button>
      </div>
    </form>}
    {!formOpen && <ul className="message-bookmark-list">
      {bookmarks.map(bookmark => <li key={bookmark.key}>
        <button type="button" className="message-bookmark-open" disabled={busy}
          onClick={() => perform(() => api('resolve_message_bookmark', { key: bookmark.key }), onOpen)}>
          <strong>{bookmarkTitle(bookmark)}</strong>
          <span>{bookmark.title || 'Untitled session'} · {familyLabel(bookmark.agent)}{bookmark.host && <> · {bookmark.host}</>}</span>
        </button>
        <button type="button" className="icon-button message-bookmark-edit" disabled={busy} title="Edit bookmark" aria-label={`Edit bookmark ${bookmarkTitle(bookmark)}`}
          onClick={() => { setEditing(bookmark); setLabel(bookmark.label); setError(''); }}><Pencil size={14}/></button>
      </li>)}
    </ul>}
    {!formOpen && !bookmarks.length && !busy && !error && <p>Use the bookmark icon beside a message to save it here.</p>}
    {!formOpen && cursor && <button type="button" className="btn" disabled={busy} onClick={() =>
      perform(() => api('list_message_bookmarks', { cursor }), page => {
        setBookmarks(items => [...items, ...page.items]);
        setCursor(page.nextCursor);
      })}>Show more</button>}
    {busy && <p role="status">{loading ? 'Loading message bookmarks…' : 'Working…'}</p>}
    {error && <p role="alert" className="message-bookmark-error">{error}</p>}
  </dialog>;
}
