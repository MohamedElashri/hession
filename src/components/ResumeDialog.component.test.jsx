import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api.js';
import ResumeDialog from './ResumeDialog.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

test('resume shows the SSH destination and warnings before exposing the exact command and terminal options', async () => {
  const command = "ssh -t buildbox 'cd /work/demo && codex resume demo'";
  const session = { id: 8, title: 'Build fixes', agent: 'codex', host: 'buildbox', project: 'buildbox:/work/demo' };
  const terminals = [
    { id: 'default', label: 'Default terminal', available: true },
    { id: 'kitty', label: 'Kitty', available: true },
  ];
  const onResume = vi.fn();
  const writeText = vi.fn().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  api.mockImplementation((method, args) => {
    if (method === 'list_terminals') return Promise.resolve({ terminals });
    if (method === 'get_resume_info' && args.terminal === 'default') return Promise.reject(new Error('Could not prepare default terminal.'));
    if (method === 'get_resume_info') return Promise.resolve({
      host: 'buildbox', cwd: '/local/home', terminal: args.terminal === 'kitty' ? 'Kitty' : 'GNOME Terminal',
      displayCommand: command, sourceExists: false, warnings: ['Could not check buildbox.'],
    });
    if (method === 'set_terminal_preference') return Promise.resolve({ ok: true });
    if (method === 'resume_session') return Promise.resolve({ ok: true, terminal: 'Kitty' });
    throw new Error(`Unexpected call to ${method}`);
  });
  render(<ResumeDialog session={session} onClose={vi.fn()} onResume={onResume}/>);
  expect(screen.getByRole('button', { name: 'Resume in terminal' }).disabled).toBe(true);
  expect(await screen.findByText('GNOME Terminal')).toBeTruthy();
  expect(screen.getByText('buildbox').parentElement.textContent).toBe('Codex on buildbox over SSH');
  expect(screen.getByText('/work/demo')).toBeTruthy();
  expect(screen.queryByText('/local/home')).toBeNull();
  expect(screen.getByText('Could not check buildbox.')).toBeTruthy();
  expect(screen.getByText('Original session file is missing. Resume may fail.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
  expect(api.mock.calls.some(([method]) => method === 'resume_session')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Options' }));
  expect(screen.getByLabelText('Resume command').textContent).toBe(command);
  fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
  expect(writeText).toHaveBeenCalledWith(command);
  expect(await screen.findByText('Copied')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Kitty' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Resume in terminal' }).disabled).toBe(false));
  expect(api).toHaveBeenCalledWith('set_terminal_preference', { terminal: 'kitty' });
  expect(api).toHaveBeenCalledWith('get_resume_info', { id: '8', terminal: 'kitty' });

  fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default terminal' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Could not prepare default terminal.');
  expect(api).not.toHaveBeenCalledWith('set_terminal_preference', { terminal: 'default' });
  expect(screen.getByRole('button', { name: 'Terminal' }).textContent).toBe('Kitty');

  fireEvent.click(screen.getByRole('button', { name: 'Resume in terminal' }));
  await waitFor(() => expect(onResume).toHaveBeenCalledWith('Kitty'));
  expect(api).toHaveBeenCalledWith('resume_session', { id: '8', terminal: 'kitty' });
});

test('resume keeps the local fallback directory and launch errors in the main confirmation', async () => {
  api.mockImplementation(method => {
    if (method === 'list_terminals') return Promise.resolve(null);
    if (method === 'get_resume_info') return Promise.resolve({ cwd: '/local/home', cwdFallback: true, displayCommand: 'codex resume demo' });
    return Promise.resolve({ ok: false, message: 'No terminal emulator found.', cwd: '/local/home' });
  });
  const onResume = vi.fn();
  render(<ResumeDialog session={{ id: 9, title: 'Build fixes', agent: 'codex', cwd: '/missing' }} onClose={vi.fn()} onResume={onResume}/>);
  expect(await screen.findByText('/local/home')).toBeTruthy();
  expect(screen.getByText('(fallback)')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Resume in terminal' }));
  expect((await screen.findByRole('alert')).textContent).toContain('No terminal emulator found.');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(onResume).not.toHaveBeenCalled();
});
