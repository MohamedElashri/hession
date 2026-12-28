import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from './api.js';
import { storageKey } from './brand.js';

const boot = vi.hoisted(() => ({ tree: null, native: false }));
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, createRoot: (container, ...args) => container
    ? actual.createRoot(container, ...args) : { render: tree => { boot.tree = tree; } } };
});
vi.mock('./api.js', () => ({ api: vi.fn(), hasTauriRuntime: () => boot.native }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
import './main.jsx';

const session = { id: 1, title: 'Saved session', agent: 'codex', cwd: '/fixture', tags: [] };
const idle = { running: false, phase: 'idle', errors: [] };
const complete = { running: false, phase: 'complete', errors: [] };
let saved;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  const storage = new Map([[storageKey('search-engine'), 'legacy']]);
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
  });
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  boot.native = false;
  saved = [session];
  api.mockReset();
  api.mockImplementation(async command => {
    if (['get_agents', 'get_projects', 'get_sync_checkpoints', 'get_remote_hosts'].includes(command)) return [];
    if (command === 'get_optional_features') return { continuationEnabled: false };
    if (command === 'get_stats') return { sessions: saved.length };
    if (command === 'get_facets') return { models: [], branches: [], tools: [] };
    if (command === 'search_sessions') return { sessions: saved, total: saved.length };
    if (command === 'get_session') return { session, entries: [], limit: 100, offset: 0, total: 0 };
    if (command === 'get_sync_status') return idle;
    if (['start_indexing', 'indexing_status'].includes(command)) return { phase: 'active', errors: [], roots: [], pendingSources: 0 };
    if (command === 'observed_library_revision') return { identity: 'fixture', revision: 1 };
    return {};
  });
});

test('a startup status failure can recover and the empty library waits for the scan', async () => {
  const user = userEvent.setup();
  boot.native = true;
  saved = [];
  const standard = api.getMockImplementation();
  let statusUnavailable = true;
  const scan = Promise.withResolvers();
  api.mockImplementation(async (command, args) => {
    if (command === 'get_sync_status' && statusUnavailable) throw new Error('Temporary status failure');
    if (command === 'start_sync') return scan.promise;
    return standard(command, args);
  });
  render(boot.tree);
  await screen.findByText('Checking histories', { exact: true });
  expect(screen.queryByText('No histories found')).toBeNull();
  const retry = await within(screen.getByRole('region', { name: 'Session list' })).findByRole('button', { name: 'Retry status check' });
  statusUnavailable = false;
  await user.click(retry);
  await waitFor(() => expect(api).toHaveBeenCalledWith('start_sync', { agent: '', mode: 'incremental' }));
  expect(api).toHaveBeenCalledWith('start_indexing');
  expect(screen.getByText('Checking histories', { exact: true })).toBeTruthy();
  expect(screen.queryByText('No histories found')).toBeNull();
  scan.resolve(complete);
  await screen.findByText('No histories found');
  await user.click(screen.getByRole('button', { name: 'Review history sources' }));
  expect((await screen.findByRole('tab', { name: 'History refresh' })).getAttribute('aria-selected')).toBe('true');
});

test('retry keeps the successful list for the same query and never presents it for a failed new query', async () => {
  const user = userEvent.setup();
  const standard = api.getMockImplementation();
  let unavailable = false;
  api.mockImplementation(async (command, args) => {
    if (command === 'start_sync') { unavailable = true; return complete; }
    if (command === 'search_sessions' && unavailable) throw new Error('Library read failed');
    return standard(command, args);
  });
  render(boot.tree);
  const list = within(screen.getByRole('region', { name: 'Session list' }));
  await list.findByRole('button', { name: /^Codex.*Saved session/ });
  await user.click(screen.getByRole('button', { name: 'Refresh histories' }));
  await list.findByText('Could not load sessions');
  expect(list.getByText('Showing the last successful results.')).toBeTruthy();
  expect(list.getByRole('button', { name: /^Codex.*Saved session/ })).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions' }), { target: { value: 'another query' } });
  await waitFor(() => expect(api).toHaveBeenCalledWith('search_sessions', expect.objectContaining({ q: 'another query' })));
  await list.findByText('Could not load sessions');
  expect(list.queryByRole('button', { name: /^Codex.*Saved session/ })).toBeNull();
  expect(list.queryByText('No matching sessions')).toBeNull();
  unavailable = false;
  saved = [];
  await user.click(list.getByRole('button', { name: 'Retry loading sessions' }));
  await list.findByText('No matching sessions');
});

