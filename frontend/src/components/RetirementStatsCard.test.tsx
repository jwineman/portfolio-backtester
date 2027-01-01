import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ChartPoint, CommonBacktestView, PerformanceMetrics } from '../types';
import { RetirementStatsCard } from './RetirementStatsCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.08,
    annualized_volatility: 0.14,
    max_drawdown: -0.2,
    max_drawdown_peak_date: '2000-03-01',
    max_drawdown_trough_date: '2002-10-01',
    sharpe_ratio: 0.65,
    total_return: 4.0,
    final_value: 50000,
    best_day: 0.04,
    worst_day: -0.04,
  };
}

function makeMonthlyView(years: number, includeSecondSeries = true): CommonBacktestView {
  const series: ChartPoint[] = [];
  const startYear = 1990;
  let bt = 10000;
  let spy = 10000;

  for (let i = 0; i <= years * 12; i++) {
    const year = startYear + Math.floor(i / 12);
    const month = (i % 12) + 1;
    const mm = String(month).padStart(2, '0');
    if (i > 0) {
      const r = 0.0055 + Math.sin(i * 0.3) * 0.015;
      bt *= 1 + r * 1.1;
      spy *= 1 + r;
    }
    const benchmarks: Record<string, number> = { 'bt-1': bt };
    if (includeSecondSeries) benchmarks.SPY = spy;
    series.push({
      date: `${year}-${mm}-28`,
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

  if (includeSecondSeries) {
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
    years,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries,
    series,
  };
}

describe('RetirementStatsCard', () => {
  it('starts collapsed with SWR header badge and expands to show tables and controls', async () => {
    const user = userEvent.setup();
    render(
      <RetirementStatsCard data={makeMonthlyView(32)} hidden={{}} selectedKey="bt-1" />
    );

    const toggle = screen.getByRole('button', { name: /withdrawal & retirement stats/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent(/SWR 30Y:/);
    expect(document.getElementById('retirement-stats-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('retirement-stats-panel')).toBeInTheDocument();

    // Horizon table headers
    const swrSection = screen.getByRole('region', { name: /swr and pwr by horizon/i });
    const swrHeaders = within(swrSection)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(swrHeaders).toEqual([
      'Horizon',
      'Cohorts',
      'Worst SWR',
      'Median SWR',
      'Worst PWR',
      'Median PWR',
    ]);

    // 40Y row is unavailable on 32Y history
    const swrRows = within(swrSection).getAllByRole('row').slice(1);
    expect(swrRows).toHaveLength(4);
    expect(swrRows[3].className).toContain('opacity-60');

    // Survival / preservation table
    const survivalSection = screen.getByRole('region', {
      name: /survival and preservation rates/i,
    });
    expect(within(survivalSection).getByText('Rate (30Y)')).toBeInTheDocument();
    expect(within(survivalSection).getByText('3%')).toBeInTheDocument();
    expect(within(survivalSection).getByText('4%')).toBeInTheDocument();
    expect(within(survivalSection).getByText('5%')).toBeInTheDocument();

    // Start-Year Sensitivity table
    const sensitivityTable = screen.getByRole('table', {
      name: /start-year sensitivity results/i,
    });
    expect(within(sensitivityTable).getByText('1990')).toBeInTheDocument();
  });

  it('switches horizons, withdrawal rates, cashflow inputs, and series selector', async () => {
    const user = userEvent.setup();
    render(
      <RetirementStatsCard data={makeMonthlyView(25)} hidden={{}} selectedKey="bt-1" />
    );

    // 25Y history falls back to 20Y badge
    const toggle = screen.getByRole('button', { name: /withdrawal & retirement stats/i });
    expect(toggle).toHaveTextContent(/SWR 20Y:/);
    await user.click(toggle);

    // Switch horizon to 10Y
    await user.click(screen.getByRole('button', { name: '10Y' }));
    expect(screen.getByText('Rate (10Y)')).toBeInTheDocument();

    const sensitivityTable = screen.getByRole('table', {
      name: /start-year sensitivity results/i,
    });
    const bal4Pct = within(within(sensitivityTable).getAllByRole('row')[1]).getAllByRole('cell')[3]
      .textContent;

    // Switch withdrawal rate preset to 5%
    await user.click(screen.getByRole('button', { name: '5%' }));
    const bal5Pct = within(within(sensitivityTable).getAllByRole('row')[1]).getAllByRole('cell')[3]
      .textContent;
    expect(bal5Pct).not.toBe(bal4Pct);

    // Custom withdrawal rate input
    const wdInput = screen.getByRole('spinbutton', { name: /custom withdrawal rate/i });
    await user.clear(wdInput);
    await user.type(wdInput, '8');
    const bal8Pct = within(within(sensitivityTable).getAllByRole('row')[1]).getAllByRole('cell')[3]
      .textContent;
    expect(bal8Pct).not.toBe(bal5Pct);

    // Toggle cashflow options and add annual contribution
    await user.click(screen.getByRole('button', { name: /\+ cashflow/i }));
    const contribInput = screen.getByRole('spinbutton', { name: /annual contribution/i });
    await user.clear(contribInput);
    await user.type(contribInput, '2000');
    const balWithContrib = within(
      within(sensitivityTable).getAllByRole('row')[1]
    ).getAllByRole('cell')[3].textContent;
    expect(balWithContrib).not.toBe(bal8Pct);

    // Switch series selector from bt-1 to SPY
    const select = screen.getByRole('combobox', { name: /retirement stats series/i });
    expect(select).toHaveValue('bt-1');
    await user.selectOptions(select, 'SPY');
    expect(select).toHaveValue('SPY');
    const spyBal = within(within(sensitivityTable).getAllByRole('row')[1]).getAllByRole('cell')[3]
      .textContent;
    expect(spyBal).not.toBe(balWithContrib);
  });

  it('respects hidden series and shows empty state when all series are hidden', async () => {
    const user = userEvent.setup();
    render(
      <RetirementStatsCard
        data={makeMonthlyView(15)}
        hidden={{ 'bt-1': true, SPY: true }}
        selectedKey="bt-1"
      />
    );

    const toggle = screen.getByRole('button', { name: /withdrawal & retirement stats/i });
    expect(toggle).not.toHaveTextContent(/SWR \d+Y:/);
    await user.click(toggle);
    expect(
      screen.getByText(/enable at least one series above to compute withdrawal statistics/i)
    ).toBeInTheDocument();
  });
});
