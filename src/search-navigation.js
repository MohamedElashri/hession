// A cursor belongs to one query and its resolved filters. Keep only the
// current search in memory while its results are temporarily off screen.
export function createSearchNavigation() {
  let page = null;
  let viewport = null;
  return {
    readPage(key) { return page?.key === key ? page : null; },
    savePage(key, requestFilters, paging) { page = { key, requestFilters, paging }; },
    readViewport(key) { return viewport?.key === key ? viewport : null; },
    saveViewport(key, patch) {
      viewport = { ...(viewport?.key === key ? viewport : { key, scrollTop: 0, focusKey: null }), ...patch };
    },
    resetViewport(key) {
      if (viewport?.key === key) viewport = null;
    },
  };
}
