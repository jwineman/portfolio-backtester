import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Compass,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  wasmEngineClient,
  type OptimizePoint,
  type OptimizeResponse,
  type WeightBound,
} from '../engine/wasmEngineClient';
import { backtestKey, type Backtest } from '../lib/portfolioStore';
import { compileBacktestToPortfolioSpec, formatBacktestLabel } from '../lib/strategyStore';
import {
  buildDefaultBounds,
  buildOptimizedPortfolioDraft,
  getOptimizerObjectiveValue,
  OPTIMIZER_OBJECTIVES,
  optimizerScoreColor,
  sleeveDisplayLabel,
  validateOptimizerBounds,
  type OptimizerAxisMode,
  type OptimizerObjectiveKey,
} from '../lib/view/portfolioOptimizer';
import type { Portfolio, PriceFeedRule, RiskFreeRate } from '../types';
import { formatPct, formatRatio, HOLDING_COLORS } from '../utils';

export interface PortfolioOptimizerCardProps {
  backtests: readonly Backtest[];
  selectedKey: string | null;
  startDate: string | null;
  endDate: string | null;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  initialCapital?: number;
  riskFreeRate?: RiskFreeRate;
  onLoadPortfolio?: (draft: Portfolio, sourceBacktest: Backtest) => void;
  defaultExpanded?: boolean;
  className?: string;
}

const SAMPLE_OPTIONS = [500, 1500, 3000] as const;
const STEP_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Exact' },
  { value: 0.5, label: '0.5%' },
  { value: 1, label: '1%' },
  { value: 5, label: '5%' },
];

type SelectedPointRef =
  | { kind: 'current' }
  | { kind: 'optimum'; id: 'max_sharpe' | 'min_vol' | 'max_calmar' | 'max_sharpe_calmar' }
  | { kind: 'sample'; index: number };

interface ChartDatum {
  x: number;
  y: number;
  color: string;
  label: string;
  point: OptimizePoint;
  ref: SelectedPointRef;
}

function resolveSelectedPoint(
  result: OptimizeResponse | null,
  ref: SelectedPointRef
): { label: string; shortTag: string; point: OptimizePoint } | null {
  if (!result) return null;
  if (ref.kind === 'current') {
    return { label: 'Current Portfolio', shortTag: 'Current', point: result.current };
  }
  if (ref.kind === 'optimum') {
    switch (ref.id) {
      case 'max_sharpe_calmar':
        return {
          label: 'Max Sharpe × Calmar',
          shortTag: 'Sharpe × Calmar',
          point: result.optima.max_sharpe_calmar,
        };
      case 'max_sharpe':
        return {
          label: 'Max Sharpe',
          shortTag: 'Max Sharpe',
          point: result.optima.max_sharpe,
        };
      case 'min_vol':
        return {
          label: 'Min Volatility',
          shortTag: 'Min Vol',
          point: result.optima.min_vol,
        };
      case 'max_calmar':
        return {
          label: 'Max Calmar',
          shortTag: 'Max Calmar',
          point: result.optima.max_calmar,
        };
    }
  }
  const sample = result.samples[ref.index];
  if (!sample) return null;
  return {
    label: `Variation #${ref.index + 1}`,
    shortTag: `Var #${ref.index + 1}`,
    point: sample,
  };
}

