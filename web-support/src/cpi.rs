//! Transport-agnostic US CPI (`CPIAUCSL`) loader backed by FRED's public CSV endpoint and
//! persisted permanently via [`backtester_core::market_data::DataStore`].
//!
//! Shared identically between Cloudflare Workers WASM (`MARKET_CACHE` KV) and the native CLI /
//! Axum server (`FileDataStore`). Never fails hard when FRED is unreachable or offline: falls
//! back to stale cached data when available, or an empty `unavailable` response otherwise.

use crate::http::{HttpClient, HttpRequest};
use backtester_core::market_data::DataStore;
use backtester_core::models::{DailyBar, PriceSeries};
use serde::Serialize;

/// Dedicated [`DataStore`] key for cached US CPI observations.
/// Uses the `IDX-` prefix so `CloudflareKvDataStore` applies the 7-day PoP edge cache TTL and
/// `MarketData` treats it as a static index series.
pub const CPI_STORE_SYMBOL: &str = "IDX-CPIAUCSL";

/// FRED series identifier for Consumer Price Index for All Urban Consumers (SA, monthly).
pub const CPI_SERIES_ID: &str = "CPIAUCSL";

/// FRED public CSV download endpoint for `CPIAUCSL`.
pub const FRED_CPI_CSV_URL: &str = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL";

/// Honest descriptive User-Agent accepted by FRED's Akamai edge on both HTTP/1.1 and HTTP/2.
/// Short bare tokens like `"portfolio-backtester/1.0"` trigger HTTP/2 `INTERNAL_ERROR` / HTTP/1.1
/// stalls on `fred.stlouisfed.org`.
pub const FRED_USER_AGENT: &str = "Mozilla/5.0 (compatible; PortfolioBacktester/1.0; +https://github.com/jwineman/portfolio-backtester)";

/// Generous response size limit (monthly CPI since 1947 is ~20 KiB).
pub const MAX_CPI_BODY_BYTES: usize = 512 * 1024;

/// Minimum seconds between upstream FRED refresh checks (7 days; CPI releases monthly).
pub const CPI_REFRESH_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;

/// Minimum number of valid observations required to accept/cache an upstream FRED CSV payload.
const MIN_VALID_CPI_POINTS: usize = 12;

/// JSON payload returned by `GET /api/cpi`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CpiResponse {
    pub series_id: String,
    /// Chronologically sorted `[YYYY-MM-DD, index_value]` monthly CPI observations.
    pub points: Vec<(String, f64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_date: Option<String>,
    /// Data origin: `"cache"`, `"fred"`, `"stale_cache"`, or `"unavailable"`.
    pub source: &'static str,
}

/// Outcome of loading CPI data, indicating whether HTTP/edge caches may store the response.
#[derive(Debug, Clone)]
pub struct CpiFetchResult {
    pub response: CpiResponse,
    /// `true` only when fresh data was served from cache or FRED. Degraded fallback responses
    /// (`"stale_cache"` or `"unavailable"`) set this to `false` so caches serve `no-store`.
    pub cacheable: bool,
    /// Internal diagnostic message describing why upstream FRED loading fell back to
    /// `"stale_cache"` or `"unavailable"` (never serialized to clients).
    pub failure_reason: Option<String>,
}

fn is_valid_iso_date(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return false;
    }
    let Ok(month) = s[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = s[8..10].parse::<u32>() else {
        return false;
    };
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

/// Parses FRED's public `fredgraph.csv` format (`observation_date,CPIAUCSL` or `DATE,CPIAUCSL`)
/// into chronologically sorted, deduplicated [`DailyBar`] records.
///
/// Missing-value markers (`.` or empty fields) and non-positive/non-finite entries are skipped.
///
/// # Errors
/// Returns an error message if fewer than [`MIN_VALID_CPI_POINTS`] valid observations are parsed.
pub fn parse_fred_cpi_csv(csv: &str) -> Result<Vec<DailyBar>, String> {
    let mut rows: Vec<(String, f64)> = Vec::new();
    for raw_line in csv.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((raw_date, raw_val)) = line.split_once(',') else {
            continue;
        };
        let date = raw_date.trim();
        let val_str = raw_val.trim();
        if !is_valid_iso_date(date) || val_str.is_empty() || val_str == "." {
            continue;
        }
        let Ok(value) = val_str.parse::<f64>() else {
            continue;
        };
        if !value.is_finite() || value <= 0.0 {
            continue;
        }
        rows.push((date.to_string(), value));
    }

    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let mut deduped: Vec<DailyBar> = Vec::with_capacity(rows.len());
    for (date, value) in rows {
        if let Some(last) = deduped.last_mut()
            && last.date == date
        {
            last.close = value;
            last.adj_close = value;
        } else {
            deduped.push(DailyBar {
                date,
                close: value,
                adj_close: value,
            });
        }
    }

    if deduped.len() < MIN_VALID_CPI_POINTS {
        return Err(format!(
            "Parsed only {} valid CPI observations (minimum {MIN_VALID_CPI_POINTS})",
            deduped.len()
        ));
    }
    Ok(deduped)
}

