import { fetchPriceSnapshot, type PriceSnapshotRequest } from '../api';
import {
  collectPortfolioMarketTickers,
  priceFeedOverridesSignature,
} from '../lib/domain/priceFeed';
import type { BacktestRequest, BacktestResponse } from '../types';

export const BACKTESTER_WASM_URL =
  typeof __BACKTESTER_WASM_URL__ !== 'undefined' ? __BACKTESTER_WASM_URL__ : '/backtester_wasm.wasm';
const DEFAULT_CALL_TIMEOUT_MS = 15_000;
const OPTIMIZER_TIMEOUT_MS = 60_000;

export interface WeightBound {
  min_pct: number;
  max_pct: number;
}

export interface OptimizeRequest {
  base_request: BacktestRequest;
  bounds: WeightBound[];
  sample_count: number;
  seed?: number;
  step_pct: number;
  include_overlays: boolean;
}

export interface OptimizeSleeveInfo {
  index: number;
  label: string;
  kind: 'ticker' | 'portfolio';
  current_weight_pct: number;
  min_pct: number;
  max_pct: number;
}

export interface OptimizePoint {
  weights_pct: number[];
  cagr: number;
  volatility: number;
  max_drawdown: number;
  sharpe: number;
  calmar: number;
  sharpe_calmar: number;
  final_value: number;
}

export interface OptimizeOptima {
  max_sharpe: OptimizePoint;
  min_vol: OptimizePoint;
  max_calmar: OptimizePoint;
  max_sharpe_calmar: OptimizePoint;
}

export interface OptimizeResponse {
  sleeves: OptimizeSleeveInfo[];
  start_date: string;
  end_date: string;
  trading_days: number;
  years: number;
  risk_free_rate_pct: number;
  has_risk_parity_overlay: boolean;
  effective_overlays_included: boolean;
  rebalance_label: string;
  current: OptimizePoint;
  optima: OptimizeOptima;
  samples: OptimizePoint[];
  vol_frontier: OptimizePoint[];
  dd_frontier: OptimizePoint[];
}

interface WorkerReply {
  id: number;
  ok: boolean;
  data?: unknown;
  error?: string;
  elapsedMs?: number;
}

