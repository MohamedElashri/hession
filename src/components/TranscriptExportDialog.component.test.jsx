import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import TranscriptExportDialog from './TranscriptExportDialog.jsx';

test('export progress keeps keyboard focus through start, stop, and return to idle', async () => {
  const user = userEvent.setup();
  const onStop = vi.fn();
  const props = { scope: 'library', format: 'markdown', progress: { phase: 'Preparing export' }, onStop };
  const { rerender } = render(<TranscriptExportDialog {...props}/>);

  const save = screen.getByRole('button', { name: 'Save export' });
  await user.click(save);
  rerender(<TranscriptExportDialog {...props} busy stopping={false}/>);
  const stop = screen.getByRole('button', { name: 'Stop export' });
  expect(document.activeElement).toBe(stop);
  await user.tab();
  expect(document.activeElement).toBe(stop);

  await user.keyboard('{Enter}');
  expect(onStop).toHaveBeenCalledTimes(1);
  rerender(<TranscriptExportDialog {...props} busy stopping/>);
  expect(stop.getAttribute('aria-disabled')).toBe('true');
  await user.tab();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(stop);
  expect(onStop).toHaveBeenCalledTimes(1);

  rerender(<TranscriptExportDialog {...props}/>);
  expect(document.activeElement).toBe(save);
});
