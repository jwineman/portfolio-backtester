import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics, PortfolioResult } from '../types';
import { ExportBacktestMenu } from './ExportBacktestMenu';

function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    cagr: 0.12,
    annualized_volatility: 0.15,
    dividend_yield: 0.02,
    max_drawdown: -0.2,
    max_drawdown_peak_date: '2022-03-29',
    max_drawdown_trough_date: '2022-10-12',
    avg_drawdown: -0.05,
    longest_drawdown_days: 300,
    ulcer_index: 0.07,
    ulcer_performance_index: 1.1,
    sharpe_ratio: 0.85,
    sortino_ratio: 1.2,
    calmar_ratio: 0.6,
    total_return: 0.4,
    final_value: 14000,
    best_day: 0.04,
    worst_day: -0.04,
    ...overrides,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-01-03',
    end_date: '2024-12-31',
    years: 3,
    initial_capital: 10000,
    risk_free_rate_pct: 4.36,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Bogle 3-Fund',
        description: '60/20/20 VTI/VXUS/BND',
        color: '#10b981',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.04,
        allocations: [
          { ticker: 'VTI', weight: 60 },
          { ticker: 'VXUS', weight: 20 },
          { ticker: 'BND', weight: 20 },
        ],
        strategies: ['±3% Drift'],
        rebalance_count: 1,
        rebalance_events: [],
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Global Stock Market',
        description: 'Vanguard Total World Stock ETF',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics({ cagr: 0.1, sharpe_ratio: 0.7 }),
      },
    ],
    series: [
      {
        date: '2022-01-03',
        benchmarks: { 'bt-1': 10000, VT: 10000 },
        benchmark_dds: { 'bt-1': 0, VT: 0 },
        rebalanced: false,
      },
      {
        date: '2022-12-30',
        benchmarks: { 'bt-1': 9000, VT: 8200 },
        benchmark_dds: { 'bt-1': -0.1, VT: -0.18 },
        rebalanced: true,
      },
      {
        date: '2023-12-29',
        benchmarks: { 'bt-1': 11200, VT: 10000 },
        benchmark_dds: { 'bt-1': 0, VT: 0 },
        rebalanced: false,
      },
      {
        date: '2024-12-31',
        benchmarks: { 'bt-1': 14000, VT: 12000 },
        benchmark_dds: { 'bt-1': 0, VT: 0 },
        rebalanced: false,
      },
    ],
  };
}

function makeRebalancePortfolio(): PortfolioResult {
  return {
    label: 'Bogle 3-Fund',
    allocations: [
      { ticker: 'VTI', weight: 60 },
      { ticker: 'BND', weight: 40 },
    ],
    rebalance_count: 1,
    expense_ratio_pct: 0.04,
    metrics: makeMetrics(),
    rebalance_events: [
      {
        date: '2022-12-30',
        portfolio_value: 9000,
        triggers: [{ kind: 'drift_band', ticker: 'VTI', drift_pct: -4.1 }],
        weights_before: { VTI: 55.9, BND: 44.1 },
        weights_after: { VTI: 60, BND: 40 },
      },
    ],
  };
}

describe('ExportBacktestMenu', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let downloadedFiles: Array<{ filename: string; content: string; type: string }>;
  let capturedBlobs: Blob[];

  beforeEach(() => {
    downloadedFiles = [];
    capturedBlobs = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return `blob:mock-${capturedBlobs.length}`;
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      const idx = Number(this.href.split('-').pop()) - 1;
      const blob = capturedBlobs[idx];
      downloadedFiles.push({
        filename: this.download,
        content: '',
        type: blob?.type ?? '',
      });
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('opens menu, hides Rebalance Log CSV when no events exist, and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<ExportBacktestMenu data={makeView()} hidden={{}} />);

    const trigger = screen.getByRole('button', { name: /export/i });
    await user.click(trigger);

    expect(screen.getByRole('menu', { name: /export backtest data/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /metrics csv/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /daily series csv/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /annual returns csv/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /rebalance log csv/i })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /copy markdown summary/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /download json/i })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('downloads CSV and JSON files with expected filenames and MIME types', async () => {
    const user = userEvent.setup();
    render(
      <ExportBacktestMenu
        data={makeView()}
        hidden={{}}
        rebalancePortfolio={makeRebalancePortfolio()}
      />
    );

    const actions = [
      {
        label: /metrics csv/i,
        filename: 'backtest-metrics-2022-01-03-to-2024-12-31.csv',
        type: 'text/csv;charset=utf-8',
      },
      {
        label: /daily series csv/i,
        filename: 'backtest-daily-series-2022-01-03-to-2024-12-31.csv',
        type: 'text/csv;charset=utf-8',
      },
      {
        label: /annual returns csv/i,
        filename: 'backtest-annual-returns-2022-01-03-to-2024-12-31.csv',
        type: 'text/csv;charset=utf-8',
      },
      {
        label: /rebalance log csv/i,
        filename: 'backtest-rebalances-bogle-3-fund-2022-01-03-to-2024-12-31.csv',
        type: 'text/csv;charset=utf-8',
      },
      {
        label: /download json/i,
        filename: 'backtest-ai-export-2022-01-03-to-2024-12-31.json',
        type: 'application/json;charset=utf-8',
      },
    ];

    for (const action of actions) {
      await user.click(screen.getByRole('button', { name: /export/i }));
      await user.click(screen.getByRole('menuitem', { name: action.label }));
    }

    expect(downloadedFiles.map((f) => ({ filename: f.filename, type: f.type }))).toEqual(
      actions.map((a) => ({ filename: a.filename, type: a.type }))
    );
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(actions.length);
  });

  it('copies Markdown summary to clipboard and reports success or blocked state', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <ExportBacktestMenu
        data={makeView()}
        hidden={{}}
        priceFeedOverrides={{ VTI: { kind: 'proxy', source_symbol: 'VTSMX' } }}
      />
    );

    await user.click(screen.getByRole('button', { name: /export/i }));
    await user.click(screen.getByRole('menuitem', { name: /copy markdown summary/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toContain('# Portfolio Backtest Summary');
    expect(writeText.mock.calls[0][0]).toContain('`VTI`: proxy -> VTSMX');
    expect(screen.getByRole('status')).toHaveTextContent(/copied markdown/i);

    writeText.mockRejectedValueOnce(new Error('permission denied'));
    await user.click(screen.getByRole('button', { name: /export/i }));
    await user.click(screen.getByRole('menuitem', { name: /copy markdown summary/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/clipboard blocked/i);
    });
  });

  it('disables export trigger when all series are hidden and there are no rebalance events', () => {
    render(<ExportBacktestMenu data={makeView()} hidden={{ 'bt-1': true, VT: true }} />);
    expect(screen.getByRole('button', { name: /export/i })).toBeDisabled();
  });

  it('closes menu when clicking outside', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <div data-testid="outside">Outside</div>
        <ExportBacktestMenu data={makeView()} hidden={{}} />
      </div>
    );

    await user.click(screen.getByRole('button', { name: /export/i }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.click(screen.getByTestId('outside'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
