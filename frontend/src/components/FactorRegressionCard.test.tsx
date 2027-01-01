import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { FactorRegressionCard } from './FactorRegressionCard';

const mockRunBacktest = vi.fn();

vi.mock('../api', () => ({
  runBacktest: (...args: unknown[]) => mockRunBacktest(...args),
}));

vi.mock('../lib/tickerSearchApi', () => ({
  searchTickers: vi.fn().mockResolvedValue([]),
}));

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2020-01-31',
    max_drawdown_trough_date: '2020-03-31',
    sharpe_ratio: 0.85,
    total_return: 0.45,
    final_value: 14500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(months = 24, includeBench = true): CommonBacktestView {
  const series = [];
  let p = 10000;
  let b1 = 10000;
  let b2 = 10000;
  for (let i = 0; i <= months; i++) {
    const year = 2021 + Math.floor(i / 12);
    const month = (i % 12) + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const date = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    if (i > 0) {
      const r1 = 0.035 * Math.sin(i * 0.6) + 0.006;
      const r2 = 0.02 * Math.cos(i * 0.9) + 0.002;
      const rp = 0.004 + 0.8 * r1 + 0.3 * r2 + 0.003 * Math.sin(i * 2.1);
      b1 *= 1 + r1;
      b2 *= 1 + r2;
      p *= 1 + rp;
    }
    const benchmarks: Record<string, number> = { 'bt-1': p };
    if (includeBench) {
      benchmarks.SPY = b1;
      benchmarks.TLT = b2;
    }
    series.push({
      date,
      benchmarks,
      benchmark_dds: {},
      rebalanced: false,
      rf_pct: 4.0,
    });
  }

  const entries: CommonBacktestView['entries'] = [
    {
      kind: 'backtest',
      ticker: 'bt-1',
      label: 'My Portfolio',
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

  if (includeBench) {
    entries.push(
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
        label: '20Y Treasury',
        description: 'TLT',
        start_date: series[0].date,
        end_date: series[series.length - 1].date,
        same_window: true,
        expense_ratio_pct: 0.15,
        metrics: makeMetrics(),
      }
    );
  }

  return {
    start_date: series[0].date,
    end_date: series[series.length - 1].date,
    years: months / 12,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries,
    series,
  };
}

describe('FactorRegressionCard', () => {
  beforeEach(() => {
    mockRunBacktest.mockReset();
  });

  it('starts collapsed by default, expands with pre-selected dependent & benchmark factor, and supports controls', async () => {
    const user = userEvent.setup();
    render(
      <FactorRegressionCard
        data={makeView()}
        hidden={{}}
        selectedKey="bt-1"
        riskFreeRate={{ kind: 'fixed', rate_pct: 4.0 }}
      />
    );

    const toggle = screen.getByRole('button', { name: /factor regression \(ols\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('factor-regression-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // Dependent defaults to selectedKey ('bt-1'), first benchmark ('SPY') pre-selected
    expect(screen.getByLabelText(/dependent \(y\)/i)).toHaveValue('bt-1');
    const table = screen.getByRole('table', { name: /ols factor regression results/i });
    expect(within(table).getByText('Alpha (ann.)')).toBeInTheDocument();
    expect(within(table).getByText('S&P 500')).toBeInTheDocument();
    expect(within(table).queryByText('20Y Treasury')).not.toBeInTheDocument();
    expect(screen.getByText('24')).toBeInTheDocument();

    // Add second factor (TLT) -> beta row appears and sample remains 24
    await user.click(screen.getByRole('checkbox', { name: /20y treasury/i }));
    expect(within(table).getByText('20Y Treasury')).toBeInTheDocument();

    // Uncheck Intercept (Alpha) -> Alpha row disappears
    await user.click(screen.getByRole('checkbox', { name: /intercept \(alpha\)/i }));
    expect(within(table).queryByText('Alpha (ann.)')).not.toBeInTheDocument();

    // Switch chart mode to Residuals
    const residualsBtn = screen.getByRole('button', { name: /^residuals$/i });
    await user.click(residualsBtn);
    expect(residualsBtn).toHaveAttribute('aria-pressed', 'true');

    // Switch frequency to Daily
    const dailyBtn = screen.getByRole('button', { name: /^daily$/i });
    await user.click(dailyBtn);
    expect(dailyBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows friendly hint when fewer than 2 series are available', async () => {
    const user = userEvent.setup();
    render(<FactorRegressionCard data={makeView(24, false)} hidden={{}} selectedKey="bt-1" />);

    await user.click(screen.getByRole('button', { name: /factor regression \(ols\)/i }));
    expect(
      screen.getByText(/add a benchmark or second portfolio to run regression/i)
    ).toBeInTheDocument();
  });

  it('fetches and includes an on-demand custom factor ticker', async () => {
    const user = userEvent.setup();
    const view = makeView(24, false);
    mockRunBacktest.mockResolvedValueOnce({
      series: view.series.map((pt, i) => ({
        date: pt.date,
        value: 100 * Math.pow(1.01, i) * (1 + 0.02 * Math.sin(i)),
      })),
    });

    render(<FactorRegressionCard data={view} hidden={{}} selectedKey="bt-1" />);
    await user.click(screen.getByRole('button', { name: /factor regression \(ols\)/i }));

    await user.type(screen.getByLabelText(/factor ticker symbol/i), 'QQQ');
    await user.click(screen.getByRole('button', { name: /^add$/i }));

    await waitFor(() => {
      expect(mockRunBacktest).toHaveBeenCalledTimes(1);
    });
    const table = await screen.findByRole('table', { name: /ols factor regression results/i });
    expect(within(table).getByText('QQQ')).toBeInTheDocument();
  });
});
