import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, LoaderCircle, PlugZap } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { BRAND } from '../brand.js';
import { familyLabel } from '../labels.js';

const agentList = agents => agents.map(familyLabel).join(', ');
const when = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';

/** Configure SSH hosts whose agent sessions are mirrored and imported on sync. */
export default function RemoteHosts({ onSyncNow, syncRunning, onBusyChange, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [custom, setCustom] = useState('');
  const [tests, setTests] = useState({});
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const desktop = Boolean(window.__TAURI_INTERNALS__?.invoke);
  const visibleError = desktop ? error : 'Remote hosts are available in the desktop app.';

  const load = useCallback(() => {
    if (!desktop) return;
    return invoke('get_remote_hosts').then(value => {
      setData(value);
      setError('');
    }).catch(error => {
      setData(null);
      setError(String(error?.message || error));
    });
  }, [desktop]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (hosts, removedName) => {
    setSaving(true); onBusyChange(true); setError('');
    try {
      await invoke('set_remote_hosts', { hosts: hosts.map(({ name, enabled }) => ({ name, enabled })) });
      if (removedName) setTests(current => {
        const next = { ...current };
        delete next[removedName];
        return next;
      });
      setChanged(true);
      await load();
      await onChanged();
      return true;
    } catch (e) {
      setError(String(e?.message || e));
      return false;
    }
    finally { setSaving(false); onBusyChange(false); }
  };
  const hosts = data?.hosts || [];
  const canAdd = Boolean(data && custom.trim() && !saving);
  const add = name => {
    const trimmed = name.trim();
    if (!trimmed || hosts.some(host => host.name === trimmed)) return false;
    return save([...hosts, { name: trimmed, enabled: true }]);
  };
  const submitCustom = async event => {
    event.preventDefault();
    if (!canAdd) return;
    if (await add(custom)) setCustom(current => current === custom ? '' : current);
  };
  const toggle = name => save(hosts.map(h => h.name === name ? { ...h, enabled: !h.enabled } : h));
  const remove = name => save(hosts.filter(h => h.name !== name), name);
  const test = async name => {
    const pending = { busy: true };
    const finish = result => setTests(current => current[name] === pending ? { ...current, [name]: result } : current);
    setTests(current => ({ ...current, [name]: pending }));
    try { finish(await invoke('test_remote_host', { name })); }
    catch (error) { finish({ ok: false, error: String(error?.message || error) }); }
  };
  const testLabel = name => {
    const t = tests[name];
    if (!t) return null;
    if (t.busy) return <span className="remote-test"><LoaderCircle className="spin" size={12}/>Connecting…</span>;
    if (!t.ok) return <span className="remote-test remote-bad">{t.error}</span>;
    if (!t.rsync) return <span className="remote-test remote-bad">Connected, but rsync is not installed on the host.</span>;
    return <span className="remote-test remote-good">Connected · {t.agents.length ? agentList(t.agents) : 'no agent history found'}</span>;
  };
  const missingTools = data && (!data.tools.ssh || !data.tools.rsync);

  return <section aria-label="Remote host preferences">
    <p id="remote-description">Sessions you run on SSH hosts (including through VS Code Remote-SSH) are copied here on each sync and appear next to your local ones. {BRAND.name} connects with your own <code>ssh</code> configuration, without prompting, so hosts need key, agent, or Kerberos login. Only transcript files are copied, using <code>rsync</code>; nothing on the host is changed.</p>
    {missingTools && <p className="data-warning">Install {[!data.tools.ssh && 'ssh', !data.tools.rsync && 'rsync'].filter(Boolean).join(' and ')} on this computer to sync remote hosts.</p>}

    <h3 className="remote-heading">Your hosts</h3>
    {!data && !visibleError && <div className="data-status"><LoaderCircle className="spin" size={14}/>Loading hosts…</div>}
    {data && !hosts.length && <p className="remote-empty">No hosts yet. Add one from the suggestions below or type an SSH destination.</p>}
    <ul className="remote-list">
      {hosts.map(h => <li key={h.name}>
        <label className="data-checkbox"><input type="checkbox" checked={h.enabled} disabled={saving} onChange={() => toggle(h.name)}/><strong>{h.name}</strong></label>
        <span className="remote-meta">Last fetched {when(h.lastSync)}{h.agents.length ? ` · ${agentList(h.agents)}` : ''}</span>
        {testLabel(h.name)}
        <span className="remote-actions">
          <button type="button" className="data-button" disabled={saving || tests[h.name]?.busy} onClick={() => test(h.name)}><PlugZap size={13}/>Test</button>
          <button type="button" className="data-button data-danger" disabled={saving} onClick={() => remove(h.name)} aria-label={`Remove ${h.name}`}><Trash2 size={13}/></button>
        </span>
      </li>)}
    </ul>

    <form className="remote-add" onSubmit={submitCustom}>
      <input value={custom} onChange={event => setCustom(event.target.value)} placeholder="SSH alias or user@host" aria-label="SSH host" spellCheck={false} autoComplete="off"/>
      <button type="submit" className="data-button" disabled={!canAdd}><Plus size={14}/>Add</button>
    </form>

    {data?.suggestions?.length > 0 && <>
      <h3 className="remote-heading">Suggestions</h3>
      <div className="remote-suggestions">
        {data.suggestions.map(s => <button key={s.name} type="button" className="data-button" disabled={saving} title={s.source === 'vscode' ? 'Recently opened in VS Code Remote-SSH' : 'From ~/.ssh/config'} onClick={() => add(s.name)}>
          <Plus size={12}/>{s.name}{s.source === 'vscode' && <span className="remote-tag">VS Code</span>}
        </button>)}
      </div>
    </>}

    {visibleError && <div className="data-error" role="alert">{visibleError}</div>}
    {error && !data && desktop &&
      <button type="button" className="data-button" onClick={() => { setError(''); load(); }}>Retry loading hosts</button>}
    {changed && <div className="data-actions remote-footer">
      <button type="button" className="data-button" disabled={syncRunning || saving} onClick={onSyncNow}>Refresh histories</button>
      {syncRunning && <span className="remote-meta">A sync is running; changes apply to the next one.</span>}
    </div>}
  </section>;
}
