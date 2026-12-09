import { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowRightLeft, ExternalLink, Link, Search, StickyNote, X } from 'lucide-react';
import { api } from '../api.js';
import { normalizeWorkLink } from '../session-review.js';
import '../styles/session-review.css';

export default function SessionReview({ sessionId, onChange, onFind, onUseNote }) {
  const [expanded, setExpanded] = useState(false);
  const [review, setReview] = useState(null);
  const [draft, setDraft] = useState(null);
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [reload, setReload] = useState(0);
  const working = useRef(false);

  useEffect(() => {
    let active = true;
    api('get_session_review', { id: Number(sessionId) })
      .then(value => { if (active) setReview(value); })
      .catch(error => { if (active) setFeedback({ error: error.message }); });
    return () => { active = false; };
  }, [sessionId, reload]);

  const archived = review?.archived;
  const retry = () => { setReview(null); setFeedback(null); setReload(previous => previous + 1); };
  const save = async edit => {
    if (working.current || !review) return;
    working.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const updated = await api('edit_session_review', { id: Number(sessionId), token: review.token, edit });
      setReview(updated);
      if (edit.action === 'note') setDraft(null);
      if (edit.action === 'add_link') setUrl('');
      const message = { note: 'Session note saved.', add_link: 'Work link added.', remove_link: 'Work link removed.', archive: updated.archived ? 'Session archived.' : 'Session restored.' }[edit.action];
      setFeedback({ message });
      onChange(sessionId, edit.action, updated);
    } catch (error) {
      setFeedback({ error: error.message });
    } finally {
      working.current = false;
      setPending(false);
    }
  };

  const add = event => {
    event.preventDefault();
    const link = normalizeWorkLink(url);
    if (!link) return setFeedback({ error: 'Paste an HTTPS GitHub pull request or issue, or a GitLab merge request or issue URL.' });
    if (review?.links.includes(link)) return setFeedback({ message: 'This work link is already attached.' });
    save({ action: 'add_link', url: link });
  };
  const open = async value => {
    try { await api('open_session_work_link', { id: Number(sessionId), url: value }); }
    catch (error) { setFeedback({ error: error.message }); }
  };

  return <section className="session-review" aria-label="Session organization">
    <button type="button" className={`filter-button ${expanded ? 'filter-open' : ''}`} aria-expanded={expanded}
      aria-controls={expanded ? 'session-review-fields' : undefined} onClick={() => setExpanded(!expanded)}>
      <StickyNote size={14}/><span>Session details</span>
    </button>
    {archived && <span className="session-archived-label"><Archive size={12}/>Archived</span>}
    {!expanded && review?.note && <span className="session-note-summary" title={review.note}>{review.note}</span>}
    {expanded && <div id="session-review-fields" className="session-review-fields" aria-busy={pending}>
      {!review && !feedback?.error && <p role="status">Loading session details…</p>}
      {review && <>
        <form className="session-review-note" onSubmit={event => { event.preventDefault(); save({ action: 'note', note: draft ?? review.note }); }}>
          <label htmlFor="session-note">Session note</label>
          <textarea id="session-note" rows={3} maxLength={4000} value={draft ?? review.note} disabled={pending}
            onChange={event => setDraft(event.target.value)} placeholder="Record a decision or what to do next"/>
          <div className="session-review-actions">
            <button type="submit" className="btn" disabled={pending || draft == null || draft.trim() === review.note}>Save note</button>
            {onUseNote && review.note && <button type="button" className="btn" disabled={pending || (draft != null && draft.trim() !== review.note)}
              onClick={() => onUseNote(review.note)}><ArrowRightLeft size={14}/>Use note in handoff</button>}
          </div>
        </form>
        <div className="session-review-links">
          <form onSubmit={add}>
            <label htmlFor="session-work-link">PR or issue URL</label>
            <div className="session-review-actions">
              <input id="session-work-link" type="text" inputMode="url" maxLength={2048} value={url} disabled={pending}
                onChange={event => setUrl(event.target.value)} placeholder="https://github.com/org/repo/pull/42" spellCheck={false}/>
              <button type="submit" className="btn" disabled={pending || !url.trim()}><Link size={14}/>Add link</button>
            </div>
          </form>
          {review.links.length > 0 && <ul aria-label="Attached work links">{review.links.map(link => <li key={link}>
            <button type="button" className="text-button session-work-link" title={link} aria-label={`Open ${link} in browser`}
              disabled={!normalizeWorkLink(link)} onClick={() => open(link)}><ExternalLink size={13}/><span>{link.replace(/^https:\/\//, '')}</span></button>
            <button type="button" className="icon-button" title="Find sessions linked to this URL" aria-label={`Find sessions linked to ${link}`}
              disabled={!normalizeWorkLink(link)} onClick={() => onFind(link)}><Search size={14}/></button>
            <button type="button" className="icon-button" title="Remove link" aria-label={`Remove ${link}`} disabled={pending}
              onClick={() => save({ action: 'remove_link', url: link })}><X size={14}/></button>
          </li>)}</ul>}
        </div>
        <div className="session-review-archive"><button type="button" className="btn" disabled={pending}
          onClick={() => save({ action: 'archive', archived: !archived })}>
          {archived ? <ArchiveRestore size={14}/> : <Archive size={14}/>}{archived ? 'Restore session' : 'Archive session'}
        </button><span>{archived ? 'Archived sessions are available through the Session visibility filter.' : 'Move this session out of the default list.'}</span></div>
      </>}
      {feedback?.message && <p role="status">{feedback.message}</p>}
      {feedback?.error && <div className="data-error" role="alert"><span>{feedback.error}</span>{(!review || feedback.error.includes('Reload')) &&
        <button type="button" className="text-button" onClick={retry}>Reload session details</button>}</div>}
    </div>}
  </section>;
}
