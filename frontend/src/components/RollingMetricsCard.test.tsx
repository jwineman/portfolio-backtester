import { render, screen, within } from '@testing-library/react';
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

  it('renders Rolling Returns Summary table with exact headers, dimmed unavailable rows, and series selector', async () => {
    const user = userEvent.setup();
    render(<RollingMetricsCard data={makeView(820)} hidden={{}} benchmarkTicker="SPY" />);

    await user.click(screen.getByRole('button', { name: /rolling metrics/i }));

    const section = screen.getByRole('region', { name: /rolling returns summary/i });
    const table = within(section).getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(headers).toEqual([
      'Horizon',
      'Windows',
      'Worst',
      'Median',
      'Avg',
      'Best',
      '% Negative',
    ]);

    // 1Y and 3Y have windows on 820 trading days; 5Y, 7Y, 10Y, 15Y are dimmed with em-dashes
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(6);
    expect(within(rows[0]).getAllByRole('cell')[0]).toHaveTextContent('1Y');
    expect(within(rows[0]).getAllByRole('cell')[1]).toHaveTextContent('568');
    expect(within(rows[1]).getAllByRole('cell')[0]).toHaveTextContent('3Y');
    expect(within(rows[1]).getAllByRole('cell')[1]).toHaveTextContent('64');
    for (const [idx, label] of [
      [2, '5Y'],
      [3, '7Y'],
      [4, '10Y'],
      [5, '15Y'],
    ] as const) {
      const cells = within(rows[idx]).getAllByRole('cell');
      expect(cells[0]).toHaveTextContent(label);
      expect(rows[idx].className).toContain('opacity-60');
      for (let c = 1; c < cells.length; c++) {
        expect(cells[c]).toHaveTextContent('—');
      }
    }

    // Multiple visible series -> selector defaults to first visible entry and switches table values
    const select = within(section).getByRole('combobox', { name: /summary table series/i });
    expect(select).toHaveValue('bt-1');
    const btBest = within(rows[0]).getAllByRole('cell')[5].textContent;
    expect(btBest).toMatch(/^[+-]\d+\.\d{2}%$/);

    await user.selectOptions(select, 'SPY');
    expect(select).toHaveValue('SPY');
    const spyBest = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[5].textContent;
    expect(spyBest).toMatch(/^[+-]\d+\.\d{2}%$/);
    expect(spyBest).not.toBe(btBest);
  });

  it('hides the selector when only one series is visible, hides summary when none are visible, and keeps table on short chart windows', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <RollingMetricsCard data={makeView(820)} hidden={{ SPY: true }} benchmarkTicker="SPY" />
    );

    await user.click(screen.getByRole('button', { name: /rolling metrics/i }));
    const section = screen.getByRole('region', { name: /rolling returns summary/i });
    expect(within(section).queryByRole('combobox')).toBeNull();
    expect(within(section).getByText('Test Portfolio')).toBeInTheDocument();

    // Chart 60m empty state still keeps valid 1Y/3Y summary rows visible
    await user.click(screen.getByRole('button', { name: /^60m$/i }));
    expect(
      screen.getByText(/shorter than the selected 60m \(1260-day\) rolling window/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /rolling returns summary/i })).toBeInTheDocument();

    // Zero visible series hides the summary table
    rerender(
      <RollingMetricsCard
        data={makeView(820)}
        hidden={{ 'bt-1': true, SPY: true }}
        benchmarkTicker="SPY"
      />
    );
    expect(screen.queryByRole('region', { name: /rolling returns summary/i })).toBeNull();
  });

  it('applies emerald styling to non-negative percentages and rose styling to negative percentages', async () => {
    const user = userEvent.setup();
    const view = makeView(300, false);
    // Construct a series that drops sharply so 1Y rolling returns are negative
    view.series = view.series.map((pt, i) => ({
      ...pt,
      benchmarks: { 'bt-1': 10000 * 0.999 ** i },
    }));

    render(<RollingMetricsCard data={view} hidden={{}} />);
    await user.click(screen.getByRole('button', { name: /rolling metrics/i }));

    const table = within(
      screen.getByRole('region', { name: /rolling returns summary/i })
    ).getByRole('table');
    const firstRowCells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(firstRowCells[2].textContent).toMatch(/^-\d+\.\d{2}%$/);
    expect(firstRowCells[2].className).toContain('text-rose-300');
    expect(firstRowCells[6].textContent).toBe('100.0%');
    expect(firstRowCells[6].className).toContain('text-rose-300');

    // Positive series gets emerald signed returns and 0.0% negative
    const upView = makeView(300, false);
    upView.series = upView.series.map((pt, i) => ({
      ...pt,
      benchmarks: { 'bt-1': 10000 * 1.001 ** i },
    }));
    render(<RollingMetricsCard data={upView} hidden={{}} />);
    const toggles = screen.getAllByRole('button', { name: /rolling metrics/i });
    await user.click(toggles[1]);
    const tables = screen.getAllByRole('table');
    const upCells = within(within(tables[1]).getAllByRole('row')[1]).getAllByRole('cell');
    expect(upCells[2].textContent).toMatch(/^\+\d+\.\d{2}%$/);
    expect(upCells[2].className).toContain('text-emerald-300');
    expect(upCells[6].textContent).toBe('0.0%');
    expect(upCells[6].className).toContain('text-emerald-300');
  });
});
