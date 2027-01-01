import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacktestResponse, CommonBacktestView, PerformanceMetrics } from '../types';
import { CandidateScreenerCard } from './CandidateScreenerCard';

const mockRunBacktest = vi.fn();

vi.mock('../api', () => ({
  runBacktest: (...args: unknown[]) => mockRunBacktest(...args),
}));

vi.mock('../lib/tickerSearchApi', () => ({
  searchTickers: vi.fn().mockResolvedValue([]),
}));

const DATES = [
  '2024-01-02',
  '2024-01-03',
  '2024-01-04',
  '2024-01-05',
  '2024-01-08',
  '2024-01-09',
  '2024-01-10',
];

function makeMetrics(sharpe = 0.85): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2024-01-02',
    max_drawdown_trough_date: '2024-01-05',
    sharpe_ratio: sharpe,
    total_return: 0.05,
    final_value: 10500,
    best_day: 0.02,
    worst_day: -0.02,
  };
}

function makeValues(returns: readonly number[], start = 100): number[] {
  const vals = [start];
  for (const r of returns) {
    vals.push(vals[vals.length - 1] * (1 + r));
  }
  return vals;
}

const BASE_RETURNS = [0.01, -0.02, 0.015, -0.005, 0.02, -0.01];
const PASS_RETURNS = [0.009, 0.003, 0.005, 0.004, 0.006, 0.005];
const FAIL_RETURNS = [0.008, -0.025, 0.012, -0.009, 0.015, -0.016];

function makeView(): CommonBacktestView {
  const baseVals = makeValues(BASE_RETURNS);
  return {
    start_date: DATES[0],
    end_date: DATES[DATES.length - 1],
    years: 0.025,
    initial_capital: 10000,
    risk_free_rate_pct: 0,
    entries: [
      {
        kind: 'benchmark',
        ticker: 'PORT',
        label: 'Base Portfolio',
        description: 'Base',
        start_date: DATES[0],
        end_date: DATES[DATES.length - 1],
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics(1.2),
      },
    ],
    series: DATES.map((date, i) => ({
      date,
      benchmarks: { PORT: baseVals[i] },
      benchmark_dds: {},
      rebalanced: false,
      rf_pct: 0,
    })),
  };
}

function makeBacktestResponse(ticker: string, returns: readonly number[]): BacktestResponse {
  const values = makeValues(returns, 10000);
  return {
    start_date: DATES[0],
    end_date: DATES[DATES.length - 1],
    trading_days: DATES.length,
    years: 0.025,
    initial_capital: 10000,
    risk_free_rate: { kind: 'fixed', rate_pct: 0 },
    risk_free_rate_pct: 0,
    limiting_ticker: ticker,
    ticker_coverage: [],
    portfolio: {
      label: ticker,
      allocations: [{ ticker, weight: 100 }],
      rebalance_count: 0,
      rebalance_events: [],
      expense_ratio_pct: null,
      metrics: makeMetrics(),
    },
    benchmarks: [],
    series: DATES.map((date, i) => ({
      date,
      value: values[i],
      dd: 0,
      rf_pct: 0,
    })),
  };
}

