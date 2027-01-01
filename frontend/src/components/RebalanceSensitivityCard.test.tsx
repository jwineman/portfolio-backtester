import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backtestKey, type Backtest } from '../lib/portfolioStore';
import type { BacktestRequest, BacktestResponse } from '../types';
import { RebalanceSensitivityCard } from './RebalanceSensitivityCard';

vi.mock('../api', () => ({
  runBacktest: vi.fn(),
}));

import { runBacktest } from '../api';
const mockRunBacktest = vi.mocked(runBacktest);

function makeBacktest(): Backtest {
  return {
    portfolio: {
      name: '60/40 Core',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 60 },
        { kind: 'ticker', symbol: 'BND', weight: 40 },
      ],
      strategies: [
        {
          kind: 'drift_band_rebalance',
          name: 'Drift ±5%',
          threshold_pct: 5,
        },
        {
          kind: 'tax_drag',
          name: 'Tax Drag',
          lot_method: 'fifo',
          short_term_rate_pct: 32,
          long_term_rate_pct: 15,
          dividend_rate_pct: 15,
        },
      ],
    },
    overlay_strategies: [],
    initial_capital: 10000,
    risk_free_rate: { kind: 'historical' },
    align_to_benchmarks: true,
    start_date: null,
    end_date: null,
  };
}

function makeMockResponse(req: BacktestRequest, includeTax = false): BacktestResponse {
  const rebal = req.portfolio.strategies?.find(
    (s) => s.kind === 'time_based_rebalance' || s.kind === 'drift_band_rebalance'
  );
  const tag = !rebal
    ? 'none'
    : rebal.kind === 'time_based_rebalance'
      ? rebal.schedule.mode === 'calendar'
        ? rebal.schedule.cadence
        : 'interval'
      : `drift_${rebal.threshold_pct}`;

  const presets: Record<
    string,
    { cagr: number; vol: number; dd: number; sharpe: number; calmar: number; count: number; tax: number }
  > = {
    none: { cagr: 0.085, vol: 0.14, dd: -0.24, sharpe: 0.62, calmar: 0.35, count: 0, tax: 0 },
    monthly: { cagr: 0.095, vol: 0.11, dd: -0.16, sharpe: 0.85, calmar: 0.59, count: 60, tax: 1200 },
    quarterly: { cagr: 0.102, vol: 0.115, dd: -0.15, sharpe: 0.91, calmar: 0.68, count: 20, tax: 850 },
    yearly: { cagr: 0.098, vol: 0.125, dd: -0.18, sharpe: 0.79, calmar: 0.54, count: 5, tax: 420 },
    drift_2: { cagr: 0.096, vol: 0.112, dd: -0.155, sharpe: 0.86, calmar: 0.62, count: 31, tax: 980 },
    drift_3: { cagr: 0.099, vol: 0.116, dd: -0.158, sharpe: 0.88, calmar: 0.63, count: 19, tax: 730 },
    drift_5: { cagr: 0.101, vol: 0.12, dd: -0.17, sharpe: 0.84, calmar: 0.59, count: 9, tax: 510 },
    drift_10: { cagr: 0.092, vol: 0.132, dd: -0.21, sharpe: 0.71, calmar: 0.44, count: 3, tax: 210 },
  };
  const p = presets[tag] ?? presets.none;

  return {
    start_date: '2020-01-02',
    end_date: '2024-12-31',
    trading_days: 1258,
    years: 5,
    initial_capital: req.initial_capital,
    risk_free_rate: req.risk_free_rate,
    risk_free_rate_pct: 3.5,
    limiting_ticker: 'VTI',
    ticker_coverage: [],
    benchmarks: [],
    series: [],
    portfolio: {
      label: req.portfolio.name,
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'BND', weight: 40 },
      ],
      rebalance_count: p.count,
      rebalance_events: [],
      expense_ratio_pct: 0.03,
      ...(includeTax
        ? {
            tax_drag_summary: {
              total_tax_paid: p.tax,
              short_term_tax_paid: 0,
              long_term_tax_paid: p.tax,
              dividend_tax_paid: 0,
              tax_payments: 5,
              remaining_st_loss_carryforward: 0,
              remaining_lt_loss_carryforward: 0,
            },
          }
        : {}),
      metrics: {
        cagr: p.cagr,
        annualized_volatility: p.vol,
        max_drawdown: p.dd,
        max_drawdown_peak_date: '2022-01-03',
        max_drawdown_trough_date: '2022-10-12',
        sharpe_ratio: p.sharpe,
        calmar_ratio: p.calmar,
        total_return: 0.6,
        final_value: 16000,
        best_day: 0.04,
        worst_day: -0.035,
      },
    },
  };
}

