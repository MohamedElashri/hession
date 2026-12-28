import { AlertCircle, LoaderCircle, MessageSquareText, RefreshCw } from 'lucide-react';
import '../styles/library-status.css';

export function HistoryRefreshFeedback({ statusUnavailable, onRetryStatus, error, errors, cancelled, indexing, onReviewSources, onManageHosts, onDismiss }) {
  const hosts = [...new Set(errors.flatMap(value => {
    const host = /^host (.+?):\s/.exec(value)?.[1];
    return host ? [host] : [];
  }))];
  const fileErrors = errors.filter(value => !value.startsWith('host ')).length;
  const indexingErrors = indexing.available && indexing.enabled && indexing.status.errors?.length;
  return <div className="history-refresh-feedback">
    {statusUnavailable && <div>
      <p role="alert">Could not check history refresh status.</p>
      <button type="button" className="text-button" onClick={onRetryStatus}>Retry status check</button>
    </div>}
    {error && <div>
      <p role="alert">{error}</p>
      <button type="button" className="text-button" onClick={onDismiss}>Dismiss refresh error</button>
    </div>}
    {fileErrors > 0 && <div>
      <p role="status">{fileErrors === 1 ? 'One history source could not be read.' : `${fileErrors} history sources could not be read.`}</p>
      {onReviewSources && <button type="button" className="text-button" onClick={onReviewSources}>Review history sources</button>}
    </div>}
    {!fileErrors && !!indexingErrors && <div>
      <p role="status">Automatic local indexing could not read some sources.</p>
      {onReviewSources && <button type="button" className="text-button" onClick={onReviewSources}>Review history sources</button>}
    </div>}
    {hosts.length > 0 && <div>
      <p role="status">Could not refresh SSH histories from {hosts.join(', ')}. Saved histories remain available.</p>
      {onManageHosts && <button type="button" className="text-button" onClick={onManageHosts}>Manage remote hosts</button>}
    </div>}
    {cancelled && <p role="status">History refresh stopped. Completed imports are saved.</p>}
  </div>;
}

export function LibraryReadFailure({ error, hasSessions, retry, loading }) {
  return <div className={hasSessions ? 'library-read-error' : 'empty-list'} role="alert">
    <AlertCircle size={18} aria-hidden="true"/>
    <div>
      <strong>Could not load sessions</strong>
      {hasSessions && <p>Showing the last successful results.</p>}
      <p>{error}</p>
    </div>
    <button type="button" className="btn" onClick={retry} disabled={loading}>Retry loading sessions</button>
  </div>;
}

export function EmptyLibrary({ checking, filtered, canClear, attention, statusUnavailable, onRetryStatus, onClear, onRefresh, onReviewSources, onAddHost }) {
  if (checking) return <div className="empty-list" role="status">
    <div className="empty-orb"><LoaderCircle size={20} className="spin" aria-hidden="true"/></div>
    <strong>Checking histories</strong>
    <p>Sessions will appear here as they become available.</p>
  </div>;
  if (filtered) return <div className="empty-list">
    <div className="empty-orb"><MessageSquareText size={20} aria-hidden="true"/></div>
    <strong>No matching sessions</strong>
    <p>Try another search or clear a filter.</p>
    {canClear && <button type="button" className="btn" onClick={onClear}>Clear filters</button>}
  </div>;
  if (statusUnavailable) return <div className="empty-list">
    <div className="empty-orb"><AlertCircle size={20} aria-hidden="true"/></div>
    <strong>Could not check history refresh status</strong>
    <p>Retry to check for an active refresh and start automatic indexing when enabled.</p>
    <button type="button" className="btn" onClick={onRetryStatus}>Retry status check</button>
  </div>;
  return <div className="empty-list">
    <div className="empty-orb"><MessageSquareText size={20} aria-hidden="true"/></div>
    <strong>{attention ? 'History sources need attention' : 'No histories found'}</strong>
    <p>{attention ? 'Review your local sources or SSH hosts, then refresh histories again.' : 'Refresh histories to look for sessions on this computer and your configured SSH hosts.'}</p>
    <button type="button" className="btn primary" onClick={onRefresh}><RefreshCw size={14} aria-hidden="true"/>Refresh histories</button>
    <div className="empty-library-actions">
      <button type="button" className="text-button" onClick={onReviewSources}>Review history sources</button>
      <button type="button" className="text-button" onClick={onAddHost}>Add an SSH host</button>
    </div>
  </div>;
}
