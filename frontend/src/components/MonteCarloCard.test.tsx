import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { MonteCarloCard } from './MonteCarloCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.09,
    annualized_volatility: 0.14,
    max_drawdown: -0.22,
    max_drawdown_peak_date: '2020-01-02',
    max_drawdown_trough_date: '2020-03-23',
    sharpe_ratio: 0.75,
    total_return: 0.4,
    final_value: 14000,
    best_day: 0.03,
    worst_day: -0.025,
  };
}

function makeView(months: number): CommonBacktestView {
  const series = [];
  let year = 2018;
  let month = 1;
  let bt = 10000;
  let spy = 10000;

  for (let i = 0; i <= months; i += 1) {
    if (i > 0) {
      const r = i % 12 < 3 ? -0.022 : 0.015;
      bt *= 1 + r;
      spy *= 1 + r * 0.9;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    series.push({
      date: `${year}-${String(month).padStart(2, '0')}-28`,
      benchmarks: { 'bt-1': bt, SPY: spy },
      benchmark_dds: {},
      rebalanced: false,
    });
  }

  return {
    start_date: series[0].date,
    end_date: series[series.length - 1].date,
    years: months / 12,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Growth Portfolio',
        description: 'Custom',
        color: '#10b981',
        start_date: series[0].date,
        end_date: series[series.length - 1].date,
        same_window: true,
        expense_ratio_pct: 0.2,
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
        start_date: series[0].date,
        end_date: series[series.length - 1].date,
        same_window: true,
        expense_ratio_pct: 0.09,
        metrics: makeMetrics(),
      },
    ],
    series,
  };
}

describe('MonteCarloCard', () => {
  it('starts collapsed by default and computes simulation on demand when expanded', async () => {
    const user = userEvent.setup();
    render(<MonteCarloCard data={makeView(48)} hidden={{}} selectedKey="bt-1" />);

    const toggle = screen.getByRole('button', { name: /monte carlo simulation/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('monte-carlo-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('monte-carlo-panel')).toBeInTheDocument();

    // Default active controls
    expect(screen.getByRole('button', { name: /block bootstrap/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /^500$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^30Y$/ })).toHaveAttribute('aria-pressed', 'true');

    // KPI pills & tables rendered
    expect(screen.getByText('Success Rate')).toBeInTheDocument();
    expect(screen.getByText('P90 Max DD')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: /ending outcome percentiles/i })).toBeInTheDocument();
    expect(
      screen.getByRole('table', { name: /sequence of returns risk quartiles/i })
    ).toBeInTheDocument();
  });

  it('supports switching method, runs, horizon, scale, cashflow, series, and re-running', async () => {
    const user = userEvent.setup();
    render(<MonteCarloCard data={makeView(48)} hidden={{}} selectedKey="bt-1" />);

    await user.click(screen.getByRole('button', { name: /monte carlo simulation/i }));

    await user.click(screen.getByRole('button', { name: /^i\.i\.d\.$/i }));
    expect(screen.getByRole('button', { name: /^i\.i\.d\.$/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await user.click(screen.getByRole('button', { name: /^250$/ }));
    expect(screen.getByRole('button', { name: /^250$/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /^10Y$/ }));
    expect(screen.getByRole('button', { name: /^10Y$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/10Y · 250 paths/)).toBeInTheDocument();

    // Switch to log scale
    await user.click(screen.getByRole('button', { name: /^log$/i }));
    expect(screen.getByRole('button', { name: /^log$/i })).toHaveAttribute('aria-pressed', 'true');

    // Switch series selector to SPY
    const seriesSelect = screen.getByLabelText(/simulated series/i);
    await user.selectOptions(seriesSelect, 'SPY');
    expect(seriesSelect).toHaveValue('SPY');

    // Enter large unsustainable annual withdrawal -> 0.0% success rate
    const cashflowInput = screen.getByLabelText(/annual cashflow/i);
    await user.clear(cashflowInput);
    await user.type(cashflowInput, '-5000');

    expect(screen.getByText(/depleted/i)).toBeInTheDocument();
    expect(screen.getByText(/withdrawals amplify early drawdown risk/i)).toBeInTheDocument();

    // Re-run button works without error
    await user.click(screen.getByRole('button', { name: /re-run/i }));
    const sorrTable = screen.getByRole('table', { name: /sequence of returns risk quartiles/i });
    expect(within(sorrTable).getByText('Worst 25%')).toBeInTheDocument();
    expect(within(sorrTable).getByText('Best 25%')).toBeInTheDocument();
  });

  it('shows a graceful insufficient-history message when fewer than 12 months are available', async () => {
    const user = userEvent.setup();
    render(<MonteCarloCard data={makeView(6)} hidden={{}} selectedKey="bt-1" />);

    await user.click(screen.getByRole('button', { name: /monte carlo simulation/i }));
    expect(
      screen.getByText(/need at least 12 monthly return observations/i)
    ).toBeInTheDocument();
  });

  it('shows an empty message when all series are hidden', async () => {
    const user = userEvent.setup();
    render(
      <MonteCarloCard
        data={makeView(48)}
        hidden={{ 'bt-1': true, SPY: true }}
        selectedKey="bt-1"
      />
    );

    await user.click(screen.getByRole('button', { name: /monte carlo simulation/i }));
    expect(
      screen.getByText(/enable at least one series above/i)
    ).toBeInTheDocument();
  });
});
