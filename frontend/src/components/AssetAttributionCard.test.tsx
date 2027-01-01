import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runBacktest } from '../api';
import type { BacktestResponse, CommonBacktestView, PerformanceMetrics } from '../types';
import { AssetAttributionCard } from './AssetAttributionCard';

vi.mock('../api', () => ({
  runBacktest: vi.fn(),
}));

const mockedRunBacktest = vi.mocked(runBacktest);

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2023-01-02',
    max_drawdown_trough_date: '2023-03-15',
    sharpe_ratio: 0.85,
    sortino_ratio: 1.1,
    calmar_ratio: 0.67,
    ulcer_index: 0.05,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeDates(count: number): string[] {
  const startMs = Date.parse('2023-01-02T00:00:00Z');
  const dates: string[] = [];
  let offset = 0;
  while (dates.length < count) {
    const d = new Date(startMs + offset * 86_400_000);
    offset += 1;
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

const DATES = makeDates(80);

function makeBacktestResponse(ticker: string, dailyReturns: readonly number[]): BacktestResponse {
  let value = 10000;
  const series = DATES.map((date, i) => {
    if (i > 0) value *= 1 + dailyReturns[i - 1];
    return { date, value, dd: 0 };
  });
  return {
    start_date: DATES[0],
    end_date: DATES[DATES.length - 1],
    trading_days: DATES.length,
    years: DATES.length / 252,
    initial_capital: 10000,
    risk_free_rate: { kind: 'historical' },
    risk_free_rate_pct: 4.0,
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
    series,
  };
}

function makeCommonView(): CommonBacktestView {
  let benchVal = 10000;
  const series = DATES.map((date, i) => {
    if (i > 0) benchVal *= 1 + Math.sin(i * 0.25) * 0.01 + 0.0005;
    return {
      date,
      rf_pct: 4.0,
      benchmarks: { 'bt-1': benchVal * 1.01, VT: benchVal },
      benchmark_dds: {},
      rebalanced: false,
    };
  });

  return {
    start_date: DATES[0],
    end_date: DATES[DATES.length - 1],
    years: DATES.length / 252,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Test 60/40',
        description: 'Custom',
        color: '#10b981',
        start_date: DATES[0],
        end_date: DATES[DATES.length - 1],
        same_window: true,
        expense_ratio_pct: 0.05,
        metrics: makeMetrics(),
        allocations: [
          { ticker: 'VTI', weight: 60 },
          { ticker: 'BND', weight: 40 },
        ],
        rebalance_count: 0,
        rebalance_events: [],
      },
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Total World',
        description: 'VT',
        start_date: DATES[0],
        end_date: DATES[DATES.length - 1],
        same_window: true,
        expense_ratio_pct: 0.07,
        metrics: makeMetrics(),
      },
    ],
    series,
  };
}

