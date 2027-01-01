import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { RollingMetricsCard } from './RollingMetricsCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2020-01-02',
    max_drawdown_trough_date: '2020-03-23',
    sharpe_ratio: 0.85,
    total_return: 0.45,
    final_value: 14500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(days: number, includeBenchmark = true): CommonBacktestView {
  const series = [];
  const startMs = Date.parse('2020-01-02T00:00:00Z');
  let offset = 0;
  let bt = 10000;
  let spy = 10000;
  while (series.length < days) {
    const d = new Date(startMs + offset * 86_400_000);
    offset += 1;
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const i = series.length;
    const r = Math.sin(i * 0.25) * 0.01 + 0.0004;
    if (i > 0) {
      spy *= 1 + r;
      bt *= 1 + r * 1.1;
    }
    const benchmarks: Record<string, number> = { 'bt-1': bt };
    if (includeBenchmark) benchmarks.SPY = spy;
    series.push({
      date: d.toISOString().slice(0, 10),
      benchmarks,
      benchmark_dds: {},
      rebalanced: false,
    });
  }

  const entries: CommonBacktestView['entries'] = [
    {
      kind: 'backtest',
      ticker: 'bt-1',
      label: 'Test Portfolio',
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
  ];

  if (includeBenchmark) {
    entries.push({
      kind: 'benchmark',
      ticker: 'SPY',
      label: 'S&P 500',
      description: 'SPY',
      start_date: series[0].date,
      end_date: series[series.length - 1].date,
      same_window: true,
      expense_ratio_pct: 0.09,
      metrics: makeMetrics(),
    });
  }

  return {
    start_date: series[0].date,
    end_date: series[series.length - 1].date,
    years: days / 252,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries,
    series,
  };
}

describe('RollingMetricsCard', () => {
  it('starts collapsed by default, toggles open, and supports metric & window switches', async () => {
    const user = userEvent.setup();
    render(<RollingMetricsCard data={makeView(820)} hidden={{}} benchmarkTicker="SPY" />);

    const toggle = screen.getByRole('button', { name: /rolling metrics/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('rolling-metrics-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('rolling-metrics-panel')).toBeInTheDocument();

    // Defaults: CAGR and 36m
    expect(screen.getByRole('button', { name: /^cagr$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^36m$/i })).toHaveAttribute('aria-pressed', 'true');

    // Switch through all metrics
    for (const name of [/^volatility$/i, /^sharpe$/i, /^sortino$/i, /^beta$/i, /^correlation$/i]) {
      const btn = screen.getByRole('button', { name });
      await user.click(btn);
      expect(btn).toHaveAttribute('aria-pressed', 'true');
    }

    // Correlation shows benchmark label badge
    expect(screen.getByText('vs S&P 500')).toBeInTheDocument();

    // Switch window to 60m (> 820 days) -> helpful message
    await user.click(screen.getByRole('button', { name: /^60m$/i }));
    expect(
      screen.getByText(/shorter than the selected 60m \(1260-day\) rolling window/i)
    ).toBeInTheDocument();

    // Switch window back to 12m -> chart renders without empty message
    await user.click(screen.getByRole('button', { name: /^12m$/i }));
    expect(
      screen.queryByText(/shorter than the selected/i)
    ).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('rolling-metrics-panel')).toBeNull();
  });

  it('shows a helpful message when all series are hidden or no benchmark exists for Beta/Correlation', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <RollingMetricsCard data={makeView(300)} hidden={{ 'bt-1': true, SPY: true }} />
    );

    await user.click(screen.getByRole('button', { name: /rolling metrics/i }));
    expect(
      screen.getByText(/enable at least one series above to plot rolling metrics/i)
    ).toBeInTheDocument();

    rerender(<RollingMetricsCard data={makeView(300, false)} hidden={{}} />);
    await user.click(screen.getByRole('button', { name: /^beta$/i }));
    expect(
      screen.getByText(/add a benchmark series to compute rolling beta and correlation/i)
    ).toBeInTheDocument();
  });
});
