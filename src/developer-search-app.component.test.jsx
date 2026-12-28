import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from './api.js';
const boot = vi.hoisted(() => ({ tree: null }));
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, createRoot: (container, ...args) => container ? actual.createRoot(container, ...args) : { render: tree => { boot.tree = tree; } } };
});
vi.mock('./api.js', () => ({ api: vi.fn(), hasTauriRuntime: () => false }));
import './main.jsx';
const sessions = [{ id: 1, title: 'Initial history', agent: 'codex', tags: [] }, { id: 2, title: 'Other history', agent: 'claude', tags: [] }];
const result = { sessionId: 2, entryId: 900, ordinal: 9000, position: 501, title: 'Matching passage', agent: 'claude', excerpt: 'Indexed result', highlights: [], starred: false, tags: ['review'] };
beforeEach(() => {
  window.history.replaceState(null, '', '/');
  const storage = new Map();
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) });
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = vi.fn();
  api.mockReset();
  api.mockImplementation(async (command, args) => {
    if (command === 'get_optional_features') return { continuationEnabled: false };
    if (['get_agents', 'get_projects', 'get_sync_checkpoints'].includes(command)) return [];
    if (command === 'get_stats') return { sessions: 2, entries: 1000, agents: 2, files: 0 };
    if (command === 'get_facets') return { models: [], branches: [], tools: [] };
    if (command === 'get_sync_status') return { running: false };
    if (command === 'search_sessions') return { sessions, total: 2 };
    if (command === 'developer_search') return { results: [result], countLowerBound: 1, nextCursor: null };
    if (command === 'get_session') return { session: sessions.find(session => String(session.id) === args.id),
      entries: args.id === '2' && args.page === '6' ? [{ id: 900, ordinal: 9000, kind: 'message', role: 'assistant', parts: [{ kind: 'text', text: 'Target matching passage' }], tools: [] }] : [],
      total: 1000, limit: Number(args.limit), offset: (Number(args.page) - 1) * Number(args.limit) };
    if (command === 'update_session_annotations') return { starred: args.starred, tags: [] };
    throw new Error(`Unexpected IPC: ${command}`);
  });
});

test('developer result opens its exact entry using row position rather than ordinal', async () => {
  const user = userEvent.setup(); render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.type(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), 'alpha beta');
  await user.click(await screen.findByRole('button', { name: /Matching passage.*Open matching message/ }));
  await screen.findByText('Target matching passage');
  expect(screen.getByRole('tab', { name: 'Full log' }).getAttribute('aria-selected')).toBe('true');
  expect(within(screen.getByRole('navigation', { name: 'Transcript pages' })).getByText('Page 6 of 10')).toBeTruthy();
  expect(document.getElementById('entry-900').classList.contains('search-target')).toBe(true);
  expect(api.mock.calls).toContainEqual(['get_session', { id: '2', limit: '100', page: '6' }]);
  expect(api.mock.calls.some(([command, args]) => command === 'get_session' && Number(args.page) > 6)).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Search options' }));
  await user.click(screen.getByRole('button', { name: 'Legacy search', exact: true }));
  await user.click(await screen.findByRole('button', { name: /^Codex.*Initial history/ }));
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.click(screen.getByRole('button', { name: /^Claude Code.*Other history/ }));
  await screen.findByRole('heading', { name: 'Other history' });
  expect(within(screen.getByRole('navigation', { name: 'Transcript pages' })).getByText('Page 1 of 10')).toBeTruthy();
  expect(document.getElementById('entry-900')).toBeNull();
}, 10000);

test('refreshing a search result page keeps the reader at their scroll position', async () => {
  const user = userEvent.setup();
  const handler = api.getMockImplementation();
  let refreshed = false;
  api.mockImplementation(async (command, args) => {
    if (command === 'get_device_sync_settings') {
      return { configured: true, enabled: true, deviceName: 'Fixture', relayUrl: 'https://relay.example.test',
        workspaces: [], scope: [], status: { running: false } };
    }
    if (command === 'run_device_sync') {
      refreshed = true;
      return { status: { downloaded: 1 } };
    }
    const data = await handler(command, args);
    if (command === 'get_session' && args.page === '6' && refreshed) {
      return { ...data, entries: [...data.entries, { id: 901, ordinal: 9002, role: 'assistant',
        parts: [{ kind: 'text', text: 'A newly indexed reply' }], tools: [] }] };
    }
    return data;
  });
  const scrollsToHit = () => Element.prototype.scrollIntoView.mock.contexts.filter(node => node?.id === 'entry-900');
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.type(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), 'alpha beta');
  const hit = await screen.findByRole('button', { name: /Matching passage.*Open matching message/ });
  await user.click(hit);
  await screen.findByText('Target matching passage');
  await new Promise(resolve => requestAnimationFrame(resolve));
  const scrollsOnOpen = scrollsToHit().length;
  expect(scrollsOnOpen).toBeGreaterThan(0);

  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await user.click(await screen.findByRole('tab', { name: 'Private sync' }));
  await user.click(await screen.findByRole('button', { name: 'Sync now' }));
  await screen.findByText('A newly indexed reply');
  expect(scrollsToHit()).toHaveLength(scrollsOnOpen);
  const done = screen.getByRole('button', { name: 'Done' });
  await waitFor(() => expect(done.disabled).toBe(false));
  await user.click(done);
  const refreshedHit = await screen.findByRole('button', { name: /Matching passage.*Open matching message/ });
  await waitFor(() => expect(refreshedHit.getAttribute('aria-disabled')).toBe('false'));
  await user.click(refreshedHit);
  expect(scrollsToHit()).toHaveLength(scrollsOnOpen + 1);
});

