import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import AnalyticsView from './Analytics.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: vi.fn() }));

function Report() {
  const [navigation, setNavigation] = useState({});
  return <AnalyticsView navigationState={navigation} onNavigationChange={patch => setNavigation(value => ({ ...value, ...patch }))}/>;
}

test('a completed manual refresh keeps the date filter changed while it was running', async () => {
  let finishRefresh;
  api.mockImplementation(async (command, args) => {
    if (command === 'get_analytics') return { kpis: { estimated_cost: args.since ? 3 : 40 } };
    if (command === 'get_pricing_status') return {};
    if (command === 'get_pricing_overrides') return { overrides: [] };
    if (command === 'refresh_analytics') return new Promise(resolve => { finishRefresh = resolve; });
    throw new Error(`Unexpected IPC call: ${command}`);
  });
  const user = userEvent.setup();
  render(<Report/>);
  const costs = () => api.mock.calls.filter(([command]) => command === 'get_analytics').map(([, args]) => args.since);
  await screen.findByText('$40.00', { selector: '.kpi-value' });
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await user.click(screen.getByRole('button', { name: 'Date' }));
  await user.click(screen.getByRole('button', { name: 'Past 24 hours' }));
  await screen.findByText('$3.00', { selector: '.kpi-value' });

  await act(async () => finishRefresh({ ok: true }));
  await waitFor(() => expect(costs()).toHaveLength(3));
  expect(costs()[2]).toBeTruthy();
  expect(screen.getByText('$3.00', { selector: '.kpi-value' })).toBeTruthy();
  expect(screen.queryByText('$40.00', { selector: '.kpi-value' })).toBeNull();
});
