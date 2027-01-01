import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Backtest } from '../lib/portfolioStore';
import { backtestKey } from '../lib/portfolioStore';
import type { BacktestResponse } from '../types';
import { StrategyGridSearchCard } from './StrategyGridSearchCard';

const mockRunBacktest = vi.fn();

vi.mock('../api', () => ({
  runBacktest: (...args: unknown[]) => mockRunBacktest(...args),
}));

const SAMPLE_BT: Backtest = {
  portfolio: {
    name: 'Classic 60/40',
    slices: [
      { kind: 'ticker', symbol: 'SPY', weight: 60 },
      { kind: 'ticker', symbol: 'BND', weight: 40 },
    ],
    strategies: [],
  },
  overlay_strategies: [],
  initial_capital: 10000,
  risk_free_rate: { kind: 'historical' },
  align_to_benchmarks: true,
  start_date: '2010-01-01',
  end_date: '2025-12-31',
};

function makeResponse(sharpe: number, calmar: number): BacktestResponse {
  return {
    start_date: '2010-01-04',
    end_date: '2025-12-31',
    trading_days: 4025,
    years: 16,
    initial_capital: 10000,
    risk_free_rate: { kind: 'historical' },
    risk_free_rate_pct: 2,
    limiting_ticker: 'SPY',
    portfolio: {
      label: 'Classic 60/40',
      expense_ratio_pct: 0.05,
      metrics: {
        cagr: 0.09,
        annualized_volatility: 0.11,
        max_drawdown: -0.18,
        max_drawdown_peak_date: '2020-02-19',
        max_drawdown_trough_date: '2020-03-23',
        sharpe_ratio: sharpe,
        sortino_ratio: 1.1,
        calmar_ratio: calmar,
        avg_drawdown: -0.04,
        longest_drawdown_days: 180,
        ulcer_index: 0.05,
        ulcer_performance_index: 1.3,
        total_return: 3.0,
        final_value: 40000,
        dividend_yield: 0.02,
        best_day: 0.03,
        worst_day: -0.03,
      },
      allocations: [],
      rebalance_count: 10,
      rebalance_events: [],
      strategy_telemetry: [],
    },
    benchmarks: [],
    series: [],
    ticker_coverage: [],
  };
}

describe('StrategyGridSearchCard', () => {
  beforeEach(() => {
    mockRunBacktest.mockReset();
  });

  it('starts collapsed by default and runs Risk Parity sweep on demand', async () => {
    const user = userEvent.setup();
    const onSaveStrategy = vi.fn();
    let callIdx = 0;
    mockRunBacktest.mockImplementation(async () => {
      callIdx += 1;
      return makeResponse(0.5 + callIdx * 0.05, 0.4 + callIdx * 0.04);
    });

    render(
      <StrategyGridSearchCard
        backtests={[SAMPLE_BT]}
        selectedKey={backtestKey(SAMPLE_BT)}
        startDate="2010-01-01"
        endDate="2025-12-31"
        onSaveStrategy={onSaveStrategy}
      />
    );

    const toggle = screen.getByRole('button', { name: /strategy grid search/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    await user.click(screen.getByRole('button', { name: 'Risk Parity' }));
    await user.click(screen.getByRole('button', { name: /run grid search/i }));

    await waitFor(() => {
      expect(mockRunBacktest).toHaveBeenCalledTimes(15);
    });

    // Heatmap and inspector should render with best cell selected
    expect(screen.getByRole('table', { name: /strategy grid search heatmap/i })).toBeInTheDocument();
    const saveBtn = await screen.findByRole('button', { name: /save strategy/i });
    await user.click(saveBtn);
    expect(onSaveStrategy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /saved/i })).toBeInTheDocument();
  });

  it('shows empty guidance when no backtest is selected', async () => {
    const user = userEvent.setup();
    render(
      <StrategyGridSearchCard
        backtests={[]}
        selectedKey={null}
        startDate={null}
        endDate={null}
      />
    );

    await user.click(screen.getByRole('button', { name: /strategy grid search/i }));
    expect(screen.getByText(/select a portfolio backtest above/i)).toBeInTheDocument();
  });
});
