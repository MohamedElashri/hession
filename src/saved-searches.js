import { storageKey } from './brand.js';

const KEY = storageKey('saved-searches-v1');
export const MAX_SAVED_SEARCHES = 50;
export const MAX_SEARCH_NAME = 80;

const text = (value, limit = 4096) => typeof value === 'string' ? value.slice(0, limit) : '';
const values = value => Array.isArray(value)
  ? Array.from(new Set(value.slice(0, 100).map(item => text(item)).filter(Boolean))) : [];

// Keep this an allowlist so reading/list layout, selection, and absolute
// relative-date cutoffs cannot silently become part of a saved search.
export function savedSearchFilters(value = {}) {
  return {
    query: text(value.query),
    engine: value.engine === 'legacy' ? 'legacy' : 'developer',
    mode: value.mode === 'messages' ? 'messages' : 'sessions',
    host: text(value.host),
    agent: text(value.agent),
    project: text(value.project),
    since: text(value.since, 40),
    branch: text(value.branch),
    models: values(value.models),
    tools: values(value.tools),
    tags: values(value.tags),
    starred: value.starred === true,
    includeSubagents: value.includeSubagents === true,
    archiveScope: ['all', 'archived'].includes(value.archiveScope) ? value.archiveScope : 'active',
    sort: ['oldest', 'longest', 'messages'].includes(value.sort) ? value.sort : 'recent',
  };
}

export function readSavedSearches() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    const ids = new Set();
    return saved.slice(0, MAX_SAVED_SEARCHES).flatMap(item => {
      if (!item || typeof item !== 'object' || !item.filters || typeof item.filters !== 'object') return [];
      const id = text(item.id, 80);
      const name = text(item.name, MAX_SEARCH_NAME).trim();
      if (!id || !name || ids.has(id)) return [];
      ids.add(id);
      return [{ id, name, filters: savedSearchFilters(item.filters) }];
    });
  } catch {
    return [];
  }
}

export function writeSavedSearches(searches) {
  localStorage.setItem(KEY, JSON.stringify(searches));
}

export function savedSearchSummary(filters) {
  const count = [filters.host, filters.agent, filters.project, filters.since, filters.branch,
    filters.starred, filters.includeSubagents, filters.archiveScope !== 'active',
    ...filters.models, ...filters.tools, ...filters.tags].filter(Boolean).length;
  const parts = [filters.query.trim(), count ? `${count} ${count === 1 ? 'filter' : 'filters'}` : 'No filters'];
  return parts.filter(Boolean).join(' · ');
}
