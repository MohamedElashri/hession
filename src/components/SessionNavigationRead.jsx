import { useEffect, useState } from 'react';
import { ArrowRight, GitBranch, LoaderCircle, ScanEye } from 'lucide-react';
import { api } from '../api.js';
import { parseDate } from '../dates.js';
import { familyLabel } from '../labels.js';
import SessionNavigationDialog from './SessionNavigationDialog.jsx';

export function QuickLookButton({ title, onClick, disabled }) {
  return <button type="button" className="icon-button card-quick-look" aria-label={`Quick Look at ${title || 'session'}`}
    title="Quick Look (Space on a focused session)" onClick={onClick} disabled={disabled}><ScanEye size={14}/></button>;
}

function NavigationRead({ command, sessionId, includeSubagents, title, onClose, children }) {
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);
  const request = JSON.stringify([command, sessionId, includeSubagents, attempt]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      const args = { id: String(sessionId) };
      if (includeSubagents !== undefined) args.includeSubagents = includeSubagents;
      api(command, args)
        .then(data => { if (active) setResponse({ data, request }); })
        .catch(error => { if (active) setResponse({ error: error.message, request }); });
    }, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [command, sessionId, includeSubagents, request]);
  const current = response?.request === request ? response : null;
  return <SessionNavigationDialog title={title} onClose={onClose}>
    {!current ? <p className="data-status" role="status"><LoaderCircle className="spin" size={16}/>Loading…</p>
      : current.error ? <p className="data-error" role="alert"><span>{current.error}</span><button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></p>
        : children(current.data)}
  </SessionNavigationDialog>;
}

export function QuickLook({ sessionId, onOpen, onClose }) {
  return <NavigationRead command="get_session_quick_look" sessionId={sessionId} title="Quick Look" onClose={onClose}>
    {data => <>
      {data.title && <p className="session-navigation-meta quick-look-title">{data.title}</p>}
      <div className="quick-look-messages">
        {[['First prompt', data.firstPrompt], ['Latest agent reply', data.latestReply]].map(([label, preview]) => <section key={label}>
          <h3>{label}</h3>
          {preview?.text ? <pre>{preview.text}</pre> : <p className="session-navigation-meta">{preview?.truncated ? 'Preview text is unavailable.' : 'No recorded text available.'}</p>}
          {preview?.truncated && <p className="session-navigation-meta">Preview shortened.</p>}
        </section>)}
      </div>
      <div className="session-navigation-actions"><button type="button" className="btn primary" onClick={() => onOpen(sessionId)}>Open session<ArrowRight size={14}/></button></div>
    </>}
  </NavigationRead>;
}

export function BranchSessions({ sessionId, includeSubagents, onOpen, onClose }) {
  return <NavigationRead command="get_branch_sessions" sessionId={sessionId} includeSubagents={includeSubagents} title="Other sessions on this branch" onClose={onClose}>
    {data => !data.branch ? <p className="session-navigation-meta">This session has no recorded workspace and branch pair.</p> : <>
      <p className="session-navigation-meta branch-session-label"><GitBranch size={15}/><strong>{data.branch}</strong><span>Same recorded workspace</span></p>
      {data.sessions.length ? <ul className="session-navigation-list branch-session-list">{data.sessions.map(session => {
        const time = parseDate(session.last_event_at || session.started_at)?.toLocaleDateString();
        return <li key={session.id}><button type="button" className="saved-search-run" onClick={() => onOpen(session.id)}>
          <strong>{session.title || 'Untitled session'}</strong>
          <small>{[session.product || familyLabel(session.agent), time, Boolean(session.archived) && 'Archived'].filter(Boolean).join(' · ')}</small><ArrowRight size={14}/>
        </button></li>;
      })}</ul> : <p className="session-navigation-meta">No other sessions found in this workspace on this branch.</p>}
      {data.hasMore && <p className="session-navigation-meta">Showing the {data.sessions.length} most recently updated sessions.</p>}
    </>}
  </NavigationRead>;
}
