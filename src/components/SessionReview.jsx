import { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowRightLeft, Check, Copy, ExternalLink, Plus, Search, X } from 'lucide-react';
import { api } from '../api.js';
import { familyLabel, shortPath } from '../labels.js';
import { normalizeWorkLink, workLinkLabel } from '../session-review.js';
import SessionNavigationDialog from './SessionNavigationDialog.jsx';
import '../styles/session-review.css';

function ReviewFeedback({ feedback, section, onReload }) {
  if (feedback?.section !== section) return null;
  if (feedback.error) return <div className="data-error" role="alert">
    <span>{feedback.error}</span>
    {(section === 'load' || feedback.error.includes('Reload')) &&
      <button type="button" className="text-button" onClick={onReload}>Reload session details</button>}
  </div>;
  return <p className="session-review-feedback" role="status">{feedback.message}</p>;
}

export default function SessionReview({ session, onClose, onChange, onFind, onUseNote, onChangeTags, annotationBusy }) {
  const sessionId = Number(session.id);
  const [review, setReview] = useState(null);
  const [noteDraft, setNoteDraft] = useState(null);
  const [linkDraft, setLinkDraft] = useState(null);
  const [tagDraft, setTagDraft] = useState(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [reload, setReload] = useState(0);
  const working = useRef(false);
  const editNote = useRef(null);
  const addLink = useRef(null);
  const addTag = useRef(null);

  useEffect(() => {
    let active = true;
    api('get_session_review', { id: sessionId })
      .then(value => { if (active) setReview(value); })
      .catch(error => { if (active) setFeedback({ section: 'load', error: error.message }); });
    return () => { active = false; };
  }, [sessionId, reload]);

  const retry = () => { setReview(null); setFeedback(null); setReload(previous => previous + 1); };
  const dismissEditor = (setDraft, trigger) => {
    setDraft(null);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const save = async edit => {
    if (working.current || annotationBusy || !review) return;
    working.current = true;
    setPending(true);
    setFeedback(null);
    const section = edit.action.endsWith('_link') ? 'links' : edit.action;
    try {
      const updated = await api('edit_session_review', { id: sessionId, token: review.token, edit });
      setReview(updated);
      if (edit.action === 'note') dismissEditor(setNoteDraft, editNote);
      if (edit.action === 'add_link') dismissEditor(setLinkDraft, addLink);
      const message = {
        note: 'Session note saved.',
        add_link: 'Work link added.',
        remove_link: 'Work link removed.',
        archive: updated.archived ? 'Session archived.' : 'Session restored.',
      }[edit.action];
      setFeedback({ section, message });
      onChange(sessionId, edit.action, updated);
    } catch (error) {
      setFeedback({ section, error: error.message });
    } finally {
      working.current = false;
      setPending(false);
    }
  };

  const saveLink = event => {
    event.preventDefault();
    const link = normalizeWorkLink(linkDraft);
    if (!link) return setFeedback({ section: 'links', error: 'Paste an HTTPS GitHub pull request or issue, or a GitLab merge request or issue URL.' });
    if (review.links.includes(link)) return setFeedback({ section: 'links', message: 'This work link is already attached.' });
    save({ action: 'add_link', url: link });
  };

  const openLink = async url => {
    try { await api('open_session_work_link', { id: sessionId, url }); }
    catch (error) { setFeedback({ section: 'links', error: error.message }); }
  };

  const changeTags = async (tags, added = false) => {
    setFeedback(null);
    try {
      if (!await onChangeTags(tags)) {
        setFeedback({ section: 'tags', error: 'Could not save tags. Try again.' });
      } else if (added) {
        dismissEditor(setTagDraft, addTag);
      }
    } catch (error) {
      setFeedback({ section: 'tags', error: error.message });
    }
  };

  const busy = pending || annotationBusy;
  const tags = session.tags || [];
  const path = session.cwd || session.project;
  const pathLabel = session.cwd ? 'Working directory' : 'Workspace path';
  const metadata = [
    ['Agent', session.product || (session.agent && familyLabel(session.agent))],
    ['Model', session.model],
    ['Workspace', session.project && shortPath(session.project)],
    ['Branch', session.branch],
    ['Host', session.host],
  ].filter(([, value]) => value);

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopyStatus('Path copied.');
    } catch {
      setCopyStatus('Could not copy the path.');
    }
  };

  const showFeedback = section => <ReviewFeedback feedback={feedback} section={section} onReload={retry}/>;

  return <SessionNavigationDialog title="Session details" onClose={() => {
    if (!working.current && !annotationBusy) onClose();
  }}>
    <div className="session-review" aria-busy={busy}>
      {session.title && <p className="session-review-title">{session.title}</p>}
      {!review && (feedback?.section === 'load' ? showFeedback('load') : <p role="status">Loading session details...</p>)}

      {review && <>
        <section className="session-review-section" aria-labelledby="session-note-heading">
          <div className="session-review-heading">
            <h3 id="session-note-heading">Note</h3>
            {noteDraft === null && <button type="button" className="btn" ref={editNote} disabled={busy}
              onClick={() => { setFeedback(null); setNoteDraft(review.note || ''); }}>{review.note ? 'Edit note' : 'Add note'}</button>}
          </div>
          {noteDraft === null
            ? <>
              {review.note && <p className="session-review-note-text">{review.note}</p>}
              {onUseNote && review.note && <button type="button" className="text-button session-review-handoff" disabled={busy}
                onClick={() => onUseNote(review.note)}><ArrowRightLeft size={14} aria-hidden="true"/>Use note in handoff</button>}
            </>
            : <form className="session-review-editor" onSubmit={event => {
              event.preventDefault(); save({ action: 'note', note: noteDraft });
            }}>
              <textarea aria-labelledby="session-note-heading" rows={6} maxLength={4000} value={noteDraft} disabled={busy} autoFocus
                onChange={event => setNoteDraft(event.target.value)} placeholder="Record a decision or what to do next"/>
              <div className="session-review-actions">
                <button type="submit" className="btn primary" disabled={busy || noteDraft.trim() === review.note}>Save note</button>
                <button type="button" className="btn" disabled={busy} onClick={() => {
                  setFeedback(null); dismissEditor(setNoteDraft, editNote);
                }}>Cancel</button>
              </div>
            </form>}
          {showFeedback('note')}
        </section>

        <section className="session-review-section" aria-labelledby="session-links-heading">
          <div className="session-review-heading">
            <h3 id="session-links-heading">Work links</h3>
            {linkDraft === null && <button type="button" className="btn" ref={addLink} disabled={busy}
              onClick={() => { setFeedback(null); setLinkDraft(''); }}><Plus size={14} aria-hidden="true"/>Add link</button>}
          </div>
          {review.links.length > 0 && <ul className="session-review-links" aria-label="Attached work links">
            {review.links.map(link => {
              const label = workLinkLabel(link);
              const valid = Boolean(normalizeWorkLink(link));
              return <li key={link}>
                <button type="button" className="text-button session-work-link" title={link} aria-label={`Open ${label} in browser`}
                  disabled={!valid} onClick={() => openLink(link)}><ExternalLink size={14} aria-hidden="true"/><span>{label}</span></button>
                <button type="button" className="icon-button" title="Find sessions linked to this URL" aria-label={`Find sessions linked to ${label}`}
                  disabled={busy || !valid} onClick={() => onFind(link)}><Search size={15} aria-hidden="true"/></button>
                <button type="button" className="icon-button" title="Remove link" aria-label={`Remove link ${label}`} disabled={busy}
                  onClick={() => save({ action: 'remove_link', url: link })}><X size={15} aria-hidden="true"/></button>
              </li>;
            })}
          </ul>}
          {linkDraft !== null && <form className="session-review-editor" onSubmit={saveLink}>
            <label htmlFor="session-work-link">PR or issue URL</label>
            <input id="session-work-link" type="text" inputMode="url" maxLength={2048} value={linkDraft} disabled={busy} autoFocus
              onChange={event => setLinkDraft(event.target.value)} placeholder="https://github.com/org/repo/pull/42" spellCheck={false}/>
            <div className="session-review-actions">
              <button type="submit" className="btn primary" disabled={busy || !linkDraft.trim()}>Add link</button>
              <button type="button" className="btn" disabled={busy} onClick={() => {
                setFeedback(null); dismissEditor(setLinkDraft, addLink);
              }}>Cancel</button>
            </div>
          </form>}
          {showFeedback('links')}
        </section>
      </>}

      <section className="session-review-section" aria-labelledby="session-tags-heading">
        <div className="session-review-heading">
          <h3 id="session-tags-heading">Tags</h3>
          {tagDraft === null && <button type="button" className="btn" ref={addTag} disabled={busy}
            onClick={() => { setFeedback(null); setTagDraft(''); }}><Plus size={14} aria-hidden="true"/>Add tag</button>}
        </div>
        {!!tags.length && <ul className="session-review-tags" aria-label="Session tags">{tags.map(tag => <li key={tag}>
          <button type="button" className="tag-chip removable" title={`Remove tag ${tag}`} aria-label={`Remove tag ${tag}`} disabled={busy}
            onClick={() => changeTags(tags.filter(value => value !== tag))}>{tag}<X size={12} aria-hidden="true"/></button>
        </li>)}</ul>}
        {tagDraft !== null && <form className="session-review-editor" onSubmit={event => {
          event.preventDefault(); const tag = tagDraft.trim();
          if (tag && !tags.includes(tag)) changeTags([...tags, tag], true);
        }}>
          <label htmlFor="session-new-tag">New session tag</label>
          <input id="session-new-tag" type="text" value={tagDraft} maxLength={80} disabled={busy} autoFocus
            onChange={event => setTagDraft(event.target.value)}/>
          <div className="session-review-actions">
            <button type="submit" className="btn primary" disabled={busy || !tagDraft.trim() || tags.includes(tagDraft.trim())}>Add tag</button>
            <button type="button" className="btn" disabled={busy} onClick={() => {
              setFeedback(null); dismissEditor(setTagDraft, addTag);
            }}>Cancel</button>
          </div>
        </form>}
        {showFeedback('tags')}
      </section>

      {(metadata.length > 0 || path) && <section className="session-review-section" aria-labelledby="session-metadata-heading">
        <h3 id="session-metadata-heading">Recorded metadata</h3>
        <dl className="session-review-metadata">
          {metadata.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd title={label === 'Workspace' ? session.project : undefined}>{value}</dd>
          </div>)}
          {path && <div className="session-review-directory">
            <dt>{pathLabel}</dt>
            <dd>
              <code>{path}</code>
              <button type="button" className="icon-button" title={`Copy ${pathLabel.toLowerCase()}`} aria-label={`Copy ${pathLabel.toLowerCase()}`}
                onClick={copyPath}>{copyStatus === 'Path copied.' ? <Check size={15} aria-hidden="true"/> : <Copy size={15} aria-hidden="true"/>}</button>
              <span role="status">{copyStatus}</span>
            </dd>
          </div>}
        </dl>
      </section>}

      {review && <footer className="session-review-footer">
        {showFeedback('archive')}
        <div className="session-review-archive">
          {review.archived && <span>Archived</span>}
          <button type="button" className="btn" disabled={busy} onClick={() => save({ action: 'archive', archived: !review.archived })}>
            {review.archived ? <ArchiveRestore size={14} aria-hidden="true"/> : <Archive size={14} aria-hidden="true"/>}
            {review.archived ? 'Restore session' : 'Archive session'}
          </button>
        </div>
      </footer>}
    </div>
  </SessionNavigationDialog>;
}
