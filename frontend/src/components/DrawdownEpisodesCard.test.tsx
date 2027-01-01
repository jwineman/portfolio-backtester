import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { DrawdownEpisodesCard } from './DrawdownEpisodesCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.25,
    max_drawdown_peak_date: '2022-01-01',
    max_drawdown_trough_date: '2022-02-01',
    sharpe_ratio: 0.85,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-01-01',
    end_date: '2023-06-01',
    years: 1.4,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Global Stock Market',
        description: 'VT',
        start_date: '2022-01-01',
        end_date: '2023-06-01',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics(),
      },
    ],
    series: [
      { date: '2022-01-01', benchmarks: { VT: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-02-01', benchmarks: { VT: 75 }, benchmark_dds: {}, rebalanced: false }, // -25%
      { date: '2022-04-01', benchmarks: { VT: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-06-01', benchmarks: { VT: 92 }, benchmark_dds: {}, rebalanced: false }, // -8%
      { date: '2022-08-01', benchmarks: { VT: 105 }, benchmark_dds: {}, rebalanced: false },
      { date: '2023-05-01', benchmarks: { VT: 100 }, benchmark_dds: {}, rebalanced: false }, // -4.76% unrecovered
    ],
  };
}

describe('DrawdownEpisodesCard', () => {
  it('starts collapsed, renders episodes table, filters by threshold, and toggles sorting', async () => {
    const user = userEvent.setup();
    render(<DrawdownEpisodesCard data={makeView()} hidden={{}} selectedKey="VT" />);

    const toggle = screen.getByRole('button', { name: /drawdown episodes/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('drawdown-episodes-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // Default threshold ≥ 5% shows -25% and -8% (excludes -4.76%)
    const table = screen.getByRole('table', { name: /drawdown episodes/i });
    const rows = () => within(table).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain('-25.00%');
    expect(rows()[1].textContent).toContain('-8.00%');

    // Switch to All -> shows all 3 including unrecovered -4.76%
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    expect(rows()).toHaveLength(3);
    expect(within(table).getByText('Unrecovered')).toBeInTheDocument();

    // Sort Chronological -> 2022-01-01, 2022-04-01, 2022-08-01
    await user.click(screen.getByRole('button', { name: /chronological/i }));
    expect(rows()[0].textContent).toContain('2022-01-01');
    expect(rows()[2].textContent).toContain('2022-08-01');

    // Filter ≥ 20% -> only -25%
    await user.click(screen.getByRole('button', { name: /≥ 20%/i }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('-25.00%');
  });

  it('shows empty state when series has no drawdowns', async () => {
    const user = userEvent.setup();
    const rising = makeView();
    rising.series = [
      { date: '2024-01-01', benchmarks: { VT: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-01-02', benchmarks: { VT: 102 }, benchmark_dds: {}, rebalanced: false },
    ];
    render(<DrawdownEpisodesCard data={rising} hidden={{}} selectedKey="VT" />);

    await user.click(screen.getByRole('button', { name: /drawdown episodes/i }));
    expect(screen.getByText(/no drawdown episodes found/i)).toBeInTheDocument();
  });
});
