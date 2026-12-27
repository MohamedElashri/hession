import { useEffect, useId, useState } from 'react';
import { Check, ChevronRight, CircleHelp, Copy, LoaderCircle, Terminal, X } from 'lucide-react';
import { api } from '../api.js';
import { familyLabel } from '../labels.js';
import ExportSelect from './ExportSelect.jsx';
import useModalDialog from './useModalDialog.js';
import '../styles/resume.css';

export default function ResumeDialog({ session, onClose, onResume }) {
  const dialog = useModalDialog();
  const titleId = useId();
  const optionsId = useId();
  const id = String(session.id);
  const [info, setInfo] = useState(null);
  const [terminals, setTerminals] = useState([]);
  const [terminal, setTerminal] = useState('default');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [optionsOpen, setOptionsOpen] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([api('list_terminals').catch(() => null), api('get_resume_info', { id })])
      .then(([choices, preparation]) => {
        if (!active) return;
        setTerminals(choices?.terminals || []);
        setTerminal(choices?.saved || preparation?.terminalPreference || 'default');
        setInfo(preparation);
      })
      .catch(error => { if (active) setError(error.message || 'Could not prepare resume command.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id]);

  const changeTerminal = async value => {
    if (!value || value === terminal || working) return;
    setWorking(true);
    setError('');
    setCopyStatus('');
    try {
      const preparation = await api('get_resume_info', { id, terminal: value });
      setInfo(preparation);
      setTerminal(value);
      try { await api('set_terminal_preference', { terminal: value }); }
      catch (error) { setError(error.message || 'Could not save terminal preference.'); }
    } catch (error) {
      setError(error.message || 'Could not prepare resume command.');
    } finally { setWorking(false); }
  };

  const resume = async () => {
    if (!info || working) return;
    setWorking(true);
    setError('');
    setCopyStatus('');
    try {
      const result = await api('resume_session', { id, terminal });
      if (result?.ok) onResume(result.terminal);
      else {
        if (result && typeof result === 'object') setInfo(current => ({
          ...current, ...result,
          warnings: [...new Set([...(current.warnings || []), ...(result.warnings || [])])],
        }));
        setError(result?.message || 'Could not launch the session.');
      }
    } catch (error) { setError(error.message || 'Could not launch the session.'); }
    finally { setWorking(false); }
  };

  const command = info?.displayCommand || info?.display_command || '';
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyStatus('Copied');
    } catch { setCopyStatus('Could not access the clipboard.'); }
  };
  const busy = loading || working;
  const host = info?.host || session.host;
  const project = session.project?.trim();
  const hostPrefix = `${host}:`;
  const remoteProject = project?.startsWith(hostPrefix) ? project.slice(hostPrefix.length) : project;
  // The backend reports the local terminal's cwd for SSH sessions. The remote
  // command starts in the recorded cwd, the recorded project, or the host's home.
  const directory = host
    ? session.cwd?.trim() || remoteProject || 'Home directory'
    : info?.cwd;
  const warnings = info?.warnings || [];
  const hasOptions = terminals.length > 0 || Boolean(command);

  return <dialog ref={dialog} className="data-dialog resume-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!working) onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget || working) return;
      const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
    }}>
    <div className="export-heading">
      <h2 id={titleId}>Resume session</h2>
      <button type="button" className="icon-button" aria-label="Close resume" autoFocus disabled={working} onClick={onClose}><X size={17}/></button>
    </div>
    <p className="resume-session">{session.title || 'Untitled session'}</p>
    <dl className="resume-destination">
      <dt>Destination</dt>
      <dd>{session.product || familyLabel(session.agent)} on {host ? <><strong>{host}</strong> over SSH</> : 'this computer'}</dd>
      {directory && <><dt>Working directory</dt><dd><code>{directory}</code>{info?.cwdFallback && ' (fallback)'}</dd></>}
      {info?.terminal && <><dt>Terminal</dt><dd>{info.terminal}</dd></>}
    </dl>
    {loading && <div className="export-progress-status" role="status"><LoaderCircle className="spin" size={16}/>Preparing resume command...</div>}
    {info?.cliFound === false && (!host || !warnings.includes('`ssh` was not found on this computer.')) &&
      <p className="resume-warning">{host ? 'SSH was not found on this computer.' : 'Agent CLI not found. Open Options to copy the command.'}</p>}
    {info?.sourceExists === false && !warnings.some(warning => warning.startsWith('Original session file is missing')) &&
      <p className="resume-warning">Original session file is missing. Resume may fail.</p>}
    {warnings.map(warning => <p key={warning} className="resume-warning">{warning}</p>)}
    {error && <div className="error-strip" role="alert">
      <CircleHelp size={15}/><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="Dismiss resume error"><X size={14}/></button>
    </div>}
    <div className="export-actions resume-actions">
      {hasOptions && <button type="button" className="resume-options-toggle" aria-expanded={optionsOpen} aria-controls={optionsId} onClick={() => setOptionsOpen(open => !open)}>
        <ChevronRight size={14}/>Options
      </button>}
      {hasOptions && <div id={optionsId} className="resume-options-panel" hidden={!optionsOpen}>
        {terminals.length > 0 && <ExportSelect label="Terminal" value={terminal} disabled={busy} onChange={changeTerminal}
          options={terminals.map(choice => ({ value: choice.id, label: choice.available ? choice.label : `${choice.label} (unavailable)`, disabled: !choice.available }))}/>}
        {command && <>
          <pre className="resume-command" aria-label="Resume command">{command}</pre>
          <div className="resume-copy">
            <button type="button" className="btn" disabled={busy} onClick={copyCommand}>
              {copyStatus === 'Copied' ? <Check size={14}/> : <Copy size={14}/>}Copy command
            </button>
            <span role="status">{copyStatus}</span>
          </div>
        </>}
      </div>}
      <button type="button" className="btn primary resume-confirm" disabled={busy || !info} onClick={resume}>
        {busy ? <LoaderCircle className="spin" size={14}/> : <Terminal size={14}/>}
        {working ? 'Working...' : 'Resume in terminal'}
      </button>
    </div>
  </dialog>;
}
