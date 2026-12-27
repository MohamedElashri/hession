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