fn response_from_bars(bars: &[DailyBar], source: &'static str) -> CpiResponse {
    let points: Vec<(String, f64)> = bars.iter().map(|b| (b.date.clone(), b.close)).collect();
    let last_date = bars.last().map(|b| b.date.clone());
    CpiResponse {
        series_id: CPI_SERIES_ID.to_string(),
        points,
        last_date,
        source,
    }
}

/// Loads US CPI (`CPIAUCSL`) using cache-first semantics with graceful offline/upstream fallback.
pub async fn load_cpi<H: HttpClient, S: DataStore>(
    http: &H,
    store: &S,
    now_unix_secs: i64,
) -> CpiFetchResult {
    let cached = store
        .ticker(CPI_STORE_SYMBOL)
        .await
        .ok()
        .flatten()
        .filter(|s| !s.bars.is_empty());

    if let Some(ref series) = cached
        && series.metadata.last_synced_at > 0
        && now_unix_secs.saturating_sub(series.metadata.last_synced_at) < CPI_REFRESH_COOLDOWN_SECS
    {
        return CpiFetchResult {
            response: response_from_bars(&series.bars, "cache"),
            cacheable: true,
            failure_reason: None,
        };
    }

    let req = HttpRequest::get(FRED_CPI_CSV_URL, MAX_CPI_BODY_BYTES)
        .with_header("User-Agent", FRED_USER_AGENT)
        .with_header("Accept", "text/csv,text/plain,*/*");

    let failure_reason = match http.get(req).await {
        Err(err) => format!("FRED request failed: {err}"),
        Ok(resp) if !(200..300).contains(&resp.status) => {
            format!("FRED returned HTTP {}", resp.status)
        }
        Ok(resp) => match parse_fred_cpi_csv(&resp.body) {
            Err(err) => format!("FRED CSV parse failed: {err}"),
            Ok(parsed_bars) => {
                let cached_len = cached.as_ref().map_or(0, |s| s.bars.len());
                if parsed_bars.len() >= cached_len.saturating_sub(2) {
                    let series = PriceSeries::new(
                        CPI_STORE_SYMBOL,
                        Some("US CPI-U All Items (SA, FRED CPIAUCSL)".to_string()),
                        Some("INDEX".to_string()),
                        parsed_bars,
                        now_unix_secs,
                    );
                    let _ = store.save_ticker(&series, now_unix_secs).await;
                    return CpiFetchResult {
                        response: response_from_bars(&series.bars, "fred"),
                        cacheable: true,
                        failure_reason: None,
                    };
                }
                format!(
                    "FRED returned fewer CPI rows than cached ({} < {})",
                    parsed_bars.len(),
                    cached_len.saturating_sub(2)
                )
            }
        },
    };

    if let Some(series) = cached {
        return CpiFetchResult {
            response: response_from_bars(&series.bars, "stale_cache"),
            cacheable: false,
            failure_reason: Some(failure_reason),
        };
    }

    CpiFetchResult {
        response: CpiResponse {
            series_id: CPI_SERIES_ID.to_string(),
            points: Vec::new(),
            last_date: None,
            source: "unavailable",
        },
        cacheable: false,
        failure_reason: Some(failure_reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::HttpResponse;
    use backtester_core::error::MarketDataError;
    use backtester_core::models::TickerMetadata;
    use futures_util::FutureExt;
    use std::cell::{Cell, RefCell};
    use std::task::{Context, Poll, Waker};

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        let mut cx = Context::from_waker(Waker::noop());
        let mut fut = std::pin::pin!(future);
        match fut.poll_unpin(&mut cx) {
            Poll::Ready(out) => out,
            Poll::Pending => panic!("test future yielded Pending"),
        }
    }

    fn sample_fred_csv() -> String {
        let mut csv = String::from("observation_date,CPIAUCSL\n");
        for m in 1..=12u32 {
            csv.push_str(&format!("2024-{m:02}-01,{:.3}\n", 309.0 + f64::from(m)));
        }
        csv.push_str("2025-01-01,.\n"); // FRED missing marker should be skipped
        csv.push_str("2025-02-01,322.500\n");
        csv
    }

    struct StubHttp {
        response: Result<HttpResponse, String>,
        calls: Cell<usize>,
        last_headers: RefCell<Vec<(&'static str, &'static str)>>,
    }

    impl HttpClient for StubHttp {
        async fn get(&self, req: HttpRequest) -> Result<HttpResponse, String> {
            self.calls.set(self.calls.get() + 1);
            *self.last_headers.borrow_mut() = req.headers;
            self.response.clone()
        }
    }

    struct MemoryStore {
        series: RefCell<Option<PriceSeries>>,
        writes: Cell<usize>,
    }

    impl MemoryStore {
        fn empty() -> Self {
            Self {
                series: RefCell::new(None),
                writes: Cell::new(0),
            }
        }

        fn with_series(series: PriceSeries) -> Self {
            Self {
                series: RefCell::new(Some(series)),
                writes: Cell::new(0),
            }
        }
    }

    impl DataStore for MemoryStore {
        async fn ticker(&self, symbol: &str) -> Result<Option<PriceSeries>, MarketDataError> {
            Ok(self
                .series
                .borrow()
                .as_ref()
                .filter(|s| s.metadata.symbol == symbol)
                .cloned())
        }

        async fn save_ticker(
            &self,
            series: &PriceSeries,
            synced_at: i64,
        ) -> Result<TickerMetadata, MarketDataError> {
            self.writes.set(self.writes.get() + 1);
            let mut stored = series.clone();
            stored.metadata.last_synced_at = synced_at;
            let meta = stored.metadata.clone();
            *self.series.borrow_mut() = Some(stored);
            Ok(meta)
        }

        async fn is_missing(&self, _symbol: &str) -> Result<bool, MarketDataError> {
            Ok(false)
        }

        async fn mark_missing(
            &self,
            _symbol: &str,
            _synced_at: i64,
        ) -> Result<(), MarketDataError> {
            Ok(())
        }
    }

    #[test]
    fn parses_fred_csv_skipping_headers_missing_markers_and_duplicates() {
        let csv = format!("{}2024-01-01,310.500\n", sample_fred_csv());
        let bars = parse_fred_cpi_csv(&csv).expect("valid CSV");
        assert_eq!(bars.len(), 13);
        assert_eq!(bars[0].date, "2024-01-01");
        assert!((bars[0].close - 310.5).abs() < 1e-9);
        assert_eq!(bars.last().expect("last").date, "2025-02-01");

        assert!(parse_fred_cpi_csv("DATE,CPIAUCSL\n2024-01-01,310.0\n").is_err());
    }

    #[test]
    fn load_cpi_fetches_caches_and_serves_fresh_cache_without_network() {
        let http = StubHttp {
            response: Ok(HttpResponse {
                status: 200,
                body: sample_fred_csv(),
            }),
            calls: Cell::new(0),
            last_headers: RefCell::new(Vec::new()),
        };
        let store = MemoryStore::empty();
        let t0 = 1_750_000_000;

        let first = block_on(load_cpi(&http, &store, t0));
        assert!(first.cacheable);
        assert!(first.failure_reason.is_none());
        assert_eq!(first.response.source, "fred");
        assert_eq!(first.response.points.len(), 13);
        assert_eq!(first.response.last_date.as_deref(), Some("2025-02-01"));
        assert_eq!(http.calls.get(), 1);
        assert_eq!(store.writes.get(), 1);
        let headers = http.last_headers.borrow();
        assert!(headers.contains(&("User-Agent", FRED_USER_AGENT)));
        assert!(headers.contains(&("Accept", "text/csv,text/plain,*/*")));
        drop(headers);

        let second = block_on(load_cpi(&http, &store, t0 + 3600));
        assert!(second.cacheable);
        assert!(second.failure_reason.is_none());
        assert_eq!(second.response.source, "cache");
        assert_eq!(second.response.points.len(), 13);
        assert_eq!(http.calls.get(), 1, "fresh cache must skip FRED");
    }

    #[test]
    fn load_cpi_degrades_gracefully_when_fred_is_offline() {
        let offline_http = StubHttp {
            response: Err("network unreachable".to_string()),
            calls: Cell::new(0),
            last_headers: RefCell::new(Vec::new()),
        };

        // 1. Cold store + offline => empty unavailable response (never fails hard).
        let empty_store = MemoryStore::empty();
        let cold = block_on(load_cpi(&offline_http, &empty_store, 1_750_000_000));
        assert!(!cold.cacheable);
        assert_eq!(cold.response.source, "unavailable");
        assert!(cold.response.points.is_empty());
        assert!(
            cold.failure_reason
                .as_deref()
                .is_some_and(|r| r.contains("network unreachable"))
        );

        // 2. Stale cache + offline => returns stale cached series cleanly.
        let cached_bars = parse_fred_cpi_csv(&sample_fred_csv()).expect("valid csv");
        let stale_store = MemoryStore::with_series(PriceSeries::new(
            CPI_STORE_SYMBOL,
            None,
            None,
            cached_bars,
            1_000_000,
        ));
        let warm = block_on(load_cpi(&offline_http, &stale_store, 1_750_000_000));
        assert!(!warm.cacheable);
        assert_eq!(warm.response.source, "stale_cache");
        assert_eq!(warm.response.points.len(), 13);
        assert!(
            warm.failure_reason
                .as_deref()
                .is_some_and(|r| r.contains("network unreachable"))
        );
    }
}
