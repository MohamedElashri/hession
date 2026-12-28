import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { api } from '../api.js';

const PAGE_SIZE = 20;

// FTS supplies control-character delimiters; React escapes all excerpt text.
function Excerpt({ text }) {
  return String(text || '').split('\u0001').map((part, index) => {
    if (!index) return part;
    const end = part.indexOf('\u0002');
    return end < 0 ? part : <span key={index}><mark>{part.slice(0, end)}</mark>{part.slice(end + 1)}</span>;
  });
}

export default function SessionSearch({ sessionId, revision, onOpen, onClose }) {
  const [query, setQuery] = useState('');
  const [pagination, setPagination] = useState({ page: 0, revision });
  const page = pagination.revision === revision ? pagination.page : 0;
  const setPage = next => setPagination({ page: next, revision });
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!query.trim()) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api('search_session_entries', { id: String(sessionId), q: query, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) })
        .then(data => { if (!cancelled) setResult({ ...data, query, page, revision }); })
        .catch(error => { if (!cancelled) setResult({ error: error.message, query, page, revision }); });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, page, sessionId, revision]);
  const current = result?.query === query && result?.page === page && result?.revision === revision ? result : null;
  const changeQuery = value => { setQuery(value); setPage(0); setResult(null); };
  const pageCount = Math.ceil((result?.total || 0) / PAGE_SIZE);
  const canGoBack = Boolean(current) && page > 0;
  const canGoForward = Boolean(current) && page + 1 < pageCount;
  return <div className="session-search" id="session-search-panel" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault(); event.stopPropagation(); onClose();
    }
  }}>
    <div className="session-search-controls">
      <div className="search-wrap"><Search size={14}/><input type="search" value={query} onChange={event => changeQuery(event.target.value)}
        placeholder="Search this session" aria-label="Search this session"/>
        {query && <button type="button" className="clear-search" aria-label="Clear session search" onClick={() => changeQuery('')}><X size={14}/></button>}
      </div>
      <button type="button" className="icon-button" aria-label="Close session search" title="Close session search" onClick={onClose}><X size={16}/></button>
    </div>
    {query.trim() && <div className="session-search-results">
      <div role="status" aria-live="polite">{!current ? 'Searching the complete session…' : current.error || `${current.total} matching entries`}</div>
      {current?.entries?.map(entry => <button type="button" className="session-search-hit" key={entry.id} onClick={() => onOpen({ ...entry, sessionToken: current.sessionToken })}>
        <strong>{entry.role || entry.kind} · Open in full log</strong><span><Excerpt text={entry.excerpt}/></span>
      </button>)}
      {pageCount > 1 && <nav className="pagination-controls" aria-label="Session search pages">
        <button type="button" aria-label="Previous search results" aria-disabled={!canGoBack}
          onClick={() => { if (canGoBack) setPage(page - 1); }}><ChevronLeft size={14}/></button>
        <span>Page {page + 1} of {pageCount}</span>
        <button type="button" aria-label="Next search results" aria-disabled={!canGoForward}
          onClick={() => { if (canGoForward) setPage(page + 1); }}><ChevronRight size={14}/></button>
      </nav>}
    </div>}
  </div>;
}
