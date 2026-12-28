import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import AnalyticsView from './Analytics.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: vi.fn() }));

test('editing a price override preserves its provider and model key', async () => {
  const override = { provider: 'fixture-provider', modelId: 'fixture-model', inPer1M: 2, outPer1M: 5, cachePer1M: 0 };
  api.mockImplementation(async (command, args) => {
    if (command === 'get_analytics' || command === 'get_pricing_status') return {};
    if (command === 'get_pricing_overrides') return { overrides: [override] };
    if (command === 'save_pricing_override') return { overrides: [args] };
    throw new Error(`Unexpected IPC call: ${command}`);
  });
  const user = userEvent.setup();
  render(<AnalyticsView navigationState={{ activeTab: 'overrides' }}/>);
  await user.click(await screen.findByRole('button', { name: 'Edit' }));

  const provider = screen.getByRole('textbox', { name: 'Override provider (optional)' });
  const model = screen.getByRole('textbox', { name: 'Override model id' });
  expect(provider.disabled).toBe(true);
  expect(model.disabled).toBe(true);
  const inputPrice = screen.getByRole('spinbutton', { name: 'Override input price per million tokens' });
  await user.clear(inputPrice);
  await user.type(inputPrice, '7');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('save_pricing_override', expect.objectContaining({
    provider: override.provider, modelId: override.modelId, inPer1M: 7,
  })));
  await waitFor(() => expect(provider.disabled).toBe(false));
});
