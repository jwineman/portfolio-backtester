import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { backtestKey, type Backtest } from '../lib/portfolioStore';
import {
  buildOptimizedPortfolioDraft,
  validateOptimizerBounds,
} from '../lib/view/portfolioOptimizer';
import { PortfolioOptimizerCard } from './PortfolioOptimizerCard';

const { mockRunLocalOptimizer } = vi.hoisted(() => ({
  mockRunLocalOptimizer: vi.fn(),
}));

vi.mock('../engine/wasmEngineClient', () => ({
  wasmEngineClient: {
    runLocalOptimizer: mockRunLocalOptimizer,
    resetWorker: vi.fn(),
  },
}));

const SAMPLE_BACKTEST: Backtest = {
  portfolio: {
    name: 'Core Mix',
    slices: [
      { kind: 'ticker', symbol: 'SPMO', weight: 60 },
      { kind: 'ticker', symbol: 'BTAL', weight: 40 },
    ],
    strategies: [{ kind: 'drift_band_rebalance', name: 'Drift ±3%', threshold_pct: 3 }],
  },
  overlay_strategies: [],
  initial_capital: 10000,
  risk_free_rate: { kind: 'historical' },
  align_to_benchmarks: true,
  start_date: null,
  end_date: null,
};

describe('portfolioOptimizer helpers', () => {
  it('validates sleeve bounds feasibility', () => {
    expect(
      validateOptimizerBounds([
        { min_pct: 10, max_pct: 70 },
        { min_pct: 20, max_pct: 80 },
      ]).valid
    ).toBe(true);

    expect(
      validateOptimizerBounds([
        { min_pct: 60, max_pct: 80 },
        { min_pct: 50, max_pct: 80 },
      ]).error
    ).toContain('exceeds 100%'.replace('exceeds 100%', 'must be ≤ 100%'));

    expect(
      validateOptimizerBounds([
        { min_pct: 0, max_pct: 30 },
        { min_pct: 0, max_pct: 40 },
      ]).error
    ).toContain('must be ≥ 100%');
  });

  it('clones portfolio draft with updated weights and label suffix', () => {
    const draft = buildOptimizedPortfolioDraft(SAMPLE_BACKTEST.portfolio, [55, 45], 'Max Sharpe');
    expect(draft.name).toBe('Core Mix (Max Sharpe)');
    expect(draft.slices.map((s) => s.weight)).toEqual([55, 45]);
    expect(draft.strategies).toHaveLength(1);
  });
});

describe('PortfolioOptimizerCard', () => {
  it('starts collapsed and runs WASM optimizer when clicked', async () => {
    mockRunLocalOptimizer.mockResolvedValueOnce({
      elapsedMs: 120,
      response: {
        sleeves: [
          { index: 0, label: 'SPMO', kind: 'ticker', current_weight_pct: 60, min_pct: 0, max_pct: 100 },
          { index: 1, label: 'BTAL', kind: 'ticker', current_weight_pct: 40, min_pct: 0, max_pct: 100 },
        ],
        start_date: '2020-01-02',
        end_date: '2024-12-31',
        trading_days: 1258,
        years: 5.0,
        risk_free_rate_pct: 3.1,
        has_risk_parity_overlay: false,
        effective_overlays_included: true,
        rebalance_label: 'Drift ±3%',
        current: {
          weights_pct: [60, 40],
          cagr: 0.11,
          volatility: 0.12,
          max_drawdown: -0.14,
          sharpe: 0.7,
          calmar: 0.79,
          sharpe_calmar: 0.55,
          final_value: 16850,
        },
        optima: {
          max_sharpe: {
            weights_pct: [55, 45],
            cagr: 0.112,
            volatility: 0.11,
            max_drawdown: -0.12,
            sharpe: 0.8,
            calmar: 0.93,
            sharpe_calmar: 0.74,
            final_value: 17000,
          },
          min_vol: {
            weights_pct: [35, 65],
            cagr: 0.08,
            volatility: 0.08,
            max_drawdown: -0.09,
            sharpe: 0.65,
            calmar: 0.89,
            sharpe_calmar: 0.58,
            final_value: 14693,
          },
          max_calmar: {
            weights_pct: [50, 50],
            cagr: 0.105,
            volatility: 0.10,
            max_drawdown: -0.10,
            sharpe: 0.78,
            calmar: 1.05,
            sharpe_calmar: 0.82,
            final_value: 16474,
          },
          max_sharpe_calmar: {
            weights_pct: [52, 48],
            cagr: 0.108,
            volatility: 0.102,
            max_drawdown: -0.102,
            sharpe: 0.79,
            calmar: 1.06,
            sharpe_calmar: 0.84,
            final_value: 16699,
          },
        },
        samples: [
          {
            weights_pct: [52, 48],
            cagr: 0.108,
            volatility: 0.102,
            max_drawdown: -0.102,
            sharpe: 0.79,
            calmar: 1.06,
            sharpe_calmar: 0.84,
            final_value: 16699,
          },
        ],
        vol_frontier: [],
        dd_frontier: [],
      },
    });

    const onLoadPortfolio = vi.fn();
    const user = userEvent.setup();

    render(
      <PortfolioOptimizerCard
        backtests={[SAMPLE_BACKTEST]}
        selectedKey={backtestKey(SAMPLE_BACKTEST)}
        startDate={null}
        endDate={null}
        onLoadPortfolio={onLoadPortfolio}
      />
    );

    // Collapsed by default
    expect(screen.queryByRole('button', { name: /Run Optimizer/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Portfolio Optimizer/i }));
    await user.click(screen.getByRole('button', { name: /Run Optimizer/i }));

    expect(await screen.findByText('Load into Builder')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Load into Builder/i }));
    expect(onLoadPortfolio).toHaveBeenCalledTimes(1);
    expect(onLoadPortfolio.mock.calls[0]?.[0].name).toContain('Core Mix');
  });
});
