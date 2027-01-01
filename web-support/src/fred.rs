//! Shared FRED (`fred.stlouisfed.org`) public CSV download and parsing helpers reused by both
//! US CPI (`CPIAUCSL`) and daily constant-maturity Treasury yields (`DGS*`).

use crate::http::HttpRequest;
use backtester_core::models::DailyBar;

/// Honest descriptive User-Agent accepted by FRED's Akamai edge on both HTTP/1.1 and HTTP/2.
/// Short bare tokens like `"portfolio-backtester/1.0"` trigger HTTP/2 `INTERNAL_ERROR` / HTTP/1.1
/// stalls on `fred.stlouisfed.org`.
pub const FRED_USER_AGENT: &str = "Mozilla/5.0 (compatible; PortfolioBacktester/1.0; +https://github.com/jwineman/portfolio-backtester)";

/// Standard `Accept` header for FRED `fredgraph.csv` downloads.
pub const FRED_CSV_ACCEPT: &str = "text/csv,text/plain,*/*";

/// Builds a bounded HTTP GET request for a FRED `fredgraph.csv` series.
#[must_use]
pub fn build_fred_csv_request(series_id: &str, max_body_bytes: usize) -> HttpRequest {
    HttpRequest::get(
        format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"),
        max_body_bytes,
    )
    .with_header("Accept", FRED_CSV_ACCEPT)
    .with_header("User-Agent", FRED_USER_AGENT)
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

/// Parses FRED's public `fredgraph.csv` format (`observation_date,<SERIES>` or `DATE,<SERIES>`)
/// into chronologically sorted, deduplicated [`DailyBar`] records.
///
/// Missing-value markers (`.` or empty fields) and non-finite entries are skipped.
/// When `allow_zero` is `false`, non-positive values are skipped (e.g., CPI index levels).
/// When `allow_zero` is `true`, zero values are preserved (e.g., ZIRP Treasury yields).
///
/// # Errors
/// Returns an error message if fewer than `min_points` valid observations are parsed.
pub fn parse_fred_csv(
    csv: &str,
    series_label: &str,
    min_points: usize,
    allow_zero: bool,
) -> Result<Vec<DailyBar>, String> {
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
        let valid_value = if allow_zero {
            value >= 0.0
        } else {
            value > 0.0
        };
        if !value.is_finite() || !valid_value {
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

    if deduped.len() < min_points {
        return Err(format!(
            "Parsed only {} valid {series_label} observations (minimum {min_points})",
            deduped.len()
        ));
    }
    Ok(deduped)
}