describe('CandidateScreenerCard', () => {
  beforeEach(() => {
    mockRunBacktest.mockReset();
  });

  it('starts collapsed by default and toggles open with aria attributes', async () => {
    const user = userEvent.setup();
    render(
      <CandidateScreenerCard
        data={makeView()}
        selectedKey="PORT"
        riskFreeRate={{ kind: 'fixed', rate_pct: 0 }}
      />
    );

    const toggle = screen.getByRole('button', { name: /candidate screener/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'candidate-screener-panel');
    expect(document.getElementById('candidate-screener-panel')).toBeNull();
    expect(mockRunBacktest).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('candidate-screener-panel')).toBeInTheDocument();
    expect(screen.getByText(/add a candidate ticker or pick a diversifier chip/i)).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('adds candidates via quick-add chips and input, caches fetches, shows Pass/Fail, sorts, and removes', async () => {
    const user = userEvent.setup();
    mockRunBacktest.mockImplementation(async (req: { portfolio: { name: string } }) => {
      if (req.portfolio.name === 'DBMF') {
        return makeBacktestResponse('DBMF', PASS_RETURNS);
      }
      if (req.portfolio.name === 'BTAL') {
        return makeBacktestResponse('BTAL', FAIL_RETURNS);
      }
      return makeBacktestResponse(req.portfolio.name, PASS_RETURNS);
    });

    const priceFeeds = { DBMF: { kind: 'direct' as const } };
    render(
      <CandidateScreenerCard
        data={makeView()}
        selectedKey="PORT"
        priceFeedOverrides={priceFeeds}
        riskFreeRate={{ kind: 'fixed', rate_pct: 0 }}
      />
    );

    await user.click(screen.getByRole('button', { name: /candidate screener/i }));

    // Add DBMF via quick-add chip
    const dbmfChip = screen.getByRole('button', { name: /^DBMF$/i });
    await user.click(dbmfChip);
    expect(dbmfChip).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(screen.getByText('Pass')).toBeInTheDocument();
    });

    // Verify request forwards active window, include_benchmarks: false, and price_feeds
    expect(mockRunBacktest).toHaveBeenCalledTimes(1);
    expect(mockRunBacktest).toHaveBeenCalledWith(
      expect.objectContaining({
        include_benchmarks: false,
        start_date: DATES[0],
        end_date: DATES[DATES.length - 1],
        risk_free_rate: { kind: 'fixed', rate_pct: 0 },
        price_feeds: priceFeeds,
      })
    );

    // Add BTAL via text input + Add button
    const input = screen.getByLabelText(/candidate ticker symbol/i);
    await user.type(input, 'btal');
    await user.click(screen.getByRole('button', { name: /^add$/i }));

    await waitFor(() => {
      expect(screen.getByText('Fail')).toBeInTheDocument();
    });
    expect(mockRunBacktest).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/pass:\s*/i)).toHaveTextContent('Pass: 1/2');

    // Default sort is Appraisal Ratio descending => DBMF (Pass) before BTAL (Fail)
    const table = screen.getByRole('table', { name: /candidate screener results/i });
    const getRowTickers = () =>
      within(table)
        .getAllByRole('rowheader')
        .map((th) => th.textContent?.trim());
    expect(getRowTickers()).toEqual(['DBMF', 'BTAL']);

    // Toggle Appraisal sort ascending => BTAL first
    await user.click(within(table).getByRole('button', { name: /^appraisal$/i }));
    expect(getRowTickers()).toEqual(['BTAL', 'DBMF']);

    // Sort by Correlation (default asc => lowest correlation first)
    await user.click(within(table).getByRole('button', { name: /^ρ$/i }));
    expect(within(table).getByRole('columnheader', { name: /^ρ$/i })).toHaveAttribute(
      'aria-sort',
      'ascending'
    );

    // Sort by Alpha (default desc => positive alpha DBMF first)
    await user.click(within(table).getByRole('button', { name: /^α \(ann\.\)$/i }));
    expect(getRowTickers()).toEqual(['DBMF', 'BTAL']);

    // Remove DBMF then re-add via chip => cache hit (no extra fetch!)
    await user.click(screen.getByRole('button', { name: /remove dbmf/i }));
    expect(getRowTickers()).toEqual(['BTAL']);
    await user.click(dbmfChip);
    await waitFor(() => {
      expect(getRowTickers()).toContain('DBMF');
    });
    expect(mockRunBacktest).toHaveBeenCalledTimes(2);
  });

  it('shows an error row with retry when a candidate fetch fails', async () => {
    const user = userEvent.setup();
    mockRunBacktest
      .mockRejectedValueOnce(new Error('Ticker not found'))
      .mockResolvedValueOnce(makeBacktestResponse('GLDM', PASS_RETURNS));

    render(
      <CandidateScreenerCard
        data={makeView()}
        selectedKey="PORT"
        riskFreeRate={{ kind: 'fixed', rate_pct: 0 }}
      />
    );

    await user.click(screen.getByRole('button', { name: /candidate screener/i }));
    await user.click(screen.getByRole('button', { name: /^GLDM$/i }));

    await waitFor(() => {
      expect(screen.getByText(/ticker not found/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.getByText('Pass')).toBeInTheDocument();
    });
    expect(mockRunBacktest).toHaveBeenCalledTimes(2);
  });

  it('validates invalid ticker input inline without calling API', async () => {
    const user = userEvent.setup();
    render(
      <CandidateScreenerCard
        data={makeView()}
        selectedKey="PORT"
        riskFreeRate={{ kind: 'fixed', rate_pct: 0 }}
      />
    );

    await user.click(screen.getByRole('button', { name: /candidate screener/i }));
    await user.click(screen.getByRole('button', { name: /^add$/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/enter a valid ticker symbol/i);
    expect(mockRunBacktest).not.toHaveBeenCalled();
  });
});