function CustomScatterTooltip({
  active,
  payload,
  axisMode,
  sleeveLabels,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: ChartDatum }>;
  axisMode: OptimizerAxisMode;
  sleeveLabels: readonly string[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const datum = payload[0]?.payload;
  if (!datum) return null;
  const { point, label } = datum;
  return (
    <div className="max-w-[260px] rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs shadow-xl">
      <div className="mb-1.5 font-semibold text-white">{label}</div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <span className="text-slate-400">CAGR</span>
        <span className="text-right font-mono text-emerald-300">{formatPct(point.cagr, 2)}</span>
        <span className="text-slate-400">
          {axisMode === 'vol' ? 'Volatility' : 'Max Drawdown'}
        </span>
        <span className="text-right font-mono text-slate-200">
          {axisMode === 'vol'
            ? formatPct(point.volatility, 2)
            : formatPct(point.max_drawdown, 2)}
        </span>
        <span className="text-slate-400">Sharpe</span>
        <span className="text-right font-mono text-slate-200">{formatRatio(point.sharpe)}</span>
        <span className="text-slate-400">Calmar</span>
        <span className="text-right font-mono text-slate-200">{formatRatio(point.calmar)}</span>
        <span className="text-slate-400">Sharpe × Calmar</span>
        <span className="text-right font-mono text-violet-300">
          {formatRatio(point.sharpe_calmar)}
        </span>
      </div>
      <div className="mt-2 border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
        {point.weights_pct
          .map((w, i) => `${sleeveLabels[i] ?? `#${i + 1}`} ${w.toFixed(1)}%`)
          .join(' · ')}
      </div>
    </div>
  );
}

export function PortfolioOptimizerCard({
  backtests,
  selectedKey,
  startDate,
  endDate,
  priceFeedOverrides,
  initialCapital = 10000,
  riskFreeRate = { kind: 'historical' },
  onLoadPortfolio,
  defaultExpanded = false,
  className = '',
}: PortfolioOptimizerCardProps) {
  const activeBacktest = useMemo(
    () =>
      selectedKey ? (backtests.find((bt) => backtestKey(bt) === selectedKey) ?? null) : null,
    [backtests, selectedKey]
  );

  const activePortfolio = useMemo(
    () => (activeBacktest ? compileBacktestToPortfolioSpec(activeBacktest) : null),
    [activeBacktest]
  );

  const activeLabel = useMemo(
    () => (activeBacktest ? formatBacktestLabel(activeBacktest) : null),
    [activeBacktest]
  );

  const sliceSignature = useMemo(
    () =>
      activePortfolio
        ? activePortfolio.slices.map((s) => sleeveDisplayLabel(s)).join('|')
        : '',
    [activePortfolio]
  );

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [bounds, setBounds] = useState<WeightBound[]>(() =>
    buildDefaultBounds(activePortfolio?.slices.length ?? 0)
  );
  const [sampleCount, setSampleCount] = useState<number>(1500);
  const [stepPct, setStepPct] = useState<number>(1);
  const [includeOverlays, setIncludeOverlays] = useState<boolean>(true);
  const [axisMode, setAxisMode] = useState<OptimizerAxisMode>('vol');
  const [colorMetric, setColorMetric] = useState<OptimizerObjectiveKey>('sharpe_calmar');
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OptimizeResponse | null>(null);
  const [selectedRef, setSelectedRef] = useState<SelectedPointRef>({
    kind: 'optimum',
    id: 'max_sharpe_calmar',
  });

  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    setBounds(buildDefaultBounds(activePortfolio?.slices.length ?? 0));
    setResult(null);
    setError(null);
    setElapsedMs(null);
  }, [sliceSignature, activePortfolio?.slices.length]);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  const hasDynamicBaseWeights = useMemo(
    () =>
      Boolean(
        activePortfolio?.strategies?.some(
          (s) => s.kind === 'risk_parity' || s.kind === 'glidepath'
        )
      ),
    [activePortfolio]
  );

  const boundsCheck = useMemo(() => validateOptimizerBounds(bounds), [bounds]);

  const resolvedCapital = activeBacktest?.initial_capital ?? initialCapital;
  const resolvedRiskFreeRate = activeBacktest?.risk_free_rate ?? riskFreeRate;
  const resolvedStartDate = startDate || activeBacktest?.start_date || null;
  const resolvedEndDate = endDate || activeBacktest?.end_date || null;

  const handleUpdateBound = (idx: number, field: 'min_pct' | 'max_pct', raw: string) => {
    const parsed = raw.trim() === '' ? 0 : Number(raw);
    setBounds((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, [field]: parsed } : item))
    );
  };

  const handleCancel = () => {
    requestIdRef.current += 1;
    abortRef.current?.abort();
    wasmEngineClient.resetWorker(new Error('Optimizer run cancelled'));
    setRunning(false);
  };

  const handleRun = async () => {
    if (!activePortfolio || !activeBacktest || !boundsCheck.valid) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestIdRef.current;

    setRunning(true);
    setError(null);

    try {
      const { response, elapsedMs: runMs } = await wasmEngineClient.runLocalOptimizer(
        {
          base_request: {
            portfolio: activePortfolio,
            initial_capital: resolvedCapital,
            risk_free_rate: resolvedRiskFreeRate,
            align_to_benchmarks: false,
            include_benchmarks: false,
            start_date: resolvedStartDate,
            end_date: resolvedEndDate,
            ...(priceFeedOverrides && Object.keys(priceFeedOverrides).length > 0
              ? { price_feeds: priceFeedOverrides }
              : {}),
          },
          bounds,
          sample_count: sampleCount,
          seed: 20260101,
          step_pct: stepPct,
          include_overlays: includeOverlays,
        },
        controller.signal
      );
      if (reqId !== requestIdRef.current || controller.signal.aborted) return;
      setResult(response);
      setElapsedMs(runMs);
      setSelectedRef({ kind: 'optimum', id: 'max_sharpe_calmar' });
    } catch (err) {
      if (reqId !== requestIdRef.current || controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === requestIdRef.current && !controller.signal.aborted) {
        setRunning(false);
      }
    }
  };

  const colorOption = useMemo(
    () =>
      OPTIMIZER_OBJECTIVES.find((o) => o.key === colorMetric) ?? OPTIMIZER_OBJECTIVES[0],
    [colorMetric]
  );

  const chartSeries = useMemo(() => {
    if (!result) return null;
    const xVal = (pt: OptimizePoint) =>
      axisMode === 'vol' ? pt.volatility * 100 : Math.abs(pt.max_drawdown) * 100;
    const yVal = (pt: OptimizePoint) => pt.cagr * 100;

    const scores = result.samples.map((p) => getOptimizerObjectiveValue(p, colorMetric));
    const minScore = scores.length > 0 ? Math.min(...scores) : 0;
    const maxScore = scores.length > 0 ? Math.max(...scores) : 1;

    const cloud: ChartDatum[] = result.samples.map((pt, index) => ({
      x: xVal(pt),
      y: yVal(pt),
      color: optimizerScoreColor(
        getOptimizerObjectiveValue(pt, colorMetric),
        minScore,
        maxScore,
        colorOption.higherBetter
      ),
      label: `Variation #${index + 1}`,
      point: pt,
      ref: { kind: 'sample', index },
    }));

    const frontierPoints = axisMode === 'vol' ? result.vol_frontier : result.dd_frontier;
    const frontierLine = frontierPoints.map((pt) => ({
      x: xVal(pt),
      y: yVal(pt),
    }));

    const pinned: Array<{
      id: string;
      color: string;
      data: ChartDatum[];
    }> = [
      {
        id: 'current',
        color: '#f8fafc',
        data: [
          {
            x: xVal(result.current),
            y: yVal(result.current),
            color: '#f8fafc',
            label: 'Current Portfolio',
            point: result.current,
            ref: { kind: 'current' },
          },
        ],
      },
      {
        id: 'max_sharpe_calmar',
        color: '#a78bfa',
        data: [
          {
            x: xVal(result.optima.max_sharpe_calmar),
            y: yVal(result.optima.max_sharpe_calmar),
            color: '#a78bfa',
            label: 'Max Sharpe × Calmar',
            point: result.optima.max_sharpe_calmar,
            ref: { kind: 'optimum', id: 'max_sharpe_calmar' },
          },
        ],
      },
      {
        id: 'max_sharpe',
        color: '#34d399',
        data: [
          {
            x: xVal(result.optima.max_sharpe),
            y: yVal(result.optima.max_sharpe),
            color: '#34d399',
            label: 'Max Sharpe',
            point: result.optima.max_sharpe,
            ref: { kind: 'optimum', id: 'max_sharpe' },
          },
        ],
      },
      {
        id: 'min_vol',
        color: '#38bdf8',
        data: [
          {
            x: xVal(result.optima.min_vol),
            y: yVal(result.optima.min_vol),
            color: '#38bdf8',
            label: 'Min Volatility',
            point: result.optima.min_vol,
            ref: { kind: 'optimum', id: 'min_vol' },
          },
        ],
      },
      {
        id: 'max_calmar',
        color: '#fbbf24',
        data: [
          {
            x: xVal(result.optima.max_calmar),
            y: yVal(result.optima.max_calmar),
            color: '#fbbf24',
            label: 'Max Calmar',
            point: result.optima.max_calmar,
            ref: { kind: 'optimum', id: 'max_calmar' },
          },
        ],
      },
    ];

    return { cloud, frontierLine, pinned };
  }, [result, axisMode, colorMetric, colorOption.higherBetter]);

  const inspected = useMemo(
    () => resolveSelectedPoint(result, selectedRef),
    [result, selectedRef]
  );

  const handleLoadIntoBuilder = () => {
    if (!inspected || !activePortfolio || !activeBacktest || !onLoadPortfolio) return;
    const draft = buildOptimizedPortfolioDraft(
      activePortfolio,
      inspected.point.weights_pct,
      inspected.shortTag
    );
    onLoadPortfolio(draft, activeBacktest);
  };

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="portfolio-optimizer-panel"
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/60"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Compass className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-white">
                Portfolio Optimizer &amp; Efficient Frontier
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                WASM
              </span>
            </div>
            <p className="truncate text-xs text-slate-400">
              Constrained weight search for Max Sharpe, Min Vol, Max Calmar &amp; Sharpe × Calmar
            </p>
          </div>
        </div>
        {expanded ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div
          id="portfolio-optimizer-panel"
          className="space-y-4 border-t border-slate-800/80 px-4 py-4"
        >
          {!activePortfolio ? (
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-4 text-xs text-slate-400">
              Select a portfolio backtest to optimize its top-level sleeve weights.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300">
                  Target: <span className="font-semibold text-white">{activeLabel}</span>{' '}
                  <span className="text-slate-500">
                    ({activePortfolio.slices.length} top-level sleeves · nested sub-portfolios stay
                    atomic)
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-slate-400">
                    <span>Samples</span>
                    <select
                      value={sampleCount}
                      onChange={(e) => setSampleCount(Number(e.target.value))}
                      disabled={running}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {SAMPLE_OPTIONS.map((n) => (
                        <option key={n} value={n}>
                          {n.toLocaleString()}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5 text-xs text-slate-400">
                    <span>Step</span>
                    <select
                      value={stepPct}
                      onChange={(e) => setStepPct(Number(e.target.value))}
                      disabled={running}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {STEP_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeOverlays}
                      onChange={(e) => setIncludeOverlays(e.target.checked)}
                      disabled={running}
                      className="h-3.5 w-3.5 rounded border-slate-600 accent-emerald-500"
                    />
                    <span>Active strategy overlays</span>
                  </label>

                  {running ? (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleRun()}
                      disabled={!boundsCheck.valid}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Run Optimizer</span>
                    </button>
                  )}
                </div>
              </div>

              {hasDynamicBaseWeights && includeOverlays && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    This portfolio includes a <strong>Risk Parity</strong> or{' '}
                    <strong>Glidepath</strong> overlay, which overrides static target weights
                    dynamically. Turn off <strong>Active strategy overlays</strong> to optimize bare
                    sleeve weights.
                  </span>
                </div>
              )}

              {/* Sleeve bounds table */}
              <div className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
                    Sleeve Weight Bounds (sum = 100%)
                  </span>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className={boundsCheck.valid ? 'text-slate-400' : 'text-rose-300'}>
                      Min {boundsCheck.minSum.toFixed(0)}% · Max {boundsCheck.maxSum.toFixed(0)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setBounds(buildDefaultBounds(activePortfolio.slices.length))}
                      className="inline-flex cursor-pointer items-center gap-1 text-slate-400 transition hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Reset</span>
                    </button>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {activePortfolio.slices.map((slice, idx) => {
                    const b = bounds[idx] ?? { min_pct: 0, max_pct: 100 };
                    const label = sleeveDisplayLabel(slice);
                    return (
                      <div
                        key={`${label}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: HOLDING_COLORS[idx % HOLDING_COLORS.length],
                            }}
                          />
                          <span className="truncate font-medium text-slate-100">{label}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <input
                            type="number"
                            aria-label={`${label} minimum weight percent`}
                            min={0}
                            max={100}
                            step={1}
                            value={b.min_pct}
                            onChange={(e) => handleUpdateBound(idx, 'min_pct', e.target.value)}
                            className="w-12 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                          />
                          <span className="text-slate-600">–</span>
                          <input
                            type="number"
                            aria-label={`${label} maximum weight percent`}
                            min={0}
                            max={100}
                            step={1}
                            value={b.max_pct}
                            onChange={(e) => handleUpdateBound(idx, 'max_pct', e.target.value)}
                            className="w-12 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                          />
                          <span className="text-[10px] text-slate-500">%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {boundsCheck.error && (
                  <p className="mt-2 text-xs text-rose-300" role="alert">
                    {boundsCheck.error}
                  </p>
                )}
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {running && (
                <div className="flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900/40 px-4 py-8 text-xs text-slate-300">
                  Running {sampleCount.toLocaleString()} full-fidelity Rust WASM simulations +
                  coordinate polish off the main thread…
                </div>
              )}

              {result && chartSeries && !running && (
                <div className="space-y-4">
                  {/* Optimal portfolio cards */}
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {(
                      [
                        {
                          id: 'max_sharpe_calmar',
                          title: 'Max Sharpe × Calmar',
                          color: 'border-violet-500/40',
                          dot: '#a78bfa',
                          primary: formatRatio(result.optima.max_sharpe_calmar.sharpe_calmar),
                          pt: result.optima.max_sharpe_calmar,
                        },
                        {
                          id: 'max_sharpe',
                          title: 'Max Sharpe',
                          color: 'border-emerald-500/40',
                          dot: '#34d399',
                          primary: formatRatio(result.optima.max_sharpe.sharpe),
                          pt: result.optima.max_sharpe,
                        },
                        {
                          id: 'min_vol',
                          title: 'Min Volatility',
                          color: 'border-sky-500/40',
                          dot: '#38bdf8',
                          primary: formatPct(result.optima.min_vol.volatility, 2),
                          pt: result.optima.min_vol,
                        },
                        {
                          id: 'max_calmar',
                          title: 'Max Calmar',
                          color: 'border-amber-500/40',
                          dot: '#fbbf24',
                          primary: formatRatio(result.optima.max_calmar.calmar),
                          pt: result.optima.max_calmar,
                        },
                      ] as const
                    ).map((card) => {
                      const isActive =
                        selectedRef.kind === 'optimum' && selectedRef.id === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() => setSelectedRef({ kind: 'optimum', id: card.id })}
                          className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                            isActive
                              ? `${card.color} bg-slate-900 shadow-md`
                              : 'border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900/80'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-[11px] text-slate-300">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: card.dot }}
                            />
                            <span className="font-medium">{card.title}</span>
                          </div>
                          <div className="mt-1 font-mono text-lg font-semibold text-white">
                            {card.primary}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-slate-400">
                            <span>CAGR {formatPct(card.pt.cagr, 1)}</span>
                            <span>Vol {formatPct(card.pt.volatility, 1)}</span>
                            <span>DD {formatPct(card.pt.max_drawdown, 1)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Frontier chart controls + scatter */}
                  <div className="rounded-xl border border-slate-800/80 bg-slate-900/40 p-3">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setAxisMode('vol')}
                          className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                            axisMode === 'vol'
                              ? 'bg-emerald-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Volatility vs CAGR
                        </button>
                        <button
                          type="button"
                          onClick={() => setAxisMode('dd')}
                          className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                            axisMode === 'dd'
                              ? 'bg-emerald-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Max Drawdown vs CAGR
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                        <label className="flex items-center gap-1.5">
                          <span>Color by</span>
                          <select
                            value={colorMetric}
                            onChange={(e) =>
                              setColorMetric(e.target.value as OptimizerObjectiveKey)
                            }
                            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                          >
                            {OPTIMIZER_OBJECTIVES.map((opt) => (
                              <option key={opt.key} value={opt.key}>
                                {opt.shortLabel}
                              </option>
                            ))}
                          </select>
                        </label>
                        <span>
                          {result.start_date} → {result.end_date} ({result.samples.length}{' '}
                          variations
                          {elapsedMs !== null ? ` · ${(elapsedMs / 1000).toFixed(2)}s` : ''})
                        </span>
                      </div>
                    </div>

                    <div className="h-[340px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ScatterChart margin={{ top: 12, right: 16, bottom: 20, left: 8 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                          <XAxis
                            type="number"
                            dataKey="x"
                            domain={['auto', 'auto']}
                            tick={{ fill: '#94a3b8', fontSize: 11 }}
                            tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                            label={{
                              value:
                                axisMode === 'vol'
                                  ? 'Annualized Volatility (%)'
                                  : 'Max Drawdown Magnitude (%)',
                              position: 'insideBottom',
                              offset: -10,
                              fill: '#94a3b8',
                              fontSize: 11,
                            }}
                          />
                          <YAxis
                            type="number"
                            dataKey="y"
                            domain={['auto', 'auto']}
                            tick={{ fill: '#94a3b8', fontSize: 11 }}
                            tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                            label={{
                              value: 'CAGR (%)',
                              angle: -90,
                              position: 'insideLeft',
                              fill: '#94a3b8',
                              fontSize: 11,
                            }}
                          />
                          <ZAxis range={[20, 20]} />
                          <Tooltip
                            cursor={{ strokeDasharray: '3 3', stroke: '#475569' }}
                            content={
                              <CustomScatterTooltip
                                axisMode={axisMode}
                                sleeveLabels={result.sleeves.map((s) => s.label)}
                              />
                            }
                          />
                          <Scatter
                            name="Sampled Variations"
                            data={chartSeries.cloud}
                            fillOpacity={0.62}
                            isAnimationActive={false}
                            onClick={(entry) => {
                              const payload = entry?.payload as ChartDatum | undefined;
                              if (payload) {
                                setSelectedRef(payload.ref);
                              }
                            }}
                            shape={(props: unknown) => {
                              const p = props as {
                                cx?: number;
                                cy?: number;
                                payload?: ChartDatum;
                              };
                              if (p.cx === undefined || p.cy === undefined || !p.payload) {
                                return <g />;
                              }
                              return (
                                <circle
                                  cx={p.cx}
                                  cy={p.cy}
                                  r={3}
                                  fill={p.payload.color}
                                  fillOpacity={0.65}
                                  className="cursor-pointer"
                                />
                              );
                            }}
                          />
                          <Scatter
                            name="Efficient Frontier"
                            data={chartSeries.frontierLine}
                            line={{ stroke: '#34d399', strokeWidth: 2 }}
                            lineType="joint"
                            fill="#34d399"
                            isAnimationActive={false}
                            shape={() => <g />}
                          />
                          {chartSeries.pinned.map((group) => (
                            <Scatter
                              key={group.id}
                              name={group.data[0]?.label ?? group.id}
                              data={group.data}
                              fill={group.color}
                              isAnimationActive={false}
                              onClick={(entry) => {
                                const payload = entry?.payload as ChartDatum | undefined;
                                if (payload) {
                                  setSelectedRef(payload.ref);
                                }
                              }}
                              shape={(props: unknown) => {
                                const p = props as { cx?: number; cy?: number };
                                if (p.cx === undefined || p.cy === undefined) return <g />;
                                return (
                                  <circle
                                    cx={p.cx}
                                    cy={p.cy}
                                    r={group.id === 'current' ? 6 : 6.5}
                                    fill={group.color}
                                    stroke="#020617"
                                    strokeWidth={2}
                                    className="cursor-pointer"
                                  />
                                );
                              }}
                            />
                          ))}
                        </ScatterChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full border border-slate-900 bg-slate-100" />
                          Current
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full bg-violet-400" />
                          Max Sharpe × Calmar
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                          Max Sharpe
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
                          Min Vol
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                          Max Calmar
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-0.5 w-4 rounded bg-emerald-400" />
                          Efficient Frontier
                        </span>
                      </div>
                      <span>
                        {result.effective_overlays_included
                          ? `Overlays included (${result.rebalance_label})`
                          : `Bare sleeve weights (${result.rebalance_label})`}
                      </span>
                    </div>
                  </div>

                  {/* Selected point inspector */}
                  {inspected && (
                    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-white">{inspected.label}</div>
                          <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-400">
                            <span>
                              CAGR{' '}
                              <span className="font-mono text-emerald-300">
                                {formatPct(inspected.point.cagr, 2)}
                              </span>
                            </span>
                            <span>
                              Vol{' '}
                              <span className="font-mono text-slate-200">
                                {formatPct(inspected.point.volatility, 2)}
                              </span>
                            </span>
                            <span>
                              Max DD{' '}
                              <span className="font-mono text-rose-300">
                                {formatPct(inspected.point.max_drawdown, 2)}
                              </span>
                            </span>
                            <span>
                              Sharpe{' '}
                              <span className="font-mono text-slate-200">
                                {formatRatio(inspected.point.sharpe)}
                              </span>
                            </span>
                            <span>
                              Calmar{' '}
                              <span className="font-mono text-slate-200">
                                {formatRatio(inspected.point.calmar)}
                              </span>
                            </span>
                            <span>
                              Sharpe × Calmar{' '}
                              <span className="font-mono text-violet-300">
                                {formatRatio(inspected.point.sharpe_calmar)}
                              </span>
                            </span>
                          </div>
                        </div>

                        {onLoadPortfolio && (
                          <button
                            type="button"
                            onClick={handleLoadIntoBuilder}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
                          >
                            <span>Load into Builder</span>
                            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {result.sleeves.map((sleeve, idx) => {
                          const w = inspected.point.weights_pct[idx] ?? 0;
                          const delta = w - sleeve.current_weight_pct;
                          return (
                            <div
                              key={`${sleeve.label}-${idx}`}
                              className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-2.5 py-2"
                            >
                              <div className="flex items-center justify-between text-xs">
                                <span className="truncate font-medium text-slate-100">
                                  {sleeve.label}
                                </span>
                                <span className="font-mono text-white">
                                  {w.toFixed(stepPct === 0 ? 2 : 1)}%
                                  {Math.abs(delta) >= 0.05 && (
                                    <span
                                      className={`ml-1 text-[10px] ${
                                        delta > 0 ? 'text-emerald-400' : 'text-rose-400'
                                      }`}
                                    >
                                      ({delta > 0 ? '+' : ''}
                                      {delta.toFixed(1)}%)
                                    </span>
                                  )}
                                </span>
                              </div>
                              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.max(0, Math.min(100, w))}%`,
                                    backgroundColor: HOLDING_COLORS[idx % HOLDING_COLORS.length],
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
