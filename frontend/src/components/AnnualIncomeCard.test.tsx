import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { AnnualIncomeCard } from './AnnualIncomeCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    dividend_yield: 0.02,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2022-01-03',
    max_drawdown_trough_date: '2022-12-30',
    sharpe_ratio: 0.85,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(includeDividends = true): CommonBacktestView {
  return {
    start_date: '2022-01-03',
    end_date: '2024-12-31',
    years: 3,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Dividend Core',
        description: 'Custom',
        color: '#10b981',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.15,
        metrics: makeMetrics(),
        allocations: [],
        rebalance_count: 0,
        rebalance_events: [],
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
        benchmarks: { 'bt-1': 10000, SPY: 10000 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2022-12-30',
        benchmarks: { 'bt-1': 10000, SPY: 9500 },
        benchmark_dds: {},
        rebalanced: false,
        ...(includeDividends ? { benchmark_divs: { 'bt-1': 0.02, SPY: 0.015 } } : {}),
      },
      {
        date: '2023-01-03',
        benchmarks: { 'bt-1': 10100, SPY: 9600 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2023-12-29',
        benchmarks: { 'bt-1': 11000, SPY: 10500 },
        benchmark_dds: {},
        rebalanced: false,
        ...(includeDividends ? { benchmark_divs: { 'bt-1': 0.025, SPY: 0.015 } } : {}),
      },
      {
        date: '2024-01-02',
        benchmarks: { 'bt-1': 11100, SPY: 10600 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2024-12-31',
        benchmarks: { 'bt-1': 12000, SPY: 11500 },
        benchmark_dds: {},
        rebalanced: false,
        ...(includeDividends ? { benchmark_divs: { 'bt-1': 0.025, SPY: 0.015 } } : {}),
      },
    ],
  };
}

describe('AnnualIncomeCard', () => {
  it('starts collapsed and expands to show KPI pills, bar chart, and year-by-year table', async () => {
    const user = userEvent.setup();
    render(
      <AnnualIncomeCard
        data={makeView(true)}
        hidden={{}}
        selectedKey="bt-1"
      />
    );

    const toggle = screen.getByRole('button', { name: /annual dividend income/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'annual-income-panel');
    expect(document.getElementById('annual-income-panel')).toBeNull();
    expect(within(toggle).getByText('Show')).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(toggle).getByText('Hide')).toBeInTheDocument();

    const panel = document.getElementById('annual-income-panel');
    expect(panel).toBeInTheDocument();

    // KPI pills: 2022 = 200, 2023 = 275, 2024 = 300 => total 775, avg 258.33, latest YoC 3.00%
    expect(within(panel!).getByText('Total Income')).toBeInTheDocument();
    expect(within(panel!).getByText('$775')).toBeInTheDocument();
    expect(within(panel!).getByText('Avg / Yr')).toBeInTheDocument();
    expect(within(panel!).getByText('$258')).toBeInTheDocument();
    const yocLabel = within(panel!).getByText(/Latest YoC \(2024\)/i);
    expect(within(yocLabel.parentElement!).getByText('3.00%')).toBeInTheDocument();

    const table = within(panel!).getByRole('table', { name: /annual dividend income table/i });
    expect(within(table).getByText('$200.00')).toBeInTheDocument();
    expect(within(table).getByText('$275.00')).toBeInTheDocument();
    expect(within(table).getByText('+37.5%')).toBeInTheDocument();
    expect(within(table).getByText('$300.00')).toBeInTheDocument();
    expect(within(table).getByText('+9.1%')).toBeInTheDocument();
    expect(within(table).getByText('3.00%')).toBeInTheDocument();
    expect(within(table).getByText('$775.00')).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('annual-income-panel')).toBeNull();
  });

  it('shows a subtle empty state when the active series has no dividends', async () => {
    const user = userEvent.setup();
    render(
      <AnnualIncomeCard
        data={makeView(false)}
        hidden={{}}
        selectedKey="bt-1"
      />
    );

    await user.click(screen.getByRole('button', { name: /annual dividend income/i }));
    const panel = document.getElementById('annual-income-panel');
    expect(panel).toBeInTheDocument();
    expect(
      within(panel!).getByText(/no dividend income recorded for dividend core/i)
    ).toBeInTheDocument();
    expect(within(panel!).queryByRole('table')).toBeNull();
  });

  it('shows a fallback prompt when all series are hidden', async () => {
    const user = userEvent.setup();
    render(
      <AnnualIncomeCard
        data={makeView(true)}
        hidden={{ 'bt-1': true, SPY: true }}
        selectedKey="bt-1"
      />
    );

    await user.click(screen.getByRole('button', { name: /annual dividend income/i }));
    expect(
      screen.getByText(/enable at least one series above to view annual dividend income/i)
    ).toBeInTheDocument();
  });
});
