import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { api } from '../api.js';
import MessageBookmarks from './MessageBookmarks.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));

test('closing a bookmark editor restores focus to that bookmark', async () => {
  const user = userEvent.setup();
  api.mockResolvedValue({
    items: [{ key: 'first', label: 'First bookmark' }, { key: 'second', label: 'Second bookmark' }],
    nextCursor: null,
  });
  render(<MessageBookmarks onClose={vi.fn()} onOpen={vi.fn()} onSaved={vi.fn()}/>);

  await user.click(await screen.findByRole('button', { name: 'Edit bookmark Second bookmark' }));
  expect(screen.getByRole('textbox').value).toBe('Second bookmark');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));

  const edit = screen.getByRole('button', { name: 'Edit bookmark Second bookmark' });
  await waitFor(() => expect(document.activeElement).toBe(edit));
});