describe('AssetAttributionCard', () => {
  beforeEach(() => {
    mockedRunBacktest.mockReset();
    mockedRunBacktest.mockImplementation(async (req) => {
      const symbol = req.portfolio.slices[0].kind === 'ticker' ? req.portfolio.slices[0].symbol : '';
      if (symbol === 'VTI') {
        const returns = Array.from({ length: DATES.length - 1 }, (_, i) => Math.sin(i * 0.25) * 0.015 + 0.0008);
        return makeBacktestResponse('VTI', returns);
      }
      if (symbol === 'BND') {
        const returns = Array.from({ length: DATES.length - 1 }, (_, i) => Math.cos(i * 0.3) * 0.003 + 0.0002);
        return makeBacktestResponse('BND', returns);
      }
      throw new Error(`Ticker ${symbol} not found`);
    });
  });

  it('starts collapsed and never fetches on initial mount; fetches on demand and caches across toggles', async () => {
    const user = userEvent.setup();
    render(
      <AssetAttributionCard
        data={makeCommonView()}
        allocations={[
          { ticker: 'VTI', weight: 60 },
          { ticker: 'BND', weight: 40 },
        ]}
        priceFeedOverrides={{ GLDM: { kind: 'proxy', source_symbol: 'GLD' } }}
        benchmarkTicker="VT"
      />
    );

    const toggle = screen.getByRole('button', { name: /asset stats & attribution/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'asset-attribution-panel');
    expect(document.getElementById('asset-attribution-panel')).toBeNull();
    expect(mockedRunBacktest).not.toHaveBeenCalled();

    // Expand -> fetches VTI & BND once each with include_benchmarks: false and price_feeds
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('asset-attribution-panel')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('table', { name: /asset standalone statistics and attribution/i })).toBeInTheDocument();
    });

    expect(mockedRunBacktest).toHaveBeenCalledTimes(2);
    for (const [req] of mockedRunBacktest.mock.calls) {
      expect(req.include_benchmarks).toBe(false);
      expect(req.start_date).toBe(DATES[0]);
      expect(req.end_date).toBe(DATES[DATES.length - 1]);
      expect(req.price_feeds).toEqual({ GLDM: { kind: 'proxy', source_symbol: 'GLD' } });
    }

    // Visual bars, Div Ratio pill, Holdings Correlation Heatmap, and benchmark badge appear
    expect(screen.getByLabelText('Return vs Risk Contribution chart')).toBeInTheDocument();
    expect(screen.getByText('Total World')).toBeInTheDocument();
    expect(screen.getByText(/Div Ratio:/i)).toBeInTheDocument();

    const corrTable = screen.getByRole('table', { name: /holdings correlation matrix/i });
    expect(corrTable).toBeInTheDocument();
    expect(screen.getByText(/^Avg:\s*[+-]\d+\.\d{2}$/)).toBeInTheDocument();
    const corrCells = within(corrTable).getAllByRole('cell');
    expect(corrCells).toHaveLength(4);
    expect(corrCells[0]).toHaveTextContent('1.00');
    expect(corrCells[3]).toHaveTextContent('1.00');
    expect(corrCells[1]).toHaveAttribute(
      'title',
      expect.stringContaining('VTI vs. BND:')
    );
    expect(corrCells[1].textContent).toBe(corrCells[2].textContent);

    // Collapse & re-expand -> served from cache, no extra fetches
    await user.click(toggle);
    expect(document.getElementById('asset-attribution-panel')).toBeNull();
    await user.click(toggle);
    await waitFor(() => {
      expect(screen.getByRole('table', { name: /asset standalone statistics and attribution/i })).toBeInTheDocument();
    });
    expect(mockedRunBacktest).toHaveBeenCalledTimes(2);
  });

  it('supports sorting table columns', async () => {
    const user = userEvent.setup();
    render(
      <AssetAttributionCard
        data={makeCommonView()}
        allocations={[
          { ticker: 'VTI', weight: 60 },
          { ticker: 'BND', weight: 40 },
        ]}
        benchmarkTicker="VT"
      />
    );

    await user.click(screen.getByRole('button', { name: /asset stats & attribution/i }));
    const table = await screen.findByRole('table', {
      name: /asset standalone statistics and attribution/i,
    });

    // Default sort: weightPct descending -> VTI first, BND second
    const getRowTickers = () => {
      const tbody = table.querySelector('tbody')!;
      return within(tbody)
        .getAllByRole('row')
        .map((r) => r.querySelector('td')?.textContent?.trim());
    };
    expect(getRowTickers()).toEqual(['VTI', 'BND']);

    // Sort by Asset ascending -> BND first, VTI second
    await user.click(within(table).getByRole('button', { name: /^asset$/i }));
    expect(getRowTickers()).toEqual(['BND', 'VTI']);
  });

  it('shows inline error banner with retry when a holding fails to load', async () => {
    const user = userEvent.setup();
    let shouldFail = true;
    mockedRunBacktest.mockImplementation(async (req) => {
      const symbol = req.portfolio.slices[0].kind === 'ticker' ? req.portfolio.slices[0].symbol : '';
      if (symbol === 'BAD' && shouldFail) {
        throw new Error('HTTP 404');
      }
      return makeBacktestResponse(
        symbol,
        Array.from({ length: DATES.length - 1 }, () => 0.001)
      );
    });

    render(
      <AssetAttributionCard
        data={makeCommonView()}
        allocations={[
          { ticker: 'VTI', weight: 60 },
          { ticker: 'BAD', weight: 40 },
        ]}
      />
    );

    await user.click(screen.getByRole('button', { name: /asset stats & attribution/i }));
    expect(await screen.findByText(/Could not load 1 holding/i)).toBeInTheDocument();
    expect(screen.getByText(/HTTP 404/i)).toBeInTheDocument();

    // Retry succeeds and clears error banner
    shouldFail = false;
    await user.click(screen.getByRole('button', { name: /^retry$/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Could not load/i)).not.toBeInTheDocument();
    });
  });

  it('renders an empty message when no leaf allocations are provided', async () => {
    const user = userEvent.setup();
    render(<AssetAttributionCard data={makeCommonView()} allocations={[]} />);
    await user.click(screen.getByRole('button', { name: /asset stats & attribution/i }));
    expect(
      screen.getByText(/No leaf holdings available for the selected portfolio/i)
    ).toBeInTheDocument();
    expect(mockedRunBacktest).not.toHaveBeenCalled();
  });

  it('omits Div Ratio pill and correlation heatmap for a single-holding portfolio', async () => {
    const user = userEvent.setup();
    render(
      <AssetAttributionCard
        data={makeCommonView()}
        allocations={[{ ticker: 'VTI', weight: 100 }]}
      />
    );
    await user.click(screen.getByRole('button', { name: /asset stats & attribution/i }));
    await screen.findByRole('table', { name: /asset standalone statistics and attribution/i });

    expect(screen.queryByText(/Div Ratio:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /holdings correlation matrix/i })).not.toBeInTheDocument();
  });
});
