import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { computeCalendarYearReturns } from '../lib/view/quantMetrics';
import type { CommonBacktestView } from '../types';
import { formatPct, resolveEntryColors } from '../utils';

interface AnnualReturnsChartProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  className?: string;
}

interface AnnualTooltipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string | null;
  color?: string;
  payload?: {
    label?: string;
    isPartial?: boolean;
    periodStart?: string;
    periodEnd?: string;
    [ticker: string]: string | number | boolean | null | undefined;
  };
}

interface AnnualReturnsTooltipProps {
  active?: boolean;
  payload?: readonly AnnualTooltipEntry[];
  label?: string | number;
  visibleEntries: CommonBacktestView['entries'];
  entryColors: ReadonlyMap<string, string>;
}

const UTC_SHORT_DATE = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const UTC_SHORT_DATE_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function formatShortDateSpan(startIso: string, endIso: string): string {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return `${startIso} – ${endIso}`;
  }
  const sameYear = startIso.slice(0, 4) === endIso.slice(0, 4);
  const startText = sameYear
    ? UTC_SHORT_DATE.format(new Date(startMs))
    : UTC_SHORT_DATE_YEAR.format(new Date(startMs));
  const endText = UTC_SHORT_DATE_YEAR.format(new Date(endMs));
  return `${startText} – ${endText}`;
}

function AnnualReturnsTooltip({
  active,
  payload,
  label,
  visibleEntries,
  entryColors,
}: AnnualReturnsTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const row = payload[0]?.payload;
  const items = visibleEntries
    .map((entry) => {
      const raw = row?.[entry.ticker];
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      return {
        ticker: entry.ticker,
        name: entry.label,
        color: entryColors.get(entry.ticker) ?? '#94a3b8',
        value: val,
      };
    })
    .sort((a, b) => {
      if (a.value === null && b.value === null) return 0;
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      return b.value - a.value;
    });

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5">
        <div className="font-mono text-xs font-semibold text-slate-200">
          {String(label)}
        </div>
        {row?.isPartial && row.periodStart && row.periodEnd && (
          <div className="mt-0.5 text-[11px] text-slate-400">
            {formatShortDateSpan(row.periodStart, row.periodEnd)}
          </div>
        )}
      </div>
      <div className="space-y-1">
        {items.map((item) => (
          <div
            key={item.ticker}
            className="flex items-center justify-between gap-4 text-xs"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-mono text-slate-300">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              <span className="truncate">{item.name}</span>
            </span>
            {item.value === null ? (
              <span className="tabular-nums font-mono font-medium text-slate-500">—</span>
            ) : (
              <span
                className={`tabular-nums font-mono font-medium ${
                  item.value >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {formatPct(item.value / 100, 1, true)}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AnnualReturnsChart({
  data,
  hidden,
  className = '',
}: AnnualReturnsChartProps) {
  const [expanded, setExpanded] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const rows = useMemo(
    () =>
      computeCalendarYearReturns(
        data.series,
        visibleEntries.map((entry) => entry.ticker)
      ),
    [data.series, visibleEntries]
  );

  const chartData = useMemo(
    () =>
      rows.map((r) => {
        const record: Record<string, string | number | boolean | null> = {
          year: r.year,
          label: r.label,
          isPartial: r.isPartial,
          periodStart: r.periodStart,
          periodEnd: r.periodEnd,
        };
        for (const entry of visibleEntries) {
          const val = r.returns[entry.ticker];
          record[entry.ticker] = val === null || val === undefined ? null : val * 100;
        }
        return record;
      }),
    [rows, visibleEntries]
  );

  const minChartWidthPx = useMemo(() => {
    if (rows.length === 0) return 0;
    const perYearWidth = Math.max(52, visibleEntries.length * 14 + 20);
    return rows.length * perYearWidth;
  }, [rows.length, visibleEntries.length]);

  useEffect(() => {
    if (!expanded) return;
    const el = scrollContainerRef.current;
    if (el && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [expanded, rows.length, visibleEntries.length]);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="annual-returns-chart-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Annual Returns
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Calendar-year time-weighted returns (TWR)
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-xs font-medium text-slate-300">
          {expanded ? (
            <>
              Hide
              <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              Show
              <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div
          id="annual-returns-chart-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {visibleEntries.length === 0 || rows.length === 0 ? (
            <div className="flex h-[200px] items-center justify-center text-xs text-slate-400">
              {visibleEntries.length === 0
                ? 'Enable at least one series above to compare annual returns.'
                : 'Not enough data in this window to compute annual returns.'}
            </div>
          ) : (
            <>
              <div ref={scrollContainerRef} className="w-full overflow-x-auto pb-1">
                <div
                  className="h-[260px] w-full"
                  style={{ minWidth: minChartWidthPx > 0 ? `${minChartWidthPx}px` : undefined }}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={chartData}
                      margin={{ top: 10, right: 12, left: 4, bottom: 4 }}
                      barGap={3}
                      barCategoryGap="22%"
                    >
                      <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        stroke="#64748b"
                        tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                        tickMargin={8}
                        interval={0}
                      />
                      <YAxis
                        stroke="#64748b"
                        tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                        width={60}
                        tickFormatter={(v: number) => `${v.toFixed(0)}%`}
                      />
                      <ReferenceLine y={0} stroke="#475569" strokeWidth={1.25} />
                      <Tooltip
                        cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                        content={({ active, payload, label }) => (
                          <AnnualReturnsTooltip
                            active={active}
                            payload={payload as readonly AnnualTooltipEntry[] | undefined}
                            label={label}
                            visibleEntries={visibleEntries}
                            entryColors={entryColors}
                          />
                        )}
                      />

                      {visibleEntries.map((entry) => (
                        <Bar
                          key={entry.ticker}
                          dataKey={entry.ticker}
                          name={entry.label}
                          fill={entryColors.get(entry.ticker) ?? '#94a3b8'}
                          maxBarSize={28}
                          radius={[2, 2, 0, 0]}
                          isAnimationActive={false}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 border-t border-slate-800/60 pt-3">
                {visibleEntries.map((entry) => (
                  <div
                    key={entry.ticker}
                    className="flex items-center gap-1.5 font-mono text-[11px] text-slate-300"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: entryColors.get(entry.ticker) ?? '#94a3b8' }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{entry.label}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
