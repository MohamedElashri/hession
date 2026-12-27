import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from './api.js';
import { storageKey } from './brand.js';

const boot = vi.hoisted(() => ({ tree: null }));
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, createRoot: (container, ...args) => container
    ? actual.createRoot(container, ...args) : { render: tree => { boot.tree = tree; } } };
});
vi.mock('./api.js', () => ({ api: vi.fn(), hasTauriRuntime: () => false }));
import './main.jsx';

const session = { id: 2, workspace_id: 45, agent: 'codex', title: 'Investigate errors', host: 'build-box', project: 'build-box:/work/project', tags: [] };
const project = { workspace_id: session.workspace_id, host: session.host, recorded_path: session.project, display_name: 'project', session_count: 1, local_session_count: 0 };

beforeEach(() => {
  window.history.replaceState(null, '', '/?session=2');
  const storage = new Map([[storageKey('search-engine'), 'legacy']]);
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  });
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  api.mockReset();
  api.mockImplementation(async (command, args) => {
    if (['get_agents', 'get_projects', 'get_sync_checkpoints'].includes(command)) return [];
    if (command === 'get_stats') return { sessions: 1 };
    if (command === 'get_facets') return { models: [], branches: [], tools: [] };
    if (command === 'get_sync_status') return { running: false };
    if (command === 'get_optional_features') return { continuationEnabled: false };
    if (command === 'search_sessions') return { sessions: [session], total: 1 };
    if (command === 'get_session') return {
      session, entries: [{ id: 8, role: 'user', kind: 'message', parts: [{ kind: 'text', text: 'Check the build.' }] }],
      total: 1, limit: 100, offset: 0,
    };
    if (command === 'project_files' && args.workspaceId === project.workspace_id) return { project, files: [] };
    if (command === 'project_activity') return { evidence: [] };
    if (command === 'recorded_git') return { contexts: [] };
    throw new Error(`Unexpected IPC call: ${command}`);
  });
});

test('the session action opens its exact SSH workspace and returns to the same filtered session', async () => {
  const user = userEvent.setup();
  render(boot.tree);
  await screen.findByText('Check the build.');
  fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions', exact: true }), { target: { value: 'errors' } });
  await user.click(screen.getByRole('button', { name: 'Starred', exact: true }));
  const reader = within(screen.getByRole('group', { name: 'Reading controls' }));
  await user.click(reader.getByLabelText('More session actions'));
  await user.click(reader.getByRole('button', { name: 'Files and Git for this workspace' }));
  expect(await screen.findByText('build-box:/work/project')).toBeTruthy();
  expect(new URL(window.location.href).searchParams.get('workspaceId')).toBe('45');
  expect(api.mock.calls.some(([command]) => command === 'project_catalog' || command === 'inspect_git')).toBe(false);
  expect(api).toHaveBeenCalledWith('project_files', { workspaceId: 45, page: { limit: 20, offset: 0 }, filenameFilter: null });
  await user.click(screen.getByRole('button', { name: 'Back to session' }));
  await screen.findByText('Check the build.');
  const returned = new URL(window.location.href).searchParams;
  expect(returned.get('session')).toBe('2');
  expect(returned.has('workspaceId')).toBe(false);
  expect(screen.getByRole('textbox', { name: 'Search sessions', exact: true }).value).toBe('errors');
  expect(screen.getByRole('button', { name: 'Starred', exact: true }).getAttribute('aria-pressed')).toBe('true');
});
