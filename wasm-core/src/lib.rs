//! Standalone browser WebAssembly wrapper around `backtester-core` (zero I/O, zero JS imports
//! required today; designed to mirror `aero-autovoter/wasm-core` so future optimization sweeps
//! and custom JS strategies share the single Rust engine inside a Web Worker).

use backtester_core::backtest::{self, RISK_FREE_RATE_TICKER, RiskFreeSchedule};
use backtester_core::catalog::AssetCatalog;
use backtester_core::market_data::MarketData;
use backtester_core::models::{BacktestRequest, BacktestResponse, PriceSnapshotResponse};
use backtester_core::optimizer::{self, OptimizeRequest, OptimizeResponse};
use std::cell::RefCell;

struct LoadedSnapshot {
    market_data: MarketData,
    cpi_points: Option<Vec<(String, f64)>>,
}

thread_local! {
    static LOADED_SNAPSHOT: RefCell<Option<LoadedSnapshot>> = const { RefCell::new(None) };
    static RESULT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_result(bytes: Vec<u8>) {
    RESULT_BUF.with(|buf| {
        *buf.borrow_mut() = bytes;
    });
}

fn set_error(msg: impl Into<String>) -> i32 {
    let payload = serde_json::json!({ "error": msg.into() });
    set_result(payload.to_string().into_bytes());
    1
}

/// Executes a full-fidelity [`BacktestRequest`] against an in-memory snapshot using the exact
/// same `backtester-core` pipeline as `worker/` and `cli/`.
///
/// # Errors
/// Returns a human-readable error message if validation or simulation fails.
pub fn execute_backtest(
    market_data: &MarketData,
    cpi_points: Option<&[(String, f64)]>,
    req: &BacktestRequest,
) -> Result<BacktestResponse, String> {
    let spec = backtest::validate_portfolio_request(req).map_err(|e| e.to_string())?;
    let catalog = AssetCatalog::default()
        .with_overrides(&req.price_feeds)
        .map_err(|e| e.to_string())?;
    let rf_schedule =
        RiskFreeSchedule::from_rate(req.risk_free_rate, market_data.bars(RISK_FREE_RATE_TICKER));
    backtest::run_portfolio_backtest_with_catalog_and_cpi(
        req,
        spec,
        rf_schedule,
        market_data,
        &catalog,
        cpi_points,
    )
    .map_err(|e| e.to_string())
}

/// Executes the pure constrained Portfolio Optimizer against an in-memory snapshot.
///
/// # Errors
/// Returns a human-readable error message if validation or optimization fails.
pub fn execute_optimizer(
    market_data: &MarketData,
    cpi_points: Option<&[(String, f64)]>,
    req: &OptimizeRequest,
) -> Result<OptimizeResponse, String> {
    let catalog = AssetCatalog::default()
        .with_overrides(&req.base_request.price_feeds)
        .map_err(|e| e.to_string())?;
    optimizer::run_portfolio_optimizer(req, market_data, &catalog, cpi_points)
        .map_err(|e| e.to_string())
}

// ---------------- WASM C-ABI EXPORTS ----------------

#[unsafe(no_mangle)]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must have been allocated by `wasm_alloc(len)`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        // SAFETY: matches allocation created by `wasm_alloc(len)`.
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, len);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_result_ptr() -> *const u8 {
    RESULT_BUF.with(|buf| buf.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_result_len() -> usize {
    RESULT_BUF.with(|buf| buf.borrow().len())
}

/// Loads a serialized [`PriceSnapshotResponse`] into thread-local WASM memory so subsequent
/// `wasm_run_backtest` (and future optimizer) calls run locally with zero network I/O.
///
/// # Safety
/// `(ptr, len)` must point to valid readable bytes in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wasm_load_snapshot(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_error("empty snapshot payload");
    }
    // SAFETY: caller guarantees `(ptr, len)` is a valid readable slice in linear memory.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    let snapshot: PriceSnapshotResponse = match serde_json::from_slice(slice) {
        Ok(parsed) => parsed,
        Err(err) => return set_error(format!("failed to parse price snapshot JSON: {err}")),
    };
    let tickers = snapshot.bars_by_ticker.len();
    let total_bars: usize = snapshot.bars_by_ticker.values().map(Vec::len).sum();
    let cpi_points = snapshot.cpi_points.clone();
    let market_data = snapshot.into_market_data();
    LOADED_SNAPSHOT.with(|slot| {
        *slot.borrow_mut() = Some(LoadedSnapshot {
            market_data,
            cpi_points,
        });
    });
    let ok = serde_json::json!({
        "ok": true,
        "tickers": tickers,
        "total_bars": total_bars,
    });
    set_result(ok.to_string().into_bytes());
    0
}

/// Runs a [`BacktestRequest`] against the currently loaded snapshot, storing JSON bytes of
/// [`BacktestResponse`] (or `{"error": "..."}`) in the result buffer.
///
/// # Safety
/// `(ptr, len)` must point to valid readable bytes in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wasm_run_backtest(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_error("empty backtest request");
    }
    // SAFETY: caller guarantees `(ptr, len)` is a valid readable slice in linear memory.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    let req: BacktestRequest = match serde_json::from_slice(slice) {
        Ok(parsed) => parsed,
        Err(err) => return set_error(format!("invalid backtest request: {err}")),
    };
    LOADED_SNAPSHOT.with(|slot| {
        let guard = slot.borrow();
        let Some(loaded) = guard.as_ref() else {
            return set_error("price snapshot not loaded in WASM engine");
        };
        match execute_backtest(&loaded.market_data, loaded.cpi_points.as_deref(), &req) {
            Ok(resp) => match serde_json::to_vec(&resp) {
                Ok(bytes) => {
                    set_result(bytes);
                    0
                }
                Err(err) => set_error(format!("serialize backtest response: {err}")),
            },
            Err(err) => set_error(err),
        }
    })
}

