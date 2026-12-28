import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { api } from '../api.js';
import SessionSearch from './SessionSearch.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));

test('reruns the open search and resets pagination when the transcript revision changes', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  api.mockImplementation(async (_, { offset }) => ({
    total: 21,
    sessionToken: 'old-token',
    entries: [{ id: Number(offset) + 1, excerpt: offset === '0' ? 'Old match' : 'Old last match' }],
  }));

  const { rerender } = render(<SessionSearch sessionId={1} revision="before" onOpen={onOpen} onClose={onClose}/>);
  await user.type(screen.getByRole('searchbox'), 'match');
  await user.click(await screen.findByRole('button', { name: 'Next search results' }));
  await screen.findByText('Old last match');

  api.mockResolvedValue({ total: 1, sessionToken: 'new-token', entries: [{ id: 2, position: 0, excerpt: 'Updated match' }] });
  rerender(<SessionSearch sessionId={1} revision="after" onOpen={onOpen} onClose={onClose}/>);
  expect(screen.queryByText('Old last match')).toBeNull();
  expect(screen.getByRole('searchbox').value).toBe('match');
  await user.click(await screen.findByRole('button', { name: /Updated match/ }));

  expect(api).toHaveBeenLastCalledWith('search_session_entries', { id: '1', q: 'match', limit: '20', offset: '0' });
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 2, sessionToken: 'new-token' }));
});