test('a partial refresh failure stays actionable outside Sessions', async () => {
  const user = userEvent.setup();
  const standard = api.getMockImplementation();
  let started = false;
  let finish = false;
  api.mockImplementation(async (command, args) => {
    if (command === 'start_sync') { started = true; return { running: true, phase: 'mirroring' }; }
    if (command === 'get_sync_status' && started) return finish
      ? { ...complete, errors: ['host devbox: connection failed', 'fixture: read failed'] }
      : { running: true, phase: 'mirroring' };
    return standard(command, args);
  });
  render(boot.tree);
  await screen.findByRole('heading', { name: 'Saved session' });
  const sidebar = within(screen.getByRole('complementary', { name: 'Navigation' }));
  await user.click(sidebar.getByRole('button', { name: 'Refresh histories' }));
  await user.click(sidebar.getByRole('button', { name: 'Analytics' }));
  finish = true;
  await sidebar.findByText('Could not refresh SSH histories from devbox. Saved histories remain available.');
  expect(sidebar.getByText('One history source could not be read.')).toBeTruthy();
  expect(sidebar.getByRole('button', { name: 'Review history sources' })).toBeTruthy();
  await user.click(sidebar.getByRole('button', { name: 'Manage remote hosts' }));
  expect((await screen.findByRole('tab', { name: 'Remote hosts' })).getAttribute('aria-selected')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await user.click(sidebar.getByRole('button', { name: /Sessions/ }));
  expect(await within(screen.getByRole('region', { name: 'Session list' })).findByRole('button', { name: /^Codex.*Saved session/ })).toBeTruthy();
});

test('refresh errors stay visible inside history refresh settings', async () => {
  const user = userEvent.setup();
  const standard = api.getMockImplementation();
  let rejectRefresh = true;
  api.mockImplementation(async (command, args) => {
    if (command === 'start_sync') {
      if (rejectRefresh) throw new Error('Refresh could not start');
      return { ...complete, errors: ['host devbox: connection failed', 'fixture: read failed'] };
    }
    return standard(command, args);
  });
  render(boot.tree);
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await user.click(await screen.findByRole('tab', { name: 'History refresh' }));
  const history = within(screen.getByRole('tabpanel', { name: 'History refresh' }));
  await user.click(history.getByRole('button', { name: 'Refresh histories' }));
  await history.findByText('Refresh could not start');

  rejectRefresh = false;
  await user.click(history.getByRole('button', { name: 'Refresh histories' }));
  await history.findByText('One history source could not be read.');
  await user.click(history.getByRole('button', { name: 'Manage remote hosts' }));
  const remotes = within(screen.getByRole('tabpanel', { name: 'Remote hosts' }));
  expect(remotes.getByText('Could not refresh SSH histories from devbox. Saved histories remain available.')).toBeTruthy();
});

test('clicking outside history refresh options dismisses them without stealing focus', async () => {
  const user = userEvent.setup();
  render(boot.tree);
  const options = screen.getByRole('button', { name: 'History refresh options' });
  await user.click(options);
  const menu = screen.getByRole('dialog', { name: 'History refresh options' });
  await user.click(within(menu).getByRole('tab', { name: 'Full rescan' }));
  expect(options.getAttribute('aria-expanded')).toBe('true');

  const search = screen.getByRole('textbox', { name: 'Search sessions' });
  await user.click(search);
  expect(options.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('dialog', { name: 'History refresh options' })).toBeNull();
  expect(document.activeElement).toBe(search);
});
