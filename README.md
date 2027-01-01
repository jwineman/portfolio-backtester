# Portfolio Backtester

**Free, open-source daily portfolio & asset allocation backtesting engine** with full historical lookbacks, zero paywalls, and no account required. Built in **Rust** and **React 19 (TypeScript + Vite 6 + Tailwind v4 + Recharts)**, running identically as:

- **Live Web App:** [app.portfolio-backtester.workers.dev](https://app.portfolio-backtester.workers.dev/) (Cloudflare Workers WASM + KV + Static Assets)
- **Native Rust CLI & Local Axum REST Server (`backtester-cli`):** Zero Node/Wrangler required for terminal backtests and local disk caching

---

## Why Investors & Quants Use It

- **Full Daily History — No Artificial Lookback Caps**: Simulates every trading day using split- and dividend-adjusted prices rather than coarse monthly bars, with customizable **Price Feeds** (`/price-feeds`) for full-history proxies, pre-inception index/ticker stitches, and synthetic leveraged backfills (e.g. `GDE`, `RSBT`, `RSST`, `DBMF`, `CLSE`, `AVUV`, `AVDV`, `SPMO`, `GLDM`, `IBIT`).
- **Composable Recursive Portfolios & Phase-Ordered Strategies**: Nest portfolios inside portfolios and attach deterministic strategies that execute in canonical phase order:
  1. **DCA (Contributions & Withdrawals)**, **Dividend Reinvestment (Water-Fill / DRIP)**, & **Annual Tax Drag** (April 15 prior-year ST/LT/dividend tax settlement with IRS-style loss carryforwards) — plus dual Time-Weighted (TWR) and Money-Weighted (XIRR / Dollar Wealth) analytics.
  2. **Risk Parity** — rolling inverse-volatility (`1/σ`) dynamic asset weighting.
  3. **Trend Following** — moving-average crossover regime filter with per-asset allocation shading and cash-parking ETF routing.
  4. **Volatility Targeting & Leverage** — rolling realized-volatility scaling (fixed or breadth-scaled) and composable Fixed Ratio, Fixed Debt, or Max Leverage overlays with daily `^IRX` + spread or fixed margin interest accrual.
  5. **Drift Band & Time-Based Rebalancing** — threshold or calendar/interval rebalancing.
- **Full Chart & Data Analytics**:
  - **Chart view (`/backtest/chart`)**: Interactive Growth of \$10,000 (linear/log) with **`Nominal` | `Real (CPI)`** inflation adjustment (FRED `CPIAUCSL` via `GET /api/cpi`, Fisher-adjusted real Sharpe/UPI, graceful nominal fallback), Drawdown underwater curve, Exposure & Allocation telemetry, clickable Rebalance Event Log pinned to chart markers, and collapsible analytics cards:
    - **Drawdown Episodes & Time After Peak**: Threshold filter, Deepest/Chronological sort, 1Y/3Y post-recovery CAGR, and overlaid recovery paths.
    - **Annual Returns**: Calendar-year grouped bar chart.
    - **Returns Analysis**: `Annual Table`, `Returns Quilt`, `Monthly Grid` (Year × Jan–Dec + YTD), and `Distribution` histogram with percentiles.
    - **Annual Dividend Income**: Yearly `$/yr` bars, Total Income, Avg/Yr, YoY %, and Yield on Cost.
    - **Correlation & Beta Matrix**: Daily or monthly heatmap with avg pairwise correlation badge.
    - **Rolling Metrics & Returns Summary**: `CAGR`, `Volatility`, `Sharpe`, `Sortino`, `Beta`, and `Correlation` over `12m` / `36m` / `60m` windows, plus a `1Y` / `3Y` / `5Y` / `7Y` / `10Y` / `15Y` rolling CAGR summary table.
    - **Asset Stats & Attribution**: On-demand leaf ticker stats, Return Contribution, Euler Risk Contribution %, Return vs. Risk bars, **Diversification Ratio** (`Div Ratio`), and **Holdings Correlation Heatmap**.
    - **Candidate Screener**: Appraisal Ratio & marginal Sharpe hurdle (`SR_i > ρ · SR_P`) with diversifier quick-add chips and Pass/Fail verdict.
    - **Rebalancing Sensitivity**: On-demand 8-rule sweep (`None`, `Monthly`, `Quarterly`, `Yearly`, and `Drift ±2%` / `±3%` / `±5%` / `±10%`) reusing the existing rebalance strategies, with optional tax drag.
    - **Stress Tests**: 9 historical shock & era presets (1970s Stagflation, 1987 Black Monday, Dot-Com Crash, Lost Decade, 2008 GFC, 2018 Q4 Selloff, 2020 COVID Crash, 2022 Rate & Inflation Shock, 2025 Tariff / Growth Pullback) with `full`/`partial`/`unavailable` filtering, Growth of 100, Regime Drawdown, and regime metrics.
  - **Data view (`/backtest/data`)**: KPI summary strip vs. any chosen benchmark ticker, sortable **Performance vs. Benchmarks** table with `Compact` / `All metrics` toggle (CAGR, `MWRR`/XIRR, **Dividend Yield**, Ann. Volatility, Max Drawdown, `Avg DD`, `Longest DD`, `Ulcer Index`, `Sortino`, `Calmar`, `UPI`, `Beta`, `Upside Capture`, `Downside Capture`, `Best Year`, `Worst Year`, `% Pos. Months`, Sharpe, Total Return, Final Value, Expense Ratio), and **Tax Estimate** card with FIFO/HIFO lot tracking and annualized (`$/yr`) tax burden.
- **Free Data & AI Exports**: Built-in **Export** menu with one-click CSV downloads (Metrics, Daily Series, Annual Returns, Rebalance Log), **Copy Markdown Summary**, and structured JSON download ready for AI analysis.
- **Stocks, ETFs, Crypto & On-Chain Tokens**: Supports Yahoo Finance symbols (`VTI`, `BRK-B`, `BTC-USD`, `^IRX`) and canonical `{network}:{address}` on-chain DEX tokens (`base:0x...`, `solana:...`, `eth:0x...`, `arbitrum:0x...`, `polygon:0x...`, `bsc:0x...`, `robinhood:0x...`) via GeckoTerminal + DefiLlama pre-pool backfill, with app-wide ticker autocomplete (`/api/search`).
- **Shareable URLs & Open Graph Previews**: Encodes portfolios, strategies, price-feed overrides, date range, scale, and enabled benchmarks into a compact raw-deflated Base64url `?d=` query parameter with server-side 800×420 PNG previews at `/api/og-chart.png`.
- **Append-Only Daily Price Caching**: Daily bars are cached permanently in local disk files (`.backtester-cache/` in CLI) or Cloudflare KV (`MARKET_CACHE` in Worker) and incrementally tail-refreshed after market close with split-overlap detection and corporate-action chaining.

---

## Workspace Architecture

- **`core/` (`backtester-core`)**: Pure, I/O-free quant engine (`portfolio`, `strategy`, `backtest`, `tax`, `fees`, `market_data`, `catalog`, `yahoo_parse`, `onchain`, `benchmarks`, `models`, `error`) with only 4 lightweight dependencies (`chrono`, `futures-util`, `serde`, `serde_json`). Compiles to both native targets and `wasm32-unknown-unknown`.
- **`web-support/` (`backtester-web`)**: Transport-agnostic web & provider layer shared by both `worker/` and `cli/` — defines the `HttpClient` port, Yahoo Finance / GeckoTerminal / DefiLlama `PriceApi` clients, FRED `CPIAUCSL` inflation-series fetching & parsing (`cpi`), ticker autocomplete fan-out (`search`), share-link codec (`share`), and server-side PNG chart renderer (`og_chart`).
- **`cli/` (`backtester-cli`)**: Native Rust binary (`backtester`) with `reqwest` (`rustls-tls`), persistent atomic local-disk `FileDataStore` (`.backtester-cache/`), `run` / `search` CLI subcommands, and an Axum local REST server (`serve`) matching the Worker's `/api/*` contract (including `GET /api/cpi`).
- **`worker/` (`portfolio-backtester-worker`)**: Thin Cloudflare Workers WASM adapter (`workers-rs`) wiring `WorkerHttpClient` + 3-tier caching (in-isolate LRU, Cloudflare KV `MARKET_CACHE`, and Cloudflare Cache API) to `/api/health`, `/api/cpi`, `/api/search`, `/api/backtest`, `/api/og-chart.png`, and OG-injected SPA HTML routes.
- **`frontend/`**: React 19 + TypeScript + Vite 6 + Tailwind v4 SPA served via Cloudflare Workers Static Assets (`wrangler.jsonc`) or proxied to `backtester serve` via Vite during local development.
- **`data/indexes/` & `scripts/`**: Optional pre-inception historical index manifest (`data/indexes/manifest.json`) and KV import/seed scripts (`scripts/import-indexes.mjs`, `scripts/seed-kv.mjs`).

---

## Local Usage

### Option A: Native Rust CLI & Local REST Server (No Cloudflare/Wrangler Required)

Requires Rust (`edition = "2024"`, `rust-version = "1.100"`):

```bash
# Run a portfolio backtest directly in your terminal
cargo run -p backtester-cli -- run --ticker VTI:60 --ticker BND:40 --rebalance 5

# Run from a Portfolio or BacktestRequest JSON file, or offline strictly from .backtester-cache/
cargo run -p backtester-cli -- run --portfolio my-portfolio.json --json
cargo run -p backtester-cli -- run --ticker VTI:60 --ticker BND:40 --offline

# Search stocks, ETFs, and on-chain tokens
cargo run -p backtester-cli -- search VTI

# Start the native Axum REST server on http://127.0.0.1:8787 (matches frontend/vite.config.ts proxy)
npm run dev:cli
# In another terminal, start the React SPA dev server on http://127.0.0.1:5173:
npm --prefix frontend run dev
```

### Option B: Full Cloudflare Workers Local Runtime (`wrangler dev`)

Requires **Node >= 22.18.0**, **npm >= 11.10.0**, the `wasm32-unknown-unknown` Rust target, and `worker-build`:

```bash
rustup target add wasm32-unknown-unknown
cargo install --locked worker-build@0.9.0

npm ci
npm --prefix frontend ci

# Optional: import local pre-inception historical index CSVs into KV, or seed remote KV
npm run import:indexes
npm run seed:cf -- --dry-run

# Build React UI + compile Rust WASM Worker + start local workerd server on http://localhost:8787
npm run dev:cf
```

Local development works out of the box without any Cloudflare account or env vars (using a local placeholder KV namespace). Copy `.env.example` to `.env` and set `CLOUDFLARE_KV_NAMESPACE_ID` (and optionally `CLOUDFLARE_WORKER_NAME` for your own fork) when connecting to a real Cloudflare account.

---

## Testing & Verification

```bash
# Rust formatting, Clippy lints, WASM compilation check, and unit + integration tests
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D unused_must_use -D clippy::correctness -D clippy::suspicious
cargo check --locked -p portfolio-backtester-worker --target wasm32-unknown-unknown
cargo test --locked

# Frontend tests (Vitest + React Testing Library) and production build
npm run test:frontend
npm run build:frontend
```

---

## CI/CD & Production Deployment

Production deployments are automated via GitHub Actions ([`.github/workflows/ci-deploy.yml`](.github/workflows/ci-deploy.yml)):

- **On every Pull Request to `main`**: Detects changed stacks and runs `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D unused_must_use -D clippy::correctness -D clippy::suspicious`, Worker `wasm32-unknown-unknown` check, `cargo test --locked`, `npm --prefix frontend test`, and `npm --prefix frontend run build`.
- **On merge to `main`**: Runs all checks above, then builds and deploys the Rust WASM Worker and frontend static assets to Cloudflare Workers (`npm run deploy:cf`) using Actions secrets `CLOUDFLARE_API_TOKEN` & `CLOUDFLARE_ACCOUNT_ID` and variables `CLOUDFLARE_KV_NAMESPACE_ID` (created via `npx wrangler kv namespace create MARKET_CACHE`) and optional `CLOUDFLARE_WORKER_NAME`.

## Feedback & Issues

Have a feature request or bug report? Open an issue at [github.com/jwineman/portfolio-backtester/issues](https://github.com/jwineman/portfolio-backtester/issues) (also linked via **Feedback?** in the app's left navigation).

## License

MIT — see [`LICENSE`](LICENSE).
