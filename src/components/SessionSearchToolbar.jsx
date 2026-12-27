import { useId, useRef, useState } from 'react';
import { Check, Ellipsis, ListFilterPlus, Menu, Search, SlidersHorizontal, Star, X } from 'lucide-react';
import useDropdown from './useDropdown.js';

export default function SessionSearchToolbar({
  query, onQueryChange, searchEngine, onSearchEngineChange, onSavedSearches, onOpenNavigation,
  starredOnly, onToggleStarred, filterCount, children,
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterToggle = useRef(null);
  const filtersId = useId();
  const optionsId = useId();
  const { open: optionsOpen, setOpen: setOptionsOpen, anchorRef } = useDropdown();

  const closeOptions = () => {
    setOptionsOpen(false);
    anchorRef.current?.querySelector('button')?.focus();
  };
  const dismissFilters = event => {
    if (event.key !== 'Escape' || event.currentTarget.querySelector('[aria-expanded="true"]')) return;
    event.stopPropagation();
    setFiltersOpen(false);
    filterToggle.current?.focus();
  };

  return <header className="toolbar">
    <div className="toolbar-row">
      <button type="button" className="icon-button mobile-menu" onClick={onOpenNavigation} aria-label="Open navigation"><Menu size={18}/></button>
      <div className="search-wrap">
        <Search size={16} aria-hidden="true"/>
        <input value={query} onChange={event => onQueryChange(event.target.value)} placeholder="Search sessions"
          aria-label="Search sessions" maxLength={4096}/>
        {query && <button type="button" className="clear-search" onClick={() => onQueryChange('')} aria-label="Clear search"><X size={14}/></button>}
        <div className="search-options" ref={anchorRef}>
          <button type="button" className="icon-button search-options-toggle" aria-label="Search options" title="Search options"
            aria-expanded={optionsOpen} aria-controls={optionsOpen ? optionsId : undefined} onClick={() => setOptionsOpen(!optionsOpen)}>
            <Ellipsis size={17} aria-hidden="true"/>
          </button>
          {optionsOpen && <div className="filter-dropdown-menu search-options-panel" id={optionsId} aria-label="Search options">
            <div className="filter-dropdown-header"><strong>Search options</strong></div>
            <div role="group" aria-label="Search engine">
              {[['developer', 'Developer search'], ['legacy', 'Legacy search']].map(([value, label]) =>
                <button type="button" className={`filter-menu-item ${searchEngine === value ? 'active' : ''}`}
                  key={value} aria-pressed={searchEngine === value} onClick={() => { onSearchEngineChange(value); closeOptions(); }}>
                  <span>{label}</span>{searchEngine === value && <Check size={14} aria-hidden="true"/>}
                </button>
              )}
            </div>
            <div className="filter-dropdown-divider"/>
            <button type="button" className="filter-menu-item search-options-saved"
              onClick={() => { closeOptions(); onSavedSearches(); }}><ListFilterPlus size={14} aria-hidden="true"/>Saved searches</button>
            <details className="search-query-syntax">
              <summary>Query syntax</summary>
              <p>Developer search uses AND between words. Use OR, &quot;quoted phrases&quot;, or -exclusions.</p>
              <p>Use agent:, project:, file:, tool:, branch:, host:, after:, before:, and has:errors. Quote field values with spaces. Dates use YYYY-MM-DD in UTC. The after filter includes the date and the before filter excludes it.</p>
              <p>C++, foo::bar, and paths keep their punctuation. Paste a PR or issue URL to find linked sessions. Groups and regular expressions are unsupported.</p>
              <p>Results rank by relevance. Session matches can span entries. Message matches require the words in one entry.</p>
            </details>
          </div>}
        </div>
      </div>
      <button type="button" className={`filter-button toolbar-starred ${starredOnly ? 'filter-has-value' : ''}`}
        onClick={onToggleStarred} aria-pressed={starredOnly} aria-label="Starred" title="Show starred sessions">
        <Star size={15} fill={starredOnly ? 'currentColor' : 'none'} aria-hidden="true"/><span>Starred</span>
      </button>
      <button type="button" className={`filter-button ${filtersOpen ? 'filter-open' : ''} ${filterCount ? 'filter-has-value' : ''}`}
        onClick={() => setFiltersOpen(!filtersOpen)} ref={filterToggle} aria-expanded={filtersOpen}
        aria-controls={filtersOpen ? filtersId : undefined}>
        <SlidersHorizontal size={15} aria-hidden="true"/><span>Filters</span>{filterCount > 0 && <b aria-hidden="true">{filterCount}</b>}
      </button>
    </div>
    {filtersOpen && <div className="session-filter-panel" id={filtersId} role="group" aria-label="Session filters" onKeyDown={dismissFilters}>
      {children}
    </div>}
  </header>;
}
