import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ChartPoint, CommonBacktestView, PerformanceMetrics } from '../types';
import { StressTestsCard } from './StressTestsCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.08,
    annualized_volatility: 0.16,
    max_drawdown: -0.34,
    max_drawdown_peak_date: '2020-02-19',
    max_drawdown_trough_date: '2020-03-23',
    sharpe_ratio: 0.55,
    total_return: 0.4,
    final_value: 14000,
    best_day: 0.05,
    worst_day: -0.06,
  };
}

function makeView(startDate: string, endDate: string): CommonBacktestView {
  const series: ChartPoint[] = [];
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  let spy = 100;
  let tlt = 100;
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    const d = new Date(ms);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const date = d.toISOString().slice(0, 10);
    if (date >= '2020-02-19' && date <= '2020-03-23') {
      spy *= 0.985;
      tlt *= 1.008;
    } else if (date >= '2022-01-03' && date <= '2022-10-12') {
      spy *= 0.9985;
      tlt *= 0.998;
    } else {
      spy *= 1.0005;
      tlt *= 1.0002;
    }
    series.push({
      date,
      benchmarks: { SPY: spy, TLT: tlt },
      benchmark_dds: {},
      rebalanced: false,
      rf_pct: 2.0,
    });
  }

  return {
    start_date: series[0].date,
    end_date: series[series.length - 1].date,
    years: series.length / 252,
    initial_capital: 10000,
    risk_free_rate_pct: 2.0,
    entries: [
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
      {
        kind: 'benchmark',
        ticker: 'TLT',
        label: 'Long Treasuries',
        description: 'TLT',
        start_date: series[0].date,
        end_date: series[series.length - 1].date,
        same_window: true,
        expense_ratio_pct: 0.15,
        metrics: makeMetrics(),
      },
    ],
    series,
  };
}

describe('StressTestsCard', () => {
  it('starts collapsed, expands to show summary table and switches regimes', async () => {
    const user = userEvent.setup();
    render(<StressTestsCard data={makeView('2018-09-01', '2023-01-01')} hidden={{}} />);

    const toggle = screen.getByRole('button', { name: /stress tests/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('stress-tests-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('stress-tests-panel')).toBeInTheDocument();

    // Unavailable periods are hidden by default (1970s, 1987, Dot-Com, Lost Decade, 2008 GFC, 2025 Tariff = 6)
    expect(screen.queryByRole('button', { name: '1970s' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '2008 GFC' })).not.toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();

    // Default selected regime for 2018-2023 window is 2022 Rate & Inflation Shock
    expect(screen.getByRole('button', { name: '2022 Rates' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('2022 Rate & Inflation Shock')).toBeInTheDocument();

    const table = screen.getByRole('table', { name: /stress test metrics/i });
    expect(within(table).getByText('S&P 500')).toBeInTheDocument();
    expect(within(table).getByText('Long Treasuries')).toBeInTheDocument();
    expect(within(table).getByText('Total Return')).toBeInTheDocument();
    expect(within(table).getByText('Max DD')).toBeInTheDocument();
    expect(within(table).getByText('Ann. Vol')).toBeInTheDocument();
    expect(within(table).getByText('Sharpe')).toBeInTheDocument();

    // Switch to 2020 COVID Crash
    await user.click(screen.getByRole('button', { name: '2020 COVID' }));
    expect(screen.getByText('2020 COVID Crash')).toBeInTheDocument();
    expect(screen.getByText('Growth of 100')).toBeInTheDocument();
    expect(screen.getByText('Regime Drawdown')).toBeInTheDocument();

    // Toggle "Show unavailable periods" on -> disabled historical regime pills appear
    await user.click(screen.getByRole('checkbox', { name: /show unavailable periods/i }));
    const stagBtn = screen.getByRole('button', { name: '1970s' });
    expect(stagBtn).toBeDisabled();
    expect(screen.getByRole('button', { name: '2008 GFC' })).toBeDisabled();

    // Collapse again
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('stress-tests-panel')).toBeNull();
  });

  it('respects hidden series and shows empty state when all series are hidden', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <StressTestsCard data={makeView('2019-01-01', '2023-01-01')} hidden={{ TLT: true }} />
    );

    await user.click(screen.getByRole('button', { name: /stress tests/i }));
    const table = screen.getByRole('table', { name: /stress test metrics/i });
    expect(within(table).getByText('S&P 500')).toBeInTheDocument();
    expect(within(table).queryByText('Long Treasuries')).not.toBeInTheDocument();

    rerender(
      <StressTestsCard
        data={makeView('2019-01-01', '2023-01-01')}
        hidden={{ SPY: true, TLT: true }}
      />
    );
    expect(
      screen.getByText(/enable at least one series above to compare historical stress regimes/i)
    ).toBeInTheDocument();
  });

  it('shows a helpful message when no regimes overlap the loaded window', async () => {
    const user = userEvent.setup();
    render(<StressTestsCard data={makeView('2024-01-02', '2024-06-01')} hidden={{}} />);

    await user.click(screen.getByRole('button', { name: /stress tests/i }));
    expect(
      screen.getByText(/no historical stress regimes overlap the loaded date window/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /show unavailable periods/i })).toBeInTheDocument();
  });
});