test('legacy search remains accessible and independent starred filter is retained', async () => {
  const user = userEvent.setup(); render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.click(screen.getByRole('button', { name: 'Starred', exact: true }));
  await user.type(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), 'alpha beta');
  await screen.findByText('Matching passage');
  expect(api.mock.calls.filter(([command]) => command === 'developer_search').at(-1)[1].request.filters.starred).toBe(true);
  expect(screen.queryByRole('button', { name: 'Legacy search', exact: true })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Search options' }));
  expect(screen.getByText('Query syntax')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Legacy search', exact: true }));
  await waitFor(() => expect(api.mock.calls.filter(([command]) => command === 'search_sessions').at(-1)[1]).toMatchObject({ q: 'alpha beta', starred: 'true' }));
  expect(screen.queryByRole('group', { name: 'Search result type' })).toBeNull();
}, 10000);

test('session filters can be combined from the disclosure and removed from the toolbar', async () => {
  const user = userEvent.setup();
  const handler = api.getMockImplementation();
  api.mockImplementation((command, args) => {
    if (command === 'get_agents') return [{ family: 'codex', product: 'Codex' }];
    if (command === 'get_facets') return {
      hosts: [{ value: 'devbox' }], models: [{ value: 'gpt-5' }], branches: ['main'], tools: ['Read'],
    };
    return handler(command, args);
  });
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  expect(screen.queryByRole('button', { name: 'Host', exact: true })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Filters', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Host', exact: true }));
  await user.click(screen.getByRole('button', { name: 'devbox', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Agent', exact: true }));
  await user.click(within(screen.getByRole('group', { name: 'Session filters' })).getByRole('button', { name: /^Codex/ }));
  await user.click(screen.getByRole('button', { name: 'Branch', exact: true }));
  await user.click(screen.getByRole('button', { name: 'main', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Model', exact: true }));
  await user.click(screen.getByRole('checkbox', { name: 'gpt-5' }));
  await user.click(screen.getByRole('button', { name: 'Tool', exact: true }));
  await user.click(screen.getByRole('checkbox', { name: 'Read' }));
  await waitFor(() => expect(api.mock.calls.filter(([command]) => command === 'search_sessions').at(-1)[1]).toMatchObject({
    host: 'devbox', agent: 'codex', branch: 'main', model: 'gpt-5', tool: 'Read',
  }));
  await user.click(screen.getByRole('button', { name: 'Filters', exact: true }));
  const filters = within(screen.getByLabelText('Active filters'));
  await user.click(filters.getByRole('button', { name: 'Remove filter gpt-5' }));
  await waitFor(() => expect(api.mock.calls.filter(([command]) => command === 'search_sessions').at(-1)[1]).toMatchObject({
    host: 'devbox', agent: 'codex', branch: 'main', model: '', tool: 'Read',
  }));
  await user.click(filters.getByRole('button', { name: 'Clear all' }));
  await waitFor(() => expect(api.mock.calls.filter(([command]) => command === 'search_sessions').at(-1)[1]).toMatchObject({
    host: '', agent: '', branch: '', model: '', tool: '',
  }));
  expect(screen.queryByLabelText('Active filters')).toBeNull();
}, 10000);

test('developer search preserves annotation actions and prevents mismatched legacy filtered exports', async () => {
  const user = userEvent.setup(); render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.type(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), 'alpha beta');
  await user.click(await screen.findByRole('button', { name: 'Star Matching passage' }));
  expect(api.mock.calls).toContainEqual(['update_session_annotations', { id: 2, starred: true }]);
  await user.click(screen.getByLabelText('More session actions'));
  await user.click(screen.getByRole('button', { name: 'Export this session' }));
  expect(screen.getByText(/Choose Search options > Legacy search for filtered transcript exports/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Export scope' }));
  const filtered = screen.getByRole('menuitemradio', { name: 'Filtered view (Legacy search only)' }); expect(filtered.disabled).toBe(true);
}, 10000);

test('switching back from HTML restores the previously selected export scope', async () => {
  const user = userEvent.setup();
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.click(screen.getByRole('button', { name: 'Export sessions' }));
  const scope = screen.getByRole('button', { name: 'Export scope' });
  const format = screen.getByRole('button', { name: 'Format' });

  await user.click(scope);
  await user.click(screen.getByRole('menuitemradio', { name: 'Whole library' }));
  await user.click(format);
  await user.click(screen.getByRole('menuitemradio', { name: 'Offline HTML (.html)' }));
  expect(scope.disabled).toBe(true);
  expect(scope.textContent).toBe('Selected session');

  await user.click(format);
  await user.click(screen.getByRole('menuitemradio', { name: 'Markdown (.md)' }));
  expect(scope.disabled).toBe(false);
  expect(scope.textContent).toBe('Whole library');
});

test('opening the second message match preserves its selection, page, scroll and focus across Files and Git', async () => {
  const user = userEvent.setup();
  const handler = api.getMockImplementation();
  const hits = [
    { ...result, entryId: 899, position: 500, excerptSource: 'user', excerpt: 'First query match' },
    { ...result, excerptSource: 'agent', excerpt: 'Second query match' },
    { ...result, entryId: 901, position: 502, excerptSource: 'toolOutput', excerpt: 'Third query match' },
  ];
  const project = { workspace_id: 45, display_name: 'Build tools', recorded_path: 'build-box:/work/build', host: 'build-box',
    session_count: 1, local_session_count: 0 };
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function () {
    return this.matches('[data-session-list]') ? [new DOMRect(0, 0, 320, 180)] : [];
  });
  api.mockImplementation(async (command, args) => {
    if (command === 'developer_search') {
      return args.request.cursor
        ? { results: hits, countLowerBound: 3, nextCursor: null }
        : { results: [{ ...hits[0], entryId: 15, position: 14, excerpt: 'Another result on page one' }], countLowerBound: 4, nextCursor: 'second-page' };
    }
    if (command === 'project_files') return { project, files: [] };
    if (command === 'project_activity') return { evidence: [] };
    if (command === 'recorded_git') return { contexts: [] };
    const data = await handler(command, args);
    if (command === 'get_session' && args.id === '2') return { ...data, session: { ...data.session, workspace_id: project.workspace_id } };
    return data;
  });
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.type(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), 'query match');
  await user.click(screen.getByRole('button', { name: 'Messages', exact: true }));
  await screen.findByText('Another result on page one');
  const pages = () => within(screen.getByRole('navigation', { name: 'Developer search pages' }));
  const results = () => within(screen.getByRole('region', { name: 'Developer search results' }));
  await user.click(pages().getByRole('button', { name: 'Next developer results' }));
  const second = await results().findByRole('button', { name: /^Agent Second query match/ });
  await user.click(second);
  await waitFor(() => expect(document.getElementById('entry-900')?.classList.contains('search-target')).toBe(true));
  expect(second.getAttribute('aria-current')).toBe('true');
  expect(results().getByRole('button', { name: /^You First query match/ }).hasAttribute('aria-current')).toBe(false);
  expect(results().getByRole('button', { name: /^Tool output Third query match/ }).hasAttribute('aria-current')).toBe(false);
  screen.getByRole('region', { name: 'Developer search results' }).scrollTop = 137;

  await user.click(screen.getByLabelText('More session actions'));
  await user.click(screen.getByRole('button', { name: 'Files and Git for this workspace' }));
  await screen.findByRole('heading', { name: project.display_name });
  await user.click(screen.getByRole('button', { name: 'Back to session' }));
  const restored = await results().findByRole('button', { name: /^Agent Second query match/ });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute('aria-current')).toBe('true');
  expect(pages().getByText('Page 2')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Developer search results' }).scrollTop).toBe(137);
  expect(api.mock.calls.filter(([command]) => command === 'developer_search').at(-1)[1].request.cursor).toBe('second-page');
}, 15000);

test('the empty palette prioritizes the session explicitly opened in the reader', async () => {
  const user = userEvent.setup();
  const handler = api.getMockImplementation();
  const nonce = 'b'.repeat(32);
  api.mockImplementation(async (command, args) => {
    if (command === 'get_recently_opened_sessions') {
      return { sessions: args.sessions.map(({ id }) => sessions.find(session => session.id === id)) };
    }
    const data = await handler(command, args);
    return command === 'get_session'
      ? { ...data, readToken: `s1:fixture-library:1:0:${args.id}:${nonce}:1::0:reading2:page:1` }
      : data;
  });
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Initial history' });
  await user.click(screen.getByRole('button', { name: /^Claude Code.*Other history/ }));
  await screen.findByRole('heading', { name: 'Other history' });
  await user.click(screen.getByRole('button', { name: 'Open command palette' }));
  const palette = within(screen.getByRole('dialog', { name: 'Command palette' }));
  const opened = await palette.findByRole('option', { name: /Recently opened Other history/ });
  expect(palette.getAllByRole('option')[0]).toBe(opened);
  expect(api).toHaveBeenCalledWith('get_recently_opened_sessions', { sessions: [{ id: 2, libraryIdentity: 'fixture-library', nonce }] });
});
