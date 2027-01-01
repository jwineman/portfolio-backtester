/**
 * Dedicated Web Worker hosting `backtester_wasm.wasm` (`backtester-core`).
 *
 * Keeps multi-run simulation loops (Portfolio Optimizer, future grid sweeps, and custom JS
 * strategies) completely off the main UI thread while guaranteeing exact parity with the Rust
 * backend and CLI engines.
 */

interface WasmExports {
  memory: WebAssembly.Memory;
  wasm_alloc: (len: number) => number;
  wasm_dealloc: (ptr: number, len: number) => void;
  wasm_result_ptr: () => number;
  wasm_result_len: () => number;
  wasm_load_snapshot: (ptr: number, len: number) => number;
  wasm_run_backtest: (ptr: number, len: number) => number;
  wasm_run_optimizer: (ptr: number, len: number) => number;
}

type WorkerRequest =
  | {
      id: number;
      type: 'init';
      wasmUrl: string;
      snapshotJson: ArrayBuffer;
    }
  | {
      id: number;
      type: 'backtest';
      requestJson: string;
    }
  | {
      id: number;
      type: 'optimize';
      requestJson: string;
    };

interface WorkerResponse {
  id: number;
  ok: boolean;
  data?: unknown;
  error?: string;
  elapsedMs: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let wasmExports: WasmExports | null = null;
let loadedWasmUrl: string | null = null;

function postReply(msg: WorkerResponse): void {
  (self as unknown as { postMessage: (payload: WorkerResponse) => void }).postMessage(msg);
}

function readResultJson(exports: WasmExports): unknown {
  const ptr = exports.wasm_result_ptr();
  const len = exports.wasm_result_len();
  if (len === 0) {
    return null;
  }
  const view = new Uint8Array(exports.memory.buffer, ptr, len);
  const text = textDecoder.decode(view);
  return JSON.parse(text);
}

function invokeWithBytes(
  exports: WasmExports,
  fn: (ptr: number, len: number) => number,
  bytes: Uint8Array
): unknown {
  const len = bytes.byteLength;
  const ptr = exports.wasm_alloc(len);
  if (ptr === 0 && len > 0) {
    throw new Error('WASM memory allocation failed');
  }
  try {
    new Uint8Array(exports.memory.buffer, ptr, len).set(bytes);
    const rc = fn(ptr, len);
    const parsed = readResultJson(exports);
    if (rc !== 0) {
      const msg =
        typeof parsed === 'object' && parsed !== null && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `WASM call failed with code ${rc}`;
      throw new Error(msg);
    }
    return parsed;
  } finally {
    exports.wasm_dealloc(ptr, len);
  }
}

function exportsOrThrow(): WasmExports {
  if (!wasmExports) {
    throw new Error('WASM engine is not initialized with a price snapshot');
  }
  return wasmExports;
}

async function ensureWasm(wasmUrl: string): Promise<WasmExports> {
  if (wasmExports && loadedWasmUrl === wasmUrl) {
    return wasmExports;
  }
  const resp = await fetch(wasmUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch WASM module (${wasmUrl}: HTTP ${resp.status})`);
  }
  const bytes = await resp.arrayBuffer();
  const instantiated = await WebAssembly.instantiate(bytes, {});
  wasmExports = instantiated.instance.exports as unknown as WasmExports;
  loadedWasmUrl = wasmUrl;
  return wasmExports;
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  const startedAt = performance.now();

  void (async () => {
    try {
      if (msg.type === 'init') {
        const exports = await ensureWasm(msg.wasmUrl);
        const snapBytes = new Uint8Array(msg.snapshotJson);
        const data = invokeWithBytes(exports, exports.wasm_load_snapshot, snapBytes);
        postReply({
          id: msg.id,
          ok: true,
          data,
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }

      if (msg.type === 'backtest') {
        if (!wasmExports) {
          throw new Error('WASM engine is not initialized with a price snapshot');
        }
        const reqBytes = textEncoder.encode(msg.requestJson);
        const data = invokeWithBytes(exportsOrThrow(), exportsOrThrow().wasm_run_backtest, reqBytes);
        postReply({
          id: msg.id,
          ok: true,
          data,
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }

      if (msg.type === 'optimize') {
        const exports = exportsOrThrow();
        const reqBytes = textEncoder.encode(msg.requestJson);
        const data = invokeWithBytes(exports, exports.wasm_run_optimizer, reqBytes);
        postReply({
          id: msg.id,
          ok: true,
          data,
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
    } catch (err) {
      postReply({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        elapsedMs: performance.now() - startedAt,
      });
    }
  })();
});
