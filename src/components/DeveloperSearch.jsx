import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Folder, LoaderCircle, RefreshCw, Star } from 'lucide-react';
import { api } from '../api.js';
import { filterSince, parseDate } from '../dates.js';
import { familyLabel } from '../labels.js';
import { QuickLookButton } from './SessionNavigationRead.jsx';
import '../styles/developer-search.css';

// Resolve relative presets once when starting a query. Reusing a cursor must
// reuse the identical absolute cutoff, even if midnight passes between pages.
function absoluteFilters(filters) {
  const days = { day: 1, week: 7, month: 30, year: 365 }[filters.since];
  return { ...filters, since: days ? new Date(Date.now() - days * 86_400_000).toISOString() : filterSince(filters.since || '') };
}

function HighlightedText({ text, spans = [] }) {
  const characters = Array.from(String(text || ''));
  const ranges = spans.filter(span => Number.isInteger(span.start) && Number.isInteger(span.end)
    && span.start >= 0 && span.start < span.end && span.end <= characters.length)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const pieces = [];
  let offset = 0;
  for (const range of ranges) {
    if (range.start < offset) continue;
    pieces.push(characters.slice(offset, range.start).join(''));
    pieces.push(<mark key={`${range.start}:${range.end}`}>{characters.slice(range.start, range.end).join('')}</mark>);
    offset = range.end;
  }
  pieces.push(characters.slice(offset).join(''));
  return pieces;
}

const excerptLabels = new Map([['user', 'You'], ['agent', 'Agent'], ['toolOutput', 'Tool output']]);

function SearchResultCard({ result, resultKey, messages, current, disabled, onOpen, onQuickLook, onToggleStar, starPending }) {
  const title = result.title || 'Untitled session';
  const source = excerptLabels.get(result.excerptSource);
  const activityDate = parseDate(result.activityAt)?.toLocaleDateString();
  const excerpt = result.excerpt != null && <>
    {source && <span className="developer-search-source">{source}</span>}
    <span className="developer-search-excerpt"><HighlightedText text={result.excerpt} spans={result.highlights}/></span>
  </>;

  return <div className="developer-search-card">
    <button type="button" className={`developer-search-hit ${messages ? 'developer-search-message' : ''} ${current ? 'session-selected' : ''}`}
      data-session-navigation data-session-id={result.sessionId} data-search-result={resultKey}
      aria-current={current ? 'true' : undefined} aria-disabled={disabled}
      onClick={() => { if (!disabled) onOpen(result); }}>
      {messages && excerpt}
      <strong className="developer-search-title">{title}</strong>
      <span className="developer-search-meta">{[familyLabel(result.agent), result.host, activityDate, result.archived && 'Archived'].filter(Boolean).join(' · ')}</span>
      {result.project && <span className="developer-search-project"><Folder size={12}/>{result.project}</span>}
      {!messages && excerpt}
      <span className="developer-search-location">{result.entryId != null ? 'Open matching message' : 'Open session · metadata match'}</span>
      {!!result.tags?.length && <span className="developer-search-tags">{result.tags.map(tag => <span className="tag-chip" key={tag}>{tag}</span>)}</span>}
    </button>
    {onQuickLook && <QuickLookButton title={result.title} disabled={disabled} onClick={() => onQuickLook(result.sessionId)}/>}
    {onToggleStar && <button type="button" className={`developer-search-star icon-button ${result.starred ? 'is-starred' : ''}`} aria-label={`${result.starred ? 'Unstar' : 'Star'} ${result.title || 'session'}`}
      aria-pressed={Boolean(result.starred)} disabled={disabled || starPending?.has(result.sessionId)} onClick={() => onToggleStar({ id: result.sessionId, starred: result.starred })}><Star size={14} fill={result.starred ? 'currentColor' : 'none'}/></button>}
  </div>;
}

