import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const WASM_SOURCE_PATH = resolve(__dirname, 'public/backtester_wasm.wasm');
const WASM_FALLBACK_URL = '/backtester_wasm.wasm';

/**
 * Content-hashes `public/backtester_wasm.wasm` into `dist/assets/backtester_wasm-<hash>.wasm`
 * during production builds so Workers Static Assets serves it as `immutable`, while keeping
 * local dev and Vitest working when the gitignored binary has not been built yet.
 */
function hashedWasmPlugin(): Plugin {
  const hasWasm = existsSync(WASM_SOURCE_PATH);
  const wasmBytes = hasWasm ? readFileSync(WASM_SOURCE_PATH) : null;
  const hash = wasmBytes ? createHash('sha256').update(wasmBytes).digest('hex').slice(0, 12) : '';
  const assetFileName = `assets/backtester_wasm-${hash}.wasm`;
  let isBuild = false;

  return {
    name: 'hashed-backtester-wasm',
    config(_config, env) {
      isBuild = env.command === 'build';
      return {
        define: {
          __BACKTESTER_WASM_URL__: JSON.stringify(
            isBuild && wasmBytes ? `/${assetFileName}` : WASM_FALLBACK_URL
          ),
        },
      };
    },
    generateBundle() {
      if (isBuild && wasmBytes) {
        this.emitFile({
          type: 'asset',
          fileName: assetFileName,
          source: wasmBytes,
        });
      }
    },
    closeBundle() {
      if (isBuild && wasmBytes) {
        rmSync(resolve(__dirname, 'dist/backtester_wasm.wasm'), { force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), hashedWasmPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'react-vendor';
          }
          if (
            id.includes('/recharts/') ||
            id.includes('/d3-') ||
            id.includes('/victory-vendor/') ||
            id.includes('/lodash/')
          ) {
            return 'charts-vendor';
          }
          if (id.includes('/lucide-react/') || id.includes('/fflate/')) {
            return 'ui-vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
