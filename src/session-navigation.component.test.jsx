import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const sessions = [
  { id: 1, title: 'Regular project session', agent: 'codex', project: '/project', branch: 'feature/UI', tags: [] },
  { id: 2, title: 'Related Claude session', agent: 'claude', project: '/project', branch: 'feature/UI', tags: [] },
];

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  const storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  });
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = vi.fn();
  api.mockReset();
  api.mockImplementation(async (command, args) => {
    if (command === 'get_optional_features') return { continuationEnabled: false };
    if (['get_agents', 'get_projects', 'get_sync_checkpoints'].includes(command)) return [];
    if (command === 'get_stats') return { sessions: 2 };
    if (command === 'get_facets') return { models: [], branches: [], tools: [] };
    if (command === 'get_sync_status') return { running: false };
    if (command === 'search_sessions') return { sessions, total: 2 };
    if (command === 'developer_search') return {
      results: [{ sessionId: 2, entryId: 3, position: 0, title: 'Indexed match', agent: 'claude', excerpt: 'Found text' }],
      countLowerBound: 1, nextCursor: args.request.cursor == null ? 'cursor-next' : null,
    };
    if (command === 'get_session') return {
      session: sessions.find(session => String(session.id) === args.id), entries: [],
      total: 0, limit: 100, offset: 0,
    };
    if (command === 'get_session_quick_look') return {
      title: 'Related Claude session', firstPrompt: { text: '<img src="diagram.png" alt="Example">', truncated: false },
      latestReply: { text: 'Partial latest reply', truncated: true },
    };
    if (command === 'get_branch_sessions') return { branch: 'feature/UI', sessions: [sessions[1]], hasMore: false };
    return null;
  });
});

