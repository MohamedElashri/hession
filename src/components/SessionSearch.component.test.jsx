import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { api } from '../api.js';
import SessionSearch from './SessionSearch.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));

test('search pagination keeps keyboard focus through loading and on the last page', async () => {
  const user = userEvent.setup();
  let resolveLastPage;
  api.mockImplementation((_, { offset }) => offset === '0'
    ? Promise.resolve({ total: 21, entries: [{ id: 1, excerpt: 'First match' }] })
    : new Promise(resolve => { resolveLastPage = resolve; }));

  render(<SessionSearch sessionId={1} onOpen={vi.fn()} onClose={vi.fn()}/>);
  await user.type(screen.getByRole('searchbox'), 'match');
  const next = await screen.findByRole('button', { name: 'Next search results' });
  next.focus();
  await user.keyboard('{Enter}');

  await waitFor(() => expect(resolveLastPage).toBeTypeOf('function'));
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute('aria-disabled')).toBe('true');
  await user.keyboard('{Enter}');
  expect(api).toHaveBeenCalledTimes(2);

  resolveLastPage({ total: 21, entries: [{ id: 21, excerpt: 'Last match' }] });
  await screen.findByText('Last match');
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('button', { name: 'Previous search results' }).getAttribute('aria-disabled')).toBe('false');
});
