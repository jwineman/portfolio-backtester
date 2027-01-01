import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcWasm = resolve(root, 'target/wasm32-unknown-unknown/release/backtester_wasm_core.wasm');
const destWasm = resolve(root, 'frontend/public/backtester_wasm.wasm');

const cargoArgs = [
  'build',
  '--release',
  '--target',
  'wasm32-unknown-unknown',
  '-p',
  'backtester-wasm-core',
];
if (process.env.CI === 'true') {
  cargoArgs.splice(1, 0, '--locked');
}

execFileSync('cargo', cargoArgs, {
  cwd: root,
  stdio: 'inherit',
});

mkdirSync(dirname(destWasm), { recursive: true });
copyFileSync(srcWasm, destWasm);

const sizeKb = (statSync(destWasm).size / 1024).toFixed(1);
console.log(`Built ${destWasm} (${sizeKb} KiB)`);