test('saved searches restore filters, result type, and first page from the palette after remount', async () => {
  const mount = render(boot.tree);
  const search = screen.getByRole('textbox', { name: 'Search sessions', exact: true });
  fireEvent.change(search, { target: { value: 'build errors' } });
  fireEvent.click(screen.getByRole('button', { name: 'Starred', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Messages', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Search options' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved searches', exact: true }));
  const dialog = screen.getByRole('dialog', { name: 'Saved searches' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save current search' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'My build review' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save search', exact: true }));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  mount.unmount();
  render(boot.tree);

  fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
  const palette = screen.getByRole('dialog', { name: 'Command palette' });
  const command = within(palette).getByRole('combobox');
  fireEvent.change(command, { target: { value: 'My build review' } });
  fireEvent.keyDown(command, { key: 'Enter' });
  await screen.findByText('Indexed match');
  expect(screen.getByRole('textbox', { name: 'Search sessions', exact: true }).value).toBe('build errors');
  expect(screen.getByRole('button', { name: 'Messages', exact: true }).getAttribute('aria-pressed')).toBe('true');
  expect(api.mock.calls.filter(([name]) => name === 'developer_search').at(-1)[1].request).toMatchObject({
    query: 'build errors', mode: 'messages', filters: { starred: true }, cursor: null,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Next developer results' }));
  await waitFor(() => expect(api.mock.calls.filter(([name]) => name === 'developer_search').at(-1)[1].request.cursor).toBe('cursor-next'));
  fireEvent.click(screen.getByRole('button', { name: 'Search options' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved searches', exact: true }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^My build review/ }));
  await waitFor(() => expect(api.mock.calls.filter(([name]) => name === 'developer_search').at(-1)[1].request.cursor).toBeNull());
}, 30_000);

test('Quick Look does not select a session and branch navigation uses the open session', async () => {
  const user = userEvent.setup();
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Regular project session' });
  const card = screen.getByRole('button', { name: /^Claude Code.*Related Claude session/ });
  card.focus();
  await user.keyboard(' ');
  const quickLook = screen.getByRole('dialog', { name: 'Quick Look' });
  await within(quickLook).findByText('Partial latest reply');
  expect(within(quickLook).getByText('<img src="diagram.png" alt="Example">')).toBeTruthy();
  expect(quickLook.querySelector('img')).toBeNull();
  expect(within(quickLook).getByText('Preview shortened.')).toBeTruthy();
  expect(api.mock.calls).not.toContainEqual(['get_session', expect.objectContaining({ id: '2' })]);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(card));
  const branch = screen.getByRole('button', { name: 'Other sessions on this branch' });
  await user.click(branch);
  const related = screen.getByRole('dialog', { name: 'Other sessions on this branch' });
  await user.click(await within(related).findByRole('button', { name: /Related Claude session/ }));
  await screen.findByRole('heading', { name: 'Related Claude session' });
  expect(api.mock.calls).toContainEqual(['get_branch_sessions', { id: '1', includeSubagents: false }]);
});

test('Catch up reads bounded excerpts on demand and jumps to both source messages by row position', async () => {
  const user = userEvent.setup();
  const fallback = api.getMockImplementation();
  const first = { id: 8, ordinal: 3, kind: 'message', role: 'user', parts: [{ kind: 'text', text: sessions[0].title }] };
  const reply = 'Checked with `make test`.';
  const latest = { id: 901, ordinal: 9021, kind: 'message', role: 'assistant', parts: [{ kind: 'text', text: reply }] };
  const sessionToken = 'b1:1:2:3:4:5:6';
  api.mockImplementation((command, args) => {
    if (command === 'get_session_quick_look') return Promise.resolve({
      title: sessions[0].title,
      firstPrompt: { text: sessions[0].title, truncated: false, entryId: first.id, position: 0, sessionToken },
      latestReply: { text: reply, truncated: true, entryId: latest.id, position: 202, sessionToken },
    });
    if (command === 'get_session' && args.id === '1') {
      const offset = (Number(args.page) - 1) * 100;
      return Promise.resolve({
        session: sessions[0], total: 203, limit: 100, offset,
        readToken: `s1:1:2:3:4:5:6:reading2:${offset}`,
        entries: args.page === '3' ? [{ id: 899, role: 'event' }, { id: 900, role: 'event' }, latest] : [first],
      });
    }
    return fallback(command, args);
  });
  render(boot.tree);
  await screen.findByRole('heading', { name: sessions[0].title });
  expect(api.mock.calls.some(([command]) => command === 'get_session_quick_look')).toBe(false);
  const transcriptControls = within(screen.getByRole('group', { name: 'Transcript controls' }));
  await user.click(transcriptControls.getByRole('button', { name: 'Catch up', exact: true }));
  const dialog = within(screen.getByRole('dialog', { name: 'Catch up' }));
  await dialog.findByText(sessions[0].title);
  expect(dialog.getAllByText(sessions[0].title)).toHaveLength(1);
  expect(dialog.getByText('make test').tagName).toBe('CODE');
  expect(dialog.getByText('Preview shortened.')).toBeTruthy();
  expect(dialog.getByRole('button', { name: 'Open first prompt in Full log' })).toBeTruthy();
  expect(api.mock.calls).toContainEqual(['get_session_quick_look', { id: '1' }]);
  expect(api.mock.calls.filter(([command]) => command === 'get_session')).toHaveLength(1);

  await user.click(dialog.getByRole('button', { name: 'Open latest agent reply in Full log' }));
  await waitFor(() => expect(document.getElementById('entry-901')?.classList.contains('search-target')).toBe(true));
  expect(api.mock.calls).toContainEqual(['get_session', { id: '1', page: '3', limit: '100' }]);
  expect(screen.queryByRole('dialog', { name: 'Catch up' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Full log' }).getAttribute('aria-selected')).toBe('true');

  await user.click(screen.getByLabelText('More session actions'));
  const readingControls = within(screen.getByRole('group', { name: 'Reading controls' }));
  await user.click(readingControls.getByRole('button', { name: 'Catch up', exact: true }));
  const reopened = within(screen.getByRole('dialog', { name: 'Catch up' }));
  await user.click(await reopened.findByRole('button', { name: 'Open first prompt in Full log' }));
  await waitFor(() => expect(document.getElementById('entry-8')?.classList.contains('search-target')).toBe(true));
  expect(api.mock.calls.filter(([command]) => command === 'get_session').at(-1)).toEqual([
    'get_session', { id: '1', page: '1', limit: '100' },
  ]);

  await user.click(screen.getByRole('button', { name: /^Claude Code.*Related Claude session/ }));
  await screen.findByRole('heading', { name: sessions[1].title });
  expect(screen.getByRole('tab', { name: 'Conversation' }).getAttribute('aria-selected')).toBe('true');
});

test('returning to a long transcript restores its last visible message and falls back when it is replaced', async () => {
  const user = userEvent.setup();
  const fallback = api.getMockImplementation();
  const message = (id, text) => ({ id, ordinal: id, kind: 'message', role: 'user', parts: [{ kind: 'text', text }] });
  let rewritten = false;
  api.mockImplementation((command, args) => {
    if (command !== 'get_session' || args.id !== '1') return fallback(command, args);
    const later = args.page === '2';
    const entries = later
      ? [message(101, 'First message on page two'), rewritten ? message(900, 'Replacement message') : message(105, 'Where I left off')]
      : [message(1, 'The opening message')];
    return Promise.resolve({
      session: sessions[0], entries, total: 102, limit: 100, offset: later ? 100 : 0,
      readToken: `s1:fixture:1:0:1:session-one:${rewritten ? 2 : 1}:reading2:${args.page}`,
    });
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    if (this.matches('.transcript-scroll')) return new DOMRect(0, 100, 600, 200);
    if (this.hasAttribute('data-reading-entry')) {
      const scroller = this.closest('.transcript-scroll');
      const index = [...scroller.querySelectorAll('[data-reading-entry]')].indexOf(this);
      return new DOMRect(0, 120 + index * 160 - scroller.scrollTop, 580, 120);
    }
    return new DOMRect();
  });

  const mounted = render(boot.tree);
  await screen.findByText('The opening message');
  await user.click(screen.getByRole('button', { name: 'Next transcript page' }));
  await screen.findByText('Where I left off');
  screen.getByRole('region', { name: 'Transcript' }).scrollTop = 190;
  await user.click(screen.getByRole('button', { name: /^Claude Code.*Related Claude session/ }));
  await screen.findByRole('heading', { name: sessions[1].title });
  await user.click(screen.getByRole('button', { name: /^Codex.*Regular project session/ }));
  await screen.findByText('Where I left off');
  expect(screen.getByRole('region', { name: 'Transcript' }).scrollTop).toBe(190);

  fireEvent(window, new Event('pagehide'));
  mounted.unmount();
  render(boot.tree);
  await screen.findByText('Where I left off');
  expect(screen.getByRole('region', { name: 'Transcript' }).scrollTop).toBe(190);

  await user.click(screen.getByRole('button', { name: /^Claude Code.*Related Claude session/ }));
  await screen.findByRole('heading', { name: sessions[1].title });
  rewritten = true;
  await user.click(screen.getByRole('button', { name: /^Codex.*Regular project session/ }));
  await screen.findByText('Replacement message');
  expect(screen.getByRole('region', { name: 'Transcript' }).scrollTop).toBe(0);
});

test('Session details opens as a dialog and its work link search opens the original URL in search', async () => {
  const user = userEvent.setup();
  const fallback = api.getMockImplementation();
  const link = 'https://github.com/example/project/pull/42';
  api.mockImplementation((command, args) => command === 'get_session_review'
    ? Promise.resolve({ note: 'Follow up with the reviewer.', links: [link], archived: false, token: 'review-1' })
    : fallback(command, args));
  render(boot.tree);
  await screen.findByRole('heading', { name: sessions[0].title });
  const more = screen.getByLabelText('More session actions');
  await user.click(more);
  await user.click(screen.getByRole('button', { name: 'Session details' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Session details' }));
  await dialog.findByText('Follow up with the reviewer.');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Session details' })).toBeNull();
  expect(document.activeElement).toBe(more);

  await user.click(more);
  await user.click(screen.getByRole('button', { name: 'Session details' }));
  const reopened = within(screen.getByRole('dialog', { name: 'Session details' }));
  await user.click(await reopened.findByRole('button', { name: /Find sessions linked/ }));
  expect(screen.queryByRole('dialog', { name: 'Session details' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Search sessions', exact: true }).value).toBe(link);
});
