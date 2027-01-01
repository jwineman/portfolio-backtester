import type { BacktestRequest, BacktestResponse, Portfolio, RiskFreeRate, TickerCoverage } from './types';

export interface DailyBarDto {
  date: string;
  close: number;
  adj_close: number;
}

export interface PriceSnapshotRequest {
  portfolio: Portfolio;
  risk_free_rate: RiskFreeRate;
  include_benchmarks?: boolean;
  price_feeds?: BacktestRequest['price_feeds'];
}

export interface PriceSnapshotResponse {
  bars_by_ticker: Record<string, DailyBarDto[]>;
  coverage_by_ticker: Record<string, TickerCoverage>;
  cpi_points?: Array<[string, number]>;
}

export async function parseJsonResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    throw new Error(`Unexpected response from server (HTTP ${res.status})`, { cause: err });
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed with HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  return parseJsonResponse<T>(res);
}

export async function runBacktest(
  req: BacktestRequest,
  signal?: AbortSignal
): Promise<BacktestResponse> {
  return fetchJson<BacktestResponse>('/api/backtest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    ...(signal ? { signal } : {}),
  });
}

export async function fetchPriceSnapshot(
  req: PriceSnapshotRequest,
  signal?: AbortSignal
): Promise<PriceSnapshotResponse> {
  return fetchJson<PriceSnapshotResponse>('/api/price-snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    ...(signal ? { signal } : {}),
  });
}
