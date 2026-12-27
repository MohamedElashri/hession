import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api.js';
import { storageKey } from '../brand.js';
import { createCommandRegistry } from '../commands.js';
import { readRecentlyOpenedSessions, rememberOpenedSession } from '../recent-sessions.js';
import CommandPalette from './CommandPalette.jsx';
import ShortcutHelp from './ShortcutHelp.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));
beforeEach(() => {
  api.mockReset();
  api.mockResolvedValue({ sessions: [] });
  const saved = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  });
});

const nonce = id => id.toString(16).padStart(32, '0');
const readToken = (id, library = 'test-library') => `s1:${library}:1:0:${id}:${nonce(id)}:0::0:reading2:page:1:limit:100`;

function props(overrides = {}) {
  return { registry: createCommandRegistry([
    { id: 'search', title: 'Search sessions', shortcuts: ['/'], run: vi.fn() },
    { id: 'resume', title: 'Resume session', shortcuts: ['Mod+f'], disabled: () => 'Open a loaded session first.', run: vi.fn() },
  ]), context: { mac: true }, projects: [{ path: '/work/demo', display_name: 'Demo workspace' }],
  onClose: vi.fn(), onSession: vi.fn(), onProject: vi.fn(), onExecute: vi.fn(), ...overrides };
}

test('combobox supports arrow/Home/End, disabled reasons, selection, and focus restoration', async () => {
  const user = userEvent.setup();
  const previous = document.createElement('button');
  document.body.append(previous); previous.focus();
  const callbacks = props();
  const { unmount } = render(<CommandPalette {...callbacks}/>);
  const input = screen.getByRole('combobox');
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
  await user.keyboard('{ArrowDown}{Enter}');
  expect(callbacks.onExecute).not.toHaveBeenCalled();
  const disabled = screen.getByRole('option', { name: /Resume session/ });
  expect(disabled.getAttribute('aria-disabled')).toBe('true');
  expect(disabled.textContent).toContain('Open a loaded session first.');
  expect(disabled.textContent).toContain('Cmd+F');
  await user.keyboard('{End}{Enter}');
  expect(callbacks.onProject).toHaveBeenCalledWith(callbacks.projects[0]);
  await user.keyboard('{Home}{Enter}');
  expect(callbacks.onExecute).toHaveBeenCalledWith('search');
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(callbacks.onExecute).toHaveBeenCalledTimes(1);
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close command palette' }));
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(input);
  await user.keyboard('{Escape}');
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  unmount();
  expect(document.activeElement).toBe(previous);
  previous.remove();
});

test('session discovery is debounced, bounded and ignores late results', async () => {
  const user = userEvent.setup();
  let resolveOld;
  api.mockImplementation((command, args) => args.q === '' ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve({ sessions: Array.from({ length: 20 }, (_, index) => ({ id: index + 1, title: `Needle session ${index + 1}` })) }));
  const callbacks = props({ projects: [] });
  render(<CommandPalette {...callbacks}/>);
  await waitFor(() => expect(api).toHaveBeenCalled());
  await user.type(screen.getByRole('combobox'), 'Needle');
  expect(screen.getByRole('status').textContent).toContain('Searching sessions');
  await screen.findByRole('option', { name: /Needle session 1$/ });
  expect(screen.getAllByRole('option')).toHaveLength(12);
  expect(api).toHaveBeenLastCalledWith('search_sessions', { q: 'Needle', limit: '12', offset: '0', sort: 'recent' });
  resolveOld({ sessions: [{ id: 99, title: 'Outdated session' }] });
  await waitFor(() => expect(screen.queryByText('Outdated session')).toBeNull());
  await user.keyboard('{Enter}');
  expect(callbacks.onSession).toHaveBeenCalledWith(1);
});

test('empty palette prioritizes opened sessions and typed search keeps its current behavior', async () => {
  const user = userEvent.setup();
  rememberOpenedSession(2, readToken(2));
  rememberOpenedSession(10, readToken(10));
  api.mockImplementation(command => Promise.resolve({ sessions: command === 'get_recently_opened_sessions'
    ? [{ id: 10, title: 'Last opened' }, { id: 2, title: 'Opened earlier' }]
    : [{ id: 8, title: 'Matching session' }] }));
  const callbacks = props();
  render(<CommandPalette {...callbacks}/>);
  const last = await screen.findByRole('option', { name: 'Recently opened Last opened' });
  expect(screen.getAllByRole('option').slice(0, 2)).toEqual([
    last, screen.getByRole('option', { name: 'Recently opened Opened earlier' }),
  ]);
  expect(last.getAttribute('aria-selected')).toBe('true');
  await user.keyboard('{Enter}');
  expect(callbacks.onSession).toHaveBeenLastCalledWith(10);
  expect(api).toHaveBeenCalledExactlyOnceWith('get_recently_opened_sessions', { sessions: [
    { id: 10, libraryIdentity: 'test-library', nonce: nonce(10) },
    { id: 2, libraryIdentity: 'test-library', nonce: nonce(2) },
  ] });

  await user.type(screen.getByRole('combobox'), 'Matching');
  await screen.findByRole('option', { name: 'Session Matching session' });
  expect(screen.queryByRole('option', { name: /Recently opened/ })).toBeNull();
  await user.keyboard('{Enter}');
  expect(callbacks.onSession).toHaveBeenLastCalledWith(8);
});

