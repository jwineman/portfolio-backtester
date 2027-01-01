import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { AnnualReturnsChart } from './AnnualReturnsChart';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2024-01-02',
    max_drawdown_trough_date: '2024-06-04',
    sharpe_ratio: 0.85,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-01-03',
    end_date: '2024-12-31',
    years: 3,
    initial_capital: 10000,
    risk_free_rate_pct: 4.36,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Sharper & Calmer',
        description: 'Custom',
        color: '#10b981',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.55,
        metrics: makeMetrics(),
        allocations: [],
        rebalance_count: 0,
        rebalance_events: [],
      },
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Global Stock Market',
        description: 'VT',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'SPY',
        label: 'S&P 500',
        description: 'SPY',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.09,
        metrics: makeMetrics(),
      },
    ],
    series: [
      {
        date: '2022-01-03',
        benchmarks: { 'bt-1': 10000, VT: 10000, SPY: 10000 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
      },
      {
        date: '2022-12-30',
        benchmarks: { 'bt-1': 9400, VT: 8200, SPY: 8190 },
        benchmark_dds: { 'bt-1': -0.06, VT: -0.18, SPY: -0.181 },
        rebalanced: false,
      },
      {
        date: '2023-12-29',
        benchmarks: { 'bt-1': 11000, VT: 10000, SPY: 10300 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
      },
      {
        date: '2024-12-31',
        benchmarks: { 'bt-1': 12500, VT: 11700, SPY: 12800 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
      },
    ],
  };
}

describe('AnnualReturnsChart', () => {
  it('starts collapsed by default and toggles open/closed when clicked', async () => {
    const user = userEvent.setup();
    render(<AnnualReturnsChart data={makeView()} hidden={{ SPY: true }} />);

    const toggle = screen.getByRole('button', { name: /annual returns/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('annual-returns-chart-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById('annual-returns-chart-panel');
    expect(panel).toBeInTheDocument();

    // Read-only legend shows only visible entries
    expect(within(panel!).getByText('Sharper & Calmer')).toBeInTheDocument();
    expect(within(panel!).getByText('Global Stock Market')).toBeInTheDocument();
    expect(within(panel!).queryByText('S&P 500')).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('annual-returns-chart-panel')).toBeNull();
  });

  it('shows a helpful empty state when all series are hidden', async () => {
    const user = userEvent.setup();
    render(
      <AnnualReturnsChart
        data={makeView()}
        hidden={{ 'bt-1': true, VT: true, SPY: true }}
      />
    );

    await user.click(screen.getByRole('button', { name: /annual returns/i }));
    expect(
      screen.getByText(/enable at least one series above to compare annual returns/i)
    ).toBeInTheDocument();
  });
});
