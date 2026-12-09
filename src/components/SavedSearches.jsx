import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { MAX_SAVED_SEARCHES, MAX_SEARCH_NAME, savedSearchSummary } from '../saved-searches.js';
import SessionNavigationDialog from './SessionNavigationDialog.jsx';

export default function SavedSearches({ searches, current, onChange, onRun, onClose }) {
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState('');
  const [replaceFilters, setReplaceFilters] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);
  const saveButton = useRef(null);
  const editingRef = useRef(false);
  const original = searches.find(search => search.id === editing);

  useLayoutEffect(() => {
    if (editing) input.current?.focus();
    else if (editingRef.current) saveButton.current?.focus();
    editingRef.current = Boolean(editing);
  }, [editing]);

  const edit = search => {
    setEditing(search?.id || 'new');
    setName(search?.name || '');
    setReplaceFilters(false);
    setError('');
  };
  const finishEdit = () => {
    setEditing(null);
    setError('');
  };
  const save = event => {
    event.preventDefault();
    const label = name.trim();
    if (!label) {
      setError('Enter a name for this search.');
      return;
    }
    if (searches.some(search => search.id !== editing && search.name.toLowerCase() === label.toLowerCase())) {
      setError('A saved search already has that name.');
      return;
    }
    const row = { id: original?.id || Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join(''), name: label,
      filters: original && !replaceFilters ? original.filters : current };
    const next = original ? searches.map(search => search.id === editing ? row : search) : [...searches, row];
    if (onChange(next)) finishEdit();
    else setError('Could not save your changes on this device.');
  };
  const remove = id => {
    if (!onChange(searches.filter(search => search.id !== id))) {
      setError('Could not remove the saved search.');
      return;
    }
    finishEdit();
  };

  return <SessionNavigationDialog title="Saved searches" onClose={onClose}>
    {searches.length ? <ul className="session-navigation-list">
      {searches.map(search => <li key={search.id} className="saved-search-row">
        <button type="button" className="saved-search-run" onClick={() => onRun(search)}>
          <strong>{search.name}</strong><small>{savedSearchSummary(search.filters)}</small><ArrowRight size={14}/>
        </button>
        <button type="button" className="icon-button" title="Edit saved search" aria-label={`Edit ${search.name}`} onClick={() => edit(search)}><Pencil size={14}/></button>
      </li>)}
    </ul> : <p className="session-navigation-meta">Save the current query and filters to run them again here or from the command palette.</p>}

    {editing && <form className="saved-search-form" onSubmit={save}>
      <label htmlFor="saved-search-name">Name</label>
      <input id="saved-search-name" ref={input} value={name} maxLength={MAX_SEARCH_NAME} onChange={event => setName(event.target.value)} />
      {original && <label className="saved-search-replace">
        <input type="checkbox" checked={replaceFilters} onChange={event => setReplaceFilters(event.target.checked)}/> Use current query and filters
      </label>}
      <p className="session-navigation-meta">{savedSearchSummary(original && !replaceFilters ? original.filters : current)}</p>
      <div className="session-navigation-actions">
        {original && <button type="button" className="btn saved-search-delete" onClick={() => remove(original.id)}><Trash2 size={14}/>Remove saved search</button>}
        <button type="button" className="btn" onClick={finishEdit}>Cancel</button>
        <button type="submit" className="btn primary">Save search</button>
      </div>
    </form>}
    {error && <p className="data-error" role="alert">{error}</p>}
    {!editing && <div className="session-navigation-actions">
      <button ref={saveButton} type="button" className="btn primary" disabled={searches.length >= MAX_SAVED_SEARCHES} onClick={() => edit(null)}><Plus size={14}/>Save current search</button>
      {searches.length >= MAX_SAVED_SEARCHES && <p className="session-navigation-meta">Remove a saved search to make space for another.</p>}
    </div>}
  </SessionNavigationDialog>;
}