/// Runs an [`OptimizeRequest`] against the currently loaded snapshot, storing JSON bytes of
/// [`OptimizeResponse`] (or `{"error": "..."}`) in the result buffer.
///
/// # Safety
/// `(ptr, len)` must point to valid readable bytes in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wasm_run_optimizer(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_error("empty optimizer request");
    }
    // SAFETY: caller guarantees `(ptr, len)` is a valid readable slice in linear memory.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    let req: OptimizeRequest = match serde_json::from_slice(slice) {
        Ok(parsed) => parsed,
        Err(err) => return set_error(format!("invalid optimizer request: {err}")),
    };
    LOADED_SNAPSHOT.with(|slot| {
        let guard = slot.borrow();
        let Some(loaded) = guard.as_ref() else {
            return set_error("price snapshot not loaded in WASM engine");
        };
        match execute_optimizer(&loaded.market_data, loaded.cpi_points.as_deref(), &req) {
            Ok(resp) => match serde_json::to_vec(&resp) {
                Ok(bytes) => {
                    set_result(bytes);
                    0
                }
                Err(err) => set_error(format!("serialize optimizer response: {err}")),
            },
            Err(err) => set_error(err),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use backtester_core::models::{DailyBar, RiskFreeRate};
    use std::collections::BTreeMap;

    fn sample_snapshot() -> PriceSnapshotResponse {
        let bars = vec![
            DailyBar {
                date: "2024-01-02".to_string(),
                close: 100.0,
                adj_close: 100.0,
            },
            DailyBar {
                date: "2024-01-03".to_string(),
                close: 105.0,
                adj_close: 105.0,
            },
            DailyBar {
                date: "2024-01-04".to_string(),
                close: 110.0,
                adj_close: 110.0,
            },
        ];
        let mut bars_by_ticker = BTreeMap::new();
        bars_by_ticker.insert("VT".to_string(), bars);
        PriceSnapshotResponse {
            bars_by_ticker,
            coverage_by_ticker: BTreeMap::new(),
            cpi_points: None,
        }
    }

    fn sample_request_json() -> serde_json::Value {
        serde_json::json!({
            "portfolio": {
                "name": "WASM VT",
                "slices": [{ "kind": "ticker", "symbol": "VT", "weight": 100.0 }],
                "strategies": []
            },
            "initial_capital": 10000.0,
            "risk_free_rate": { "kind": "fixed", "rate_pct": 4.0 },
            "align_to_benchmarks": false,
            "include_benchmarks": false
        })
    }

    fn sample_request() -> BacktestRequest {
        serde_json::from_value(sample_request_json()).expect("valid request")
    }

    #[test]
    fn wasm_abi_round_trip_matches_core_backtest_exactly() {
        let snap = sample_snapshot();
        let req_json = sample_request_json();
        let req = sample_request();

        let direct = execute_backtest(&snap.clone().into_market_data(), None, &req)
            .expect("direct backtest");

        let snap_bytes = serde_json::to_vec(&snap).expect("encode snapshot");
        // SAFETY: slice bytes remain valid for the duration of the call.
        let rc_load = unsafe { wasm_load_snapshot(snap_bytes.as_ptr(), snap_bytes.len()) };
        assert_eq!(rc_load, 0);

        let req_bytes = serde_json::to_vec(&req_json).expect("encode request");
        // SAFETY: slice bytes remain valid for the duration of the call.
        let rc_run = unsafe { wasm_run_backtest(req_bytes.as_ptr(), req_bytes.len()) };
        assert_eq!(rc_run, 0);

        // SAFETY: buffer pointer and length come directly from `wasm_result_*`.
        let out_bytes = unsafe {
            let ptr = wasm_result_ptr();
            let len = wasm_result_len();
            std::slice::from_raw_parts(ptr, len)
        };
        let via_abi: serde_json::Value =
            serde_json::from_slice(out_bytes).expect("valid response json");
        assert_eq!(via_abi["portfolio"]["label"], "WASM VT");
        assert_eq!(
            via_abi["portfolio"]["metrics"]["final_value"],
            serde_json::json!(direct.portfolio.metrics.final_value)
        );
        assert!(
            (direct.portfolio.metrics.final_value - 11_000.0).abs() < 1e-6,
            "unexpected final value: {}",
            direct.portfolio.metrics.final_value
        );
        assert_eq!(req.risk_free_rate, RiskFreeRate::Fixed { rate_pct: 4.0 });
    }

    #[test]
    fn run_backtest_without_snapshot_reports_error() {
        LOADED_SNAPSHOT.with(|slot| {
            *slot.borrow_mut() = None;
        });
        let req_bytes = serde_json::to_vec(&sample_request_json()).expect("encode request");
        // SAFETY: slice bytes remain valid for the duration of the call.
        let rc = unsafe { wasm_run_backtest(req_bytes.as_ptr(), req_bytes.len()) };
        assert_eq!(rc, 1);
        // SAFETY: buffer pointer and length come directly from `wasm_result_*`.
        let err_bytes = unsafe { std::slice::from_raw_parts(wasm_result_ptr(), wasm_result_len()) };
        let parsed: serde_json::Value = serde_json::from_slice(err_bytes).expect("error json");
        assert!(
            parsed["error"]
                .as_str()
                .is_some_and(|msg| msg.contains("snapshot not loaded"))
        );
    }
}
