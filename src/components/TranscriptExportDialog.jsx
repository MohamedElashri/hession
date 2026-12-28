import { Download, LoaderCircle, X } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { transcriptFormats } from '../export.js';
import ExportSelect from './ExportSelect.jsx';

export default function TranscriptExportDialog({
  dialogRef, scope, format, busy, stopping, stopped, progress, developerSearch, total, session,
  includeStats, includeTools, includeRaw, error, onScope, onFormat, onStats, onTools, onRaw, onSave, onStop, onClose,
}) {
  const html = format === 'html';
  const filteredUnavailable = developerSearch && scope === 'filtered';
  const sessionUnavailable = scope === 'session' && !session;
  const stopButton = useRef(null);
  const saveButton = useRef(null);
  const wasBusy = useRef(false);
  useLayoutEffect(() => {
    if (busy) stopButton.current?.focus();
    else if (wasBusy.current) saveButton.current?.focus();
    wasBusy.current = busy;
  }, [busy]);

  const trapFocus = event => {
    if (event.key === 'Escape' && !busy) onClose();
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled)'));
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  return <div className="export-backdrop" onClick={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <div ref={dialogRef} className="export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-title" onKeyDown={trapFocus}>
      <div className="export-heading">
        <h2 id="export-title">Export sessions</h2>
        <button type="button" className="icon-button" aria-label="Close export" disabled={busy} onClick={onClose}><X size={17}/></button>
      </div>
      <ExportSelect label="Export scope" value={scope} disabled={busy || html} onChange={onScope} options={[
        { value: 'session', label: 'Selected session', disabled: !session },
        { value: 'filtered', label: developerSearch ? 'Filtered view (Legacy search only)' : total==null ? 'Filtered view' : `Filtered view (all ${total.toLocaleString()} matches)`, disabled: developerSearch },
        { value: 'library', label: 'Whole library' },
      ]}/>
      <ExportSelect label="Format" value={format} disabled={busy} onChange={onFormat} options={Object.entries(transcriptFormats).map(([value, item]) => ({
        value, label: `${item.label} (.${item.extension})`, disabled: value === 'html' && !session,
      }))}/>
      {html ? <>
        {session ? <p className="transcript-export-title">Exporting <strong>{session.title || 'Untitled session'}</strong></p> : <p>Select a session to export.</p>}
        <label className="export-stats"><input type="checkbox" checked={includeTools} disabled={busy || !session} onChange={event => onTools(event.target.checked)}/>Include tool commands, arguments and output</label>
        <p>HTML opens offline in a browser. Hession masks common secrets and absolute paths. Review the saved file before sharing.</p>
      </> : <>
        <label className="export-stats"><input type="checkbox" checked={includeStats} disabled={busy} onChange={event => onStats(event.target.checked)}/>Include session stats (tokens, estimated cost, duration, turns, tools)</label>
        <label className="export-stats"><input type="checkbox" checked={Boolean(includeRaw)} disabled={busy} onChange={event => onRaw(event.target.checked)}/>Include full-fidelity history</label>
        {includeRaw ? <p role="status">Full-fidelity history includes raw events, tool inputs and outputs, and may expose private context or credentials.</p>
          : <p>Sharing export uses visible conversation text and masks common secrets and absolute paths.</p>}
        {developerSearch && <p>Choose Search options &gt; Legacy search for filtered transcript exports. You can export the selected session or whole library here.</p>}
      </>}
      {error && <div role="alert" className="data-error">{error}</div>}
      {stopped && <div role="status" className="data-status">Export stopped before saving.</div>}
      {busy && <div className="export-progress-status" role="status" aria-live="polite"><LoaderCircle className="spin" size={16}/><span>{stopping ? 'Stopping export…' : progress.phase}{!stopping && progress.total > 0 ? ` · ${progress.done} / ${progress.total}` : ''}</span></div>}
      {busy && progress.total > 0 && <progress className="export-progress-bar" value={progress.done} max={progress.total} aria-label="Export progress"/>}
      <div className="export-actions">
        {busy && <button ref={stopButton} type="button" className="btn" aria-disabled={stopping} onClick={stopping ? undefined : onStop}><X size={14}/> {stopping ? 'Stopping…' : 'Stop export'}</button>}
        <button ref={saveButton} type="button" className="btn primary" disabled={busy || filteredUnavailable || sessionUnavailable} onClick={onSave}>{busy ? <LoaderCircle className="spin" size={14}/> : <Download size={14}/>} {busy ? 'Exporting…' : 'Save export'}</button>
      </div>
    </div>
  </div>;
}