test('an empty opened list falls back to activity while storage keeps only bounded session identities', async () => {
  for (let id = 1; id <= 13; id++) rememberOpenedSession(id, readToken(id));
  rememberOpenedSession(2, readToken(2));
  rememberOpenedSession(99, readToken(2));
  const opened = readRecentlyOpenedSessions();
  expect(opened).toHaveLength(12);
  expect(opened[0]).toEqual({ id: 2, libraryIdentity: 'test-library', nonce: nonce(2) });
  expect(opened.some(item => item.id === 1 || item.id === 99)).toBe(false);
  expect(JSON.parse(localStorage.getItem(storageKey('opened-sessions')))).toEqual(opened);
  rememberOpenedSession(101, readToken(101, 'new-library'));
  expect(readRecentlyOpenedSessions()).toEqual([{ id: 101, libraryIdentity: 'new-library', nonce: nonce(101) }]);

  api.mockImplementation(command => Promise.resolve({ sessions: command === 'get_recently_opened_sessions'
    ? [] : [{ id: 8, title: 'Recent activity' }] }));
  render(<CommandPalette {...props()}/>);
  await screen.findByRole('option', { name: 'Session Recent activity' });
  expect(screen.queryByRole('option', { name: /Recently opened/ })).toBeNull();
});

test('search failure, empty results and Linux shortcut help are explicit', async () => {
  const user = userEvent.setup();
  api.mockRejectedValue(new Error('Library unavailable'));
  const callbacks = props({ projects: [] });
  const { unmount } = render(<CommandPalette {...callbacks}/>);
  await user.type(screen.getByRole('combobox'), 'unmatched');
  await screen.findByText('Session search unavailable: Library unavailable');
  expect(screen.queryAllByRole('option')).toHaveLength(0);
  await user.clear(screen.getByRole('combobox'));
  api.mockResolvedValue({ sessions: [] });
  await user.type(screen.getByRole('combobox'), 'absent');
  await screen.findByText('No matching commands, sessions, or workspaces.');
  unmount();
  render(<ShortcutHelp {...callbacks} context={{ mac: false }}/>);
  expect(screen.getByText('Ctrl+F')).toBeTruthy();
  expect(screen.getByRole('dialog').textContent).toContain('Open a loaded session first.');
  await user.keyboard('{Escape}');
  expect(callbacks.onClose).toHaveBeenCalledOnce();
});

test.each([{ sessions: {} }, { sessions: [null] }, { sessions: [{ id: -1 }] }, { sessions: [{ id: 1, title: {} }] }])('malformed IPC response stays inside the palette error boundary: %j', async value => {
  api.mockResolvedValue(value);
  render(<CommandPalette {...props()}/>);
  await screen.findByText('Session search unavailable: Invalid session search response.');
  expect(screen.getByRole('option', { name: /Search sessions/ })).toBeTruthy();
});

test('modified editing keys and repeated activation do not run palette actions; help traps focus', async () => {
  const user = userEvent.setup();
  const callbacks = props();
  const { unmount } = render(<CommandPalette {...callbacks}/>);
  const input = screen.getByRole('combobox');
  const initial = input.getAttribute('aria-activedescendant');
  fireEvent.keyDown(input, { key: 'End', ctrlKey: true });
  fireEvent.keyDown(input, { key: 'ArrowDown', shiftKey: true });
  expect(input.getAttribute('aria-activedescendant')).toBe(initial);
  fireEvent.keyDown(input, { key: 'Enter', repeat: true });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  fireEvent.keyDown(input, { key: 'Escape', repeat: true });
  expect(callbacks.onExecute).not.toHaveBeenCalled();
  expect(callbacks.onClose).not.toHaveBeenCalled();
  await user.keyboard('{Shift>}{Tab}{/Shift}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close command palette' }));
  await user.keyboard('{Enter}');
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  expect(callbacks.onExecute).not.toHaveBeenCalled();
  unmount();
  render(<ShortcutHelp {...callbacks}/>);
  const close = screen.getByRole('button', { name: 'Close keyboard shortcuts' });
  expect(document.activeElement).toBe(close);
  await user.keyboard('{Shift>}{Tab}{/Shift}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' }));
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Escape', keyCode: 229 });
  expect(callbacks.onClose).toHaveBeenCalledOnce();
});
