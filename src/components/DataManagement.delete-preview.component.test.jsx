import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, expect, test, vi } from 'vitest';
import DataManagement from './DataManagement.jsx';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

test('refreshing a delete preview requires confirming the updated selection', async () => {
  const user = userEvent.setup();
  const selection = { options: { agents: [], workspaces: [], tags: [] }, entries: 5, tools: 1,
    totalSessions: 2, databaseBytes: 1024, databasePath: '/synthetic/library.sqlite' };
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  invoke.mockResolvedValueOnce({ ...selection, sessions: 1, token: 'before' })
    .mockResolvedValueOnce({ ...selection, sessions: 2, token: 'after' });
  render(<DataManagement onChanged={vi.fn()} onBusyChange={vi.fn()}/>);

  await screen.findByText('1 matching sessions');
  await user.click(screen.getByRole('button', { name: /Delete \/ reset/ }));
  const confirmation = screen.getByRole('textbox', { name: 'Type DELETE to confirm' });
  const deleteButton = screen.getByRole('button', { name: 'Delete matching sessions' });
  await user.type(confirmation, 'DELETE');
  expect(deleteButton.disabled).toBe(false);

  await user.click(screen.getByRole('button', { name: 'Refresh data preview' }));
  await screen.findByText('2 matching sessions');
  expect(confirmation.value).toBe('');
  expect(deleteButton.disabled).toBe(true);
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['preview_saved_data', 'preview_saved_data']);
});