function SearchPage({ query, filters, mode, onModeChange, selected, selectedEntryId, onOpen, onQuickLook, onToggleStar, starPending, refreshKey,
  scopeKey, searchNavigation, onResultsReady }) {
  const [requestFilters, setRequestFilters] = useState(() => searchNavigation?.readPage(scopeKey)?.requestFilters ?? absoluteFilters(filters));
  const [paging, setPaging] = useState(() => searchNavigation?.readPage(scopeKey)?.paging ?? { cursor: null, previous: [] });
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);
  const [shownMode, setShownMode] = useState(mode);
  if (shownMode !== mode) {
    setShownMode(mode);
    setPaging({ cursor: null, previous: [] });
    setResponse(null);
  }
  const list = useRef(null);
  const requestKey = JSON.stringify([query, requestFilters, mode, paging.cursor, refreshKey, attempt]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api('developer_search', { request: { query, filters: requestFilters, mode, limit: 20,
        cursor: paging.cursor, visibility: 'all_indexed_text' } })
        .then(data => { if (active) setResponse({ key: requestKey, data }); })
        .catch(error => { if (active) setResponse(previous => ({ key: requestKey, error, data: previous?.data })); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [query, requestFilters, mode, paging.cursor, refreshKey, attempt, requestKey]);
  const current = response?.key === requestKey ? response : null;
  const loading = !current;
  const data = current?.error ? null : current?.data;
  const error = current?.error;
  useLayoutEffect(() => { searchNavigation?.savePage(scopeKey, requestFilters, paging); }, [scopeKey, requestFilters, paging, searchNavigation]);
  useLayoutEffect(() => { if (!loading) onResultsReady?.(); }, [loading, onResultsReady]);
  const resetViewport = () => {
    searchNavigation?.resetViewport(scopeKey);
    if (list.current) list.current.scrollTop = 0;
  };
  const changePage = update => {
    resetViewport();
    setPaging(update);
  };
  const restart = () => {
    resetViewport();
    setPaging({ cursor: null, previous: [] });
    setRequestFilters(absoluteFilters(filters));
    setAttempt(value => value + 1);
  };
  const results = (data || response?.data)?.results || [];
  const changeMode = value => {
    if (mode === value) return;
    resetViewport();
    onModeChange(value);
  };
  const stale = error?.kind === 'stale_cursor';
  return <>
    <div className="developer-search-controls">
      {!filters.workLink && <div className="segmented" role="group" aria-label="Search result type">
        <button type="button" aria-pressed={mode === 'sessions'} onClick={() => changeMode('sessions')}>Sessions</button>
        <button type="button" aria-pressed={mode === 'messages'} onClick={() => changeMode('messages')}>Messages</button>
      </div>}
      <button type="button" className="icon-button" aria-label="Restart developer search" onClick={restart} disabled={loading}><RefreshCw size={14}/></button>
    </div>
    {filters.workLink && <p className="developer-search-hint">Showing sessions linked to this PR or issue. Session filters still apply.</p>}
    <div id="developer-search-feedback" className="developer-search-feedback" role={error ? 'alert' : 'status'} aria-live="polite">
      {loading ? <><LoaderCircle size={14} className="spin"/>Searching indexed history…</> : error ? <>
        <span>{stale ? 'The library changed. Restart this search to use its latest results.' : error.message || 'Could not search indexed history.'}
          {error.kind === 'syntax' && Number.isInteger(error.position) && <span className="developer-search-position"> Query position: byte {error.position}.</span>}</span>
        {error.kind !== 'syntax' && <button type="button" className="text-button" onClick={restart}>{stale ? 'Restart search' : 'Retry search'}</button>}
      </> : `${data.countLowerBound?.toLocaleString() ?? results.length} ${data.nextCursor ? 'or more ' : ''}${mode === 'messages' ? 'messages' : 'sessions'} · Relevance`}
    </div>
    <div ref={list} className="session-list developer-search-results" data-session-list role="region" tabIndex={-1} aria-label="Developer search results" aria-busy={loading}>
      {!loading && !error && !results.length && <div className="empty-list"><strong>No matching {mode}</strong><p>Try another query or clear a filter.</p></div>}
      {results.map(result => {
        const messages = mode === 'messages';
        const resultKey = `${result.sessionId}:${messages ? result.entryId : 'session'}`;
        const current = String(selected) === String(result.sessionId) &&
          (!messages || (result.entryId != null && String(selectedEntryId) === String(result.entryId)));
        return <SearchResultCard key={resultKey} resultKey={resultKey} result={result} messages={messages} current={current}
          disabled={loading || Boolean(error)} onOpen={onOpen} onQuickLook={onQuickLook} onToggleStar={onToggleStar} starPending={starPending}/>;
      })}
    </div>
    <nav className="list-footer developer-search-pagination" aria-label="Developer search pages">
      <span>Page {paging.previous.length + 1}</span><div className="pagination-controls">
        <button type="button" aria-label="Previous developer results" disabled={loading || Boolean(error) || !paging.previous.length} onClick={() => changePage(current => ({ cursor: current.previous.at(-1), previous: current.previous.slice(0, -1) }))}><ChevronLeft size={14}/></button>
        <button type="button" aria-label="Next developer results" disabled={loading || Boolean(error) || !data?.nextCursor} onClick={() => changePage(current => ({ cursor: data.nextCursor, previous: [...current.previous, current.cursor] }))}><ChevronRight size={14}/></button>
      </div>
    </nav>
  </>;
}

export default function DeveloperSearch(props) {
  const [localMode, setLocalMode] = useState('sessions');
  const mode = props.mode ?? localMode;
  const key = JSON.stringify([props.query, props.filters]);
  return <SearchPage {...props} key={key} scopeKey={props.scopeKey ?? key} mode={mode} onModeChange={props.onModeChange ?? setLocalMode}/>;
}
