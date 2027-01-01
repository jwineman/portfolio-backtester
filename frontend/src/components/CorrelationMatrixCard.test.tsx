import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { CorrelationMatrixCard } from './CorrelationMatrixCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2024-01-02',
    max_drawdown_trough_date: '2024-06-04',
    sharpe_ratio: 0.85,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(): CommonBacktestView {
  const b = [100, 102, 99, 103, 105];
  const inv = [100];
  for (let i = 1; i < b.length; i++) {
    const r = b[i] / b[i - 1] - 1;
    inv.push(inv[i - 1] * (1 - r));
  }
  return {
    start_date: '2024-01-31',
    end_date: '2024-05-31',
    years: 0.33,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'benchmark',
        ticker: 'B',
        label: 'Base',
        description: 'Base',
        start_date: '2024-01-31',
        end_date: '2024-05-31',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'INV',
        label: 'Inverse',
        description: 'Inverse',
        start_date: '2024-01-31',
        end_date: '2024-05-31',
        same_window: true,
        expense_ratio_pct: 0.1,
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'HID',
        label: 'HiddenFund',
        description: 'Hidden',
        start_date: '2024-01-31',
        end_date: '2024-05-31',
        same_window: true,
        expense_ratio_pct: 0.1,
        metrics: makeMetrics(),
      },
    ],
    series: [
      { date: '2024-01-31', benchmarks: { B: b[0], INV: inv[0], HID: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-02-29', benchmarks: { B: b[1], INV: inv[1], HID: 101 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-03-28', benchmarks: { B: b[2], INV: inv[2], HID: 102 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-04-30', benchmarks: { B: b[3], INV: inv[3], HID: 103 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-05-31', benchmarks: { B: b[4], INV: inv[4], HID: 104 }, benchmark_dds: {}, rebalanced: false },
    ],
  };
}

describe('CorrelationMatrixCard', () => {
  it('starts collapsed by default and toggles open with Correlation/Beta and Daily/Monthly switches', async () => {
    const user = userEvent.setup();
    render(<CorrelationMatrixCard data={makeView()} hidden={{ HID: true }} />);

    const toggle = screen.getByRole('button', { name: /correlation & beta matrix/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('correlation-matrix-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('table', { name: /monthly correlation matrix/i })).toBeInTheDocument();
    expect(screen.getByText('Avg: -1.00')).toBeInTheDocument();
    expect(screen.getByText('4 mos')).toBeInTheDocument();
    expect(screen.queryByText('HiddenFund')).not.toBeInTheDocument();

    // Switch to Daily
    await user.click(screen.getByRole('button', { name: /^daily$/i }));
    expect(screen.getByRole('table', { name: /daily correlation matrix/i })).toBeInTheDocument();
    expect(screen.getByText('4 days')).toBeInTheDocument();

    // Switch to Beta
    await user.click(screen.getByRole('button', { name: /^beta$/i }));
    expect(screen.getByRole('table', { name: /daily beta matrix/i })).toBeInTheDocument();
    expect(screen.queryByText(/avg:/i)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('renders an empty state when fewer than two series are visible', async () => {
    const user = userEvent.setup();
    render(<CorrelationMatrixCard data={makeView()} hidden={{ INV: true, HID: true }} />);

    await user.click(screen.getByRole('button', { name: /correlation & beta matrix/i }));
    expect(screen.getByText(/enable at least two visible series above/i)).toBeInTheDocument();
  });
});