interface PendingCall {
  resolve: (val: { data: unknown; elapsedMs: number }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Deterministic cache key identifying the resolved market-data snapshot needed for a request.
 *
 * Portfolios that share the exact same leaf tickers, signal tickers, price-feed overrides,
 * risk-free mode, and benchmark inclusion reuse the same in-memory snapshot and WASM load.
 */
export function buildSnapshotSignature(req: PriceSnapshotRequest): string {
  const tickers = collectPortfolioMarketTickers(req.portfolio).sort();
  const rfKey =
    req.risk_free_rate.kind === 'fixed'
      ? `fixed:${req.risk_free_rate.rate_pct}`
      : 'historical';
  const definedFeeds: Record<string, NonNullable<NonNullable<PriceSnapshotRequest['price_feeds']>[string]>> = {};
  if (req.price_feeds) {
    for (const [k, v] of Object.entries(req.price_feeds)) {
      if (v !== undefined) {
        definedFeeds[k] = v;
      }
    }
  }
  const feedsKey = priceFeedOverridesSignature(definedFeeds);
  const benchKey = req.include_benchmarks ? '1' : '0';
  return JSON.stringify({ tickers, rfKey, feedsKey, benchKey });
}

export interface WasmWorkerLike {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
}

export interface WasmEngineClientOptions {
  wasmUrl?: string;
  timeoutMs?: number;
  createWorker?: () => WasmWorkerLike;
  loadSnapshot?: (req: PriceSnapshotRequest, signal?: AbortSignal) => Promise<unknown>;
}

const textEncoder = new TextEncoder();

export class WasmEngineClient {
  private readonly wasmUrl: string;
  private readonly timeoutMs: number;
  private readonly createWorker: () => WasmWorkerLike;
  private readonly loadSnapshotFn: (
    req: PriceSnapshotRequest,
    signal?: AbortSignal
  ) => Promise<unknown>;

  private worker: WasmWorkerLike | null = null;
  private loadedSignature: string | null = null;
  private cachedSnapshotBytes: ArrayBuffer | null = null;
  private cachedSnapshotSignature: string | null = null;
  private initPromise: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  constructor(options: WasmEngineClientOptions = {}) {
    this.wasmUrl = options.wasmUrl ?? BACKTESTER_WASM_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.createWorker =
      options.createWorker ??
      (() =>
        new Worker(new URL('./backtesterWorker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as WasmWorkerLike);
    this.loadSnapshotFn = (req, signal) =>
      (options.loadSnapshot ?? fetchPriceSnapshot)(req, signal);
  }

  private spawnWorker(): WasmWorkerLike {
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const { id, ok, data, error, elapsedMs } = event.data;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (ok) {
        entry.resolve({ data, elapsedMs: elapsedMs ?? 0 });
      } else {
        entry.reject(new Error(error ?? 'Local WASM worker error'));
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      this.resetWorker(new Error(event.message || 'WASM Worker crashed'));
    };
    this.worker = worker;
    return worker;
  }

  resetWorker(reason: Error): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.loadedSignature = null;
    this.initPromise = null;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }

  private postToWorker(
    payload: Record<string, unknown>,
    transfer?: Transferable[],
    timeoutMs = this.timeoutMs
  ): Promise<{ data: unknown; elapsedMs: number }> {
    const worker = this.worker ?? this.spawnWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.resetWorker(new Error(`WASM execution timed out (>${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (transfer && transfer.length > 0) {
        worker.postMessage({ id, ...payload }, transfer);
      } else {
        worker.postMessage({ id, ...payload });
      }
    });
  }

  /**
   * Ensures the Web Worker has instantiated `backtester_wasm.wasm` and loaded the resolved
   * market-data snapshot matching `req`.
   */
  async ensureSnapshotLoaded(
    req: PriceSnapshotRequest,
    signal?: AbortSignal
  ): Promise<string> {
    const signature = buildSnapshotSignature(req);
    if (this.loadedSignature === signature && this.worker) {
      return signature;
    }
    if (this.initPromise) {
      await this.initPromise;
      if (this.loadedSignature === signature && this.worker) {
        return signature;
      }
    }

    const work = (async () => {
      if (this.cachedSnapshotSignature !== signature || !this.cachedSnapshotBytes) {
        const snapshot = await this.loadSnapshotFn(req, signal);
        const encoded = textEncoder.encode(JSON.stringify(snapshot));
        this.cachedSnapshotBytes = encoded.buffer.slice(
          encoded.byteOffset,
          encoded.byteOffset + encoded.byteLength
        );
        this.cachedSnapshotSignature = signature;
      }
      const copy = this.cachedSnapshotBytes.slice(0);
      await this.postToWorker(
        { type: 'init', wasmUrl: this.wasmUrl, snapshotJson: copy },
        [copy],
        this.timeoutMs
      );
      this.loadedSignature = signature;
    })();

    this.initPromise = work;
    try {
      await work;
      return signature;
    } catch (err) {
      this.loadedSignature = null;
      throw err;
    } finally {
      if (this.initPromise === work) {
        this.initPromise = null;
      }
    }
  }

  /**
   * Executes a full-fidelity `backtester-core` backtest locally inside the Web Worker.
   */
  async runLocalBacktest(
    req: BacktestRequest,
    signal?: AbortSignal
  ): Promise<{ response: BacktestResponse; elapsedMs: number }> {
    await this.ensureSnapshotLoaded(
      {
        portfolio: req.portfolio,
        risk_free_rate: req.risk_free_rate,
        include_benchmarks: req.include_benchmarks ?? false,
        price_feeds: req.price_feeds,
      },
      signal
    );
    const res = await this.postToWorker({
      type: 'backtest',
      requestJson: JSON.stringify(req),
    });
    return {
      response: res.data as BacktestResponse,
      elapsedMs: res.elapsedMs,
    };
  }

  /**
   * Executes the constrained Portfolio Optimizer locally inside the Web Worker via `wasm-core`.
   */
  async runLocalOptimizer(
    req: OptimizeRequest,
    signal?: AbortSignal
  ): Promise<{ response: OptimizeResponse; elapsedMs: number }> {
    await this.ensureSnapshotLoaded(
      {
        portfolio: req.base_request.portfolio,
        risk_free_rate: req.base_request.risk_free_rate,
        include_benchmarks: false,
        price_feeds: req.base_request.price_feeds,
      },
      signal
    );
    const res = await this.postToWorker(
      {
        type: 'optimize',
        requestJson: JSON.stringify(req),
      },
      undefined,
      OPTIMIZER_TIMEOUT_MS
    );
    return {
      response: res.data as OptimizeResponse,
      elapsedMs: res.elapsedMs,
    };
  }
}

export const wasmEngineClient = new WasmEngineClient();

const hot = (
  import.meta as ImportMeta & {
    hot?: { dispose: (cb: () => void) => void };
  }
).hot;
if (hot) {
  hot.dispose(() => {
    wasmEngineClient.resetWorker(new Error('HMR worker reload'));
  });
}