describe('RebalanceSensitivityCard', () => {
  beforeEach(() => {
    mockRunBacktest.mockReset();
  });

  it('starts collapsed and never calls /api/backtest on mount or expand', async () => {
    const user = userEvent.setup();
    const bt = makeBacktest();
    render(
      <RebalanceSensitivityCard
        backtests={[bt]}
        selectedKey={backtestKey(bt)}
        startDate={null}
        endDate={null}
      />
    );

    const toggle = screen.getByRole('button', { name: /rebalancing sensitivity/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'rebalance-sensitivity-panel');
    expect(document.getElementById('rebalance-sensitivity-panel')).toBeNull();
    expect(mockRunBacktest).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /run sweep/i })).toBeInTheDocument();
    expect(mockRunBacktest).not.toHaveBeenCalled();
  });

  it('runs all 8 rules on demand, shows tax drag when present, highlights best values, and sorts', async () => {
    const user = userEvent.setup();
    const bt = makeBacktest();
    mockRunBacktest.mockImplementation(async (req) => makeMockResponse(req, true));

    render(
      <RebalanceSensitivityCard
        backtests={[bt]}
        selectedKey={backtestKey(bt)}
        startDate="2020-01-01"
        endDate="2024-12-31"
        priceFeedOverrides={{ VTI: { kind: 'proxy', source_symbol: 'VTSMX' } }}
      />
    );

    await user.click(screen.getByRole('button', { name: /rebalancing sensitivity/i }));
    await user.click(screen.getByRole('button', { name: /run sweep/i }));

    await waitFor(() => {
      expect(mockRunBacktest).toHaveBeenCalledTimes(8);
    });

    // Verify all calls disabled benchmarks and forwarded dates + price feeds
    for (const [req] of mockRunBacktest.mock.calls) {
      expect(req.include_benchmarks).toBe(false);
      expect(req.start_date).toBe('2020-01-01');
      expect(req.end_date).toBe('2024-12-31');
      expect(req.price_feeds).toEqual({ VTI: { kind: 'proxy', source_symbol: 'VTSMX' } });
      // Non-rebalance tax_drag strategy must be preserved
      expect(req.portfolio.strategies?.some((s) => s.kind === 'tax_drag')).toBe(true);
    }

    const table = await screen.findByRole('table', { name: /rebalancing sensitivity comparison/i });
    expect(within(table).getByRole('columnheader', { name: /est\. tax drag/i })).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(9); // 1 header + 8 rules

    // Best CAGR (+10.20%, Quarterly) is highlighted in emerald
    expect(within(table).getByText('+10.20%')).toHaveClass('text-emerald-400');

    // Best Sharpe (0.91, Quarterly) is highlighted in emerald
    expect(within(table).getByText('0.91')).toHaveClass('text-emerald-400');

    // Sort by CAGR descending -> Quarterly should be first data row
    await user.click(within(table).getByRole('button', { name: /^cagr$/i }));
    const sortedRows = within(table).getAllByRole('row');
    expect(sortedRows[1]).toHaveTextContent('Quarterly');

    // Toggle CAGR ascending -> None (Buy & Hold) (+8.50%) should be first data row
    await user.click(within(table).getByRole('button', { name: /^cagr$/i }));
    const ascRows = within(table).getAllByRole('row');
    expect(ascRows[1]).toHaveTextContent('None (Buy & Hold)');
  });

  it('omits Est. Tax Drag column when tax_drag_summary is absent and handles partial failures', async () => {
    const user = userEvent.setup();
    const bt = makeBacktest();
    mockRunBacktest.mockImplementation(async (req) => {
      const rebal = req.portfolio.strategies?.find((s) => s.kind === 'time_based_rebalance');
      if (rebal && rebal.kind === 'time_based_rebalance' && rebal.schedule.mode === 'calendar' && rebal.schedule.cadence === 'monthly') {
        throw new Error('Upstream timeout');
      }
      return makeMockResponse(req, false);
    });

    render(
      <RebalanceSensitivityCard
        backtests={[bt]}
        selectedKey={backtestKey(bt)}
        startDate={null}
        endDate={null}
      />
    );

    await user.click(screen.getByRole('button', { name: /rebalancing sensitivity/i }));
    await user.click(screen.getByRole('button', { name: /run sweep/i }));

    await waitFor(() => {
      expect(mockRunBacktest).toHaveBeenCalledTimes(8);
    });

    expect(await screen.findByText(/upstream timeout/i)).toBeInTheDocument();
    const table = screen.getByRole('table', { name: /rebalancing sensitivity comparison/i });
    expect(within(table).queryByRole('columnheader', { name: /est\. tax drag/i })).toBeNull();
    expect(within(table).getAllByRole('row')).toHaveLength(8); // 1 header + 7 succeeded
  });

  it('shows empty state when no portfolio backtest matches selectedKey', async () => {
    const user = userEvent.setup();
    render(
      <RebalanceSensitivityCard
        backtests={[]}
        selectedKey="VT"
        startDate={null}
        endDate={null}
      />
    );

    await user.click(screen.getByRole('button', { name: /rebalancing sensitivity/i }));
    expect(
      screen.getByText(/select a portfolio backtest above to run a rebalancing sensitivity sweep/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run sweep/i })).toBeNull();
  });
});
