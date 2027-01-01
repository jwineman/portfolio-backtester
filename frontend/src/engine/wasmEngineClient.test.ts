import { describe, expect, it, vi } from 'vitest';
import type { BacktestRequest } from '../types';
import {
  buildSnapshotSignature,
  WasmEngineClient,
  type WasmWorkerLike,
} from './wasmEngineClient';

function createFakeWorker(handler: (msg: Record<string, unknown>) => unknown): WasmWorkerLike & {
  messages: Array<Record<string, unknown>>;
  terminated: boolean;
} {
  const fake = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    messages: [] as Array<Record<string, unknown>>,
    terminated: false,
    postMessage(message: unknown) {
      const msg = message as Record<string, unknown>;
      fake.messages.push(msg);
      queueMicrotask(() => {
        try {
          const data = handler(msg);
          fake.onmessage?.({
            data: { id: msg.id, ok: true, data, elapsedMs: 1.5 },
          } as MessageEvent);
        } catch (err) {
          fake.onmessage?.({
            data: {
              id: msg.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              elapsedMs: 0.5,
            },
          } as MessageEvent);
        }
      });
    },
    terminate() {
      fake.terminated = true;
    },
  };
  return fake;
}

const SAMPLE_REQUEST: BacktestRequest = {
  portfolio: {
    name: 'Test Portfolio',
    slices: [
      { kind: 'ticker', symbol: 'SPMO', weight: 60 },
      { kind: 'ticker', symbol: 'BTAL', weight: 40 },
    ],
    strategies: [],
  },
  initial_capital: 10000,
  risk_free_rate: { kind: 'historical' },
  align_to_benchmarks: false,
  include_benchmarks: false,
  start_date: null,
  end_date: null,
};

describe('buildSnapshotSignature', () => {
  it('reuses the same signature when only slice weights change', () => {
    const sigA = buildSnapshotSignature({
      portfolio: SAMPLE_REQUEST.portfolio,
      risk_free_rate: { kind: 'historical' },
      include_benchmarks: false,
    });
    const sigB = buildSnapshotSignature({
      portfolio: {
        ...SAMPLE_REQUEST.portfolio,
        slices: [
          { kind: 'ticker', symbol: 'BTAL', weight: 70 },
          { kind: 'ticker', symbol: 'SPMO', weight: 30 },
        ],
      },
      risk_free_rate: { kind: 'historical' },
      include_benchmarks: false,
    });
    expect(sigA).toBe(sigB);
  });

  it('invalidates the signature when risk-free rate or tickers change', () => {
    const base = buildSnapshotSignature({
      portfolio: SAMPLE_REQUEST.portfolio,
      risk_free_rate: { kind: 'historical' },
      include_benchmarks: false,
    });
    const fixedRf = buildSnapshotSignature({
      portfolio: SAMPLE_REQUEST.portfolio,
      risk_free_rate: { kind: 'fixed', rate_pct: 4.5 },
      include_benchmarks: false,
    });
    const extraTicker = buildSnapshotSignature({
      portfolio: {
        ...SAMPLE_REQUEST.portfolio,
        slices: [
          ...SAMPLE_REQUEST.portfolio.slices,
          { kind: 'ticker', symbol: 'GLDM', weight: 10 },
        ],
      },
      risk_free_rate: { kind: 'historical' },
      include_benchmarks: false,
    });
    expect(fixedRf).not.toBe(base);
    expect(extraTicker).not.toBe(base);
  });
});

describe('WasmEngineClient', () => {
  it('fetches and loads snapshot once across multiple weight-changed backtests', async () => {
    const loadSnapshot = vi.fn().mockResolvedValue({
      bars_by_ticker: { SPMO: [], BTAL: [] },
      coverage_by_ticker: {},
    });
    let workerRef: ReturnType<typeof createFakeWorker> | null = null;
    const client = new WasmEngineClient({
      loadSnapshot,
      createWorker: () => {
        workerRef = createFakeWorker((msg) =>
          msg.type === 'init' ? { ok: true } : { portfolio: { label: 'OK' } }
        );
        return workerRef;
      },
    });

    const first = await client.runLocalBacktest(SAMPLE_REQUEST);
    const second = await client.runLocalBacktest({
      ...SAMPLE_REQUEST,
      portfolio: {
        ...SAMPLE_REQUEST.portfolio,
        slices: [
          { kind: 'ticker', symbol: 'SPMO', weight: 50 },
          { kind: 'ticker', symbol: 'BTAL', weight: 50 },
        ],
      },
    });

    expect(first.response.portfolio.label).toBe('OK');
    expect(second.response.portfolio.label).toBe('OK');
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    expect(workerRef!.messages.map((m) => m.type)).toEqual(['init', 'backtest', 'backtest']);
  });

  it('propagates worker errors cleanly', async () => {
    const client = new WasmEngineClient({
      loadSnapshot: vi.fn().mockResolvedValue({ bars_by_ticker: {}, coverage_by_ticker: {} }),
      createWorker: () =>
        createFakeWorker((msg) => {
          if (msg.type === 'backtest') {
            throw new Error('WASM boom');
          }
          return { ok: true };
        }),
    });

    await expect(client.runLocalBacktest(SAMPLE_REQUEST)).rejects.toThrow('WASM boom');
  });
});
