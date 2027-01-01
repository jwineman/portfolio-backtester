/**
 * Pure client-side math for estimating annual portfolio/benchmark dividend income
 * and Yield on Cost (YoC) from sparse daily `benchmark_divs` yields.
 */

export type IncomeSeriesPoint = {
  readonly date: string;
  readonly benchmarks: Readonly<Record<string, number>>;
  readonly benchmark_divs?: Readonly<Record<string, number>>;
};

export interface AnnualIncomeRow {
  year: string;
  label: string;
  isPartial: boolean;
  periodStart: string;
  periodEnd: string;
  /** Estimated total dollar dividend income earned during the calendar year. */
  annualIncome: number;
  /** Number of dates with a strictly positive `div_yield` recorded in this year. */
  payoutCount: number;
  /** `annualIncome / initialCapital` (`0` when `initialCapital <= 0`). */
  yieldOnCost: number;
  /** YoY growth vs. the prior full calendar year (`null` for partial years, first year, or zero base). */
  yoyGrowth: number | null;
}

export interface AnnualIncomeSummary {
  rows: AnnualIncomeRow[];
  /** Sum of estimated dividend income across all calendar years in the window. */
  totalIncome: number;
  /** Average annual income across full years (falls back to all years when none are full). */
  avgAnnualIncome: number;
  /** Yield on Cost of the latest full year (falls back to the latest row when none are full). */
  latestYieldOnCost: number;
  /** Label of the year corresponding to `latestYieldOnCost`, or `null` when empty. */
  latestYieldOnCostLabel: string | null;
  /** True when at least one positive dividend distribution was observed. */
  hasDividends: boolean;
}

interface YearBucket {
  year: string;
  firstDate: string;
  lastDate: string;
  income: number;
  payoutCount: number;
}

/**
 * Computes estimated calendar-year dollar dividend income (`value_t * div_yield_t`),
 * Yield on Cost (`annualIncome / initialCapital`), and YoY income growth for `ticker`.
 */
export function computeAnnualIncomeSeries(
  series: readonly IncomeSeriesPoint[],
  ticker: string,
  initialCapital: number
): AnnualIncomeSummary {
  const empty: AnnualIncomeSummary = {
    rows: [],
    totalIncome: 0,
    avgAnnualIncome: 0,
    latestYieldOnCost: 0,
    latestYieldOnCostLabel: null,
    hasDividends: false,
  };

  if (!ticker || series.length === 0) return empty;

  const safeCapital = Number.isFinite(initialCapital) && initialCapital > 0 ? initialCapital : 0;
  const buckets = new Map<string, YearBucket>();

  for (const pt of series) {
    if (!pt.date || pt.date.length < 4) continue;
    const value = pt.benchmarks[ticker];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;

    const year = pt.date.slice(0, 4);
    let bucket = buckets.get(year);
    if (!bucket) {
      bucket = {
        year,
        firstDate: pt.date,
        lastDate: pt.date,
        income: 0,
        payoutCount: 0,
      };
      buckets.set(year, bucket);
    } else {
      if (pt.date < bucket.firstDate) bucket.firstDate = pt.date;
      if (pt.date > bucket.lastDate) bucket.lastDate = pt.date;
    }

    const divYield = pt.benchmark_divs?.[ticker];
    if (typeof divYield === 'number' && Number.isFinite(divYield) && divYield > 0) {
      bucket.income += value * divYield;
      bucket.payoutCount += 1;
    }
  }

  if (buckets.size === 0) return empty;

  const sortedBuckets = [...buckets.values()].sort((a, b) => a.year.localeCompare(b.year));
  const rows: AnnualIncomeRow[] = [];

  let prevFullYearIncome: number | null = null;
  let totalIncome = 0;
  let fullYearIncome = 0;
  let fullYearCount = 0;
  let latestFullRow: AnnualIncomeRow | null = null;

  for (let i = 0; i < sortedBuckets.length; i++) {
    const bucket = sortedBuckets[i];
    const isOpeningYear = i === 0;
    const isFinalYear = i === sortedBuckets.length - 1;
    const isPartialStart = isOpeningYear && bucket.firstDate > `${bucket.year}-01-07`;
    const isPartialEnd = isFinalYear && bucket.lastDate < `${bucket.year}-12-26`;
    const isPartial = isPartialStart || isPartialEnd;

    let label = bucket.year;
    if (isPartialStart) {
      label = `${bucket.year}*`;
    } else if (isPartialEnd) {
      label = `${bucket.year} YTD`;
    }

    const annualIncome = bucket.income;
    const yieldOnCost = safeCapital > 0 ? annualIncome / safeCapital : 0;
    const yoyGrowth =
      !isPartial && prevFullYearIncome !== null && prevFullYearIncome > 0
        ? annualIncome / prevFullYearIncome - 1
        : null;

    const row: AnnualIncomeRow = {
      year: bucket.year,
      label,
      isPartial,
      periodStart: bucket.firstDate,
      periodEnd: bucket.lastDate,
      annualIncome,
      payoutCount: bucket.payoutCount,
      yieldOnCost,
      yoyGrowth,
    };

    rows.push(row);
    totalIncome += annualIncome;

    if (!isPartial) {
      prevFullYearIncome = annualIncome;
      fullYearIncome += annualIncome;
      fullYearCount += 1;
      latestFullRow = row;
    }
  }

  const avgAnnualIncome =
    fullYearCount > 0 ? fullYearIncome / fullYearCount : totalIncome / rows.length;
  const latestYocSource = latestFullRow ?? rows[rows.length - 1];

  return {
    rows,
    totalIncome,
    avgAnnualIncome,
    latestYieldOnCost: latestYocSource.yieldOnCost,
    latestYieldOnCostLabel: latestYocSource.label,
    hasDividends: totalIncome > 0,
  };
}
