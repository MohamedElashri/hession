import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import AnalyticsView from './Analytics.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: vi.fn() }));

test('price overrides require explicit input and output rates and accept zero', async () => {
  api.mockImplementation(async (command, args) => {
    if (command === 'get_analytics' || command === 'get_pricing_status') return {};
    if (command === 'get_pricing_overrides') return { overrides: [] };
    if (command === 'save_pricing_override') return { overrides: [args] };
    throw new Error(`Unexpected IPC call: ${command}`);
  });
  const user = userEvent.setup();
  render(<AnalyticsView navigationState={{ activeTab: 'overrides' }}/>);
  await user.type(await screen.findByRole('textbox', { name: 'Override model id' }), 'fixture-model');
  const save = screen.getByRole('button', { name: 'Add override' });

  await user.click(save);
  expect(screen.getByText('Enter an input price of 0 or more.')).toBeTruthy();
  await user.type(screen.getByRole('spinbutton', { name: 'Override input price per million tokens' }), '0');
  await user.click(save);
  expect(screen.getByText('Enter an output price of 0 or more.')).toBeTruthy();
  expect(api.mock.calls.filter(([command]) => command === 'save_pricing_override')).toEqual([]);

  await user.type(screen.getByRole('spinbutton', { name: 'Override output price per million tokens' }), '0');
  await user.click(save);
  await waitFor(() => expect(api).toHaveBeenCalledWith('save_pricing_override', {
    provider: '', modelId: 'fixture-model', displayName: '', inPer1M: 0, outPer1M: 0, cachePer1M: 0,
  }));
});
