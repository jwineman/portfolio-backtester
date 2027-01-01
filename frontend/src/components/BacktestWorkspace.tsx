import {
  AlertCircle,
  CalendarClock,
  ChevronDown,
  LayoutDashboard,
  ShieldAlert,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBacktestWorkspace } from '../context/BacktestWorkspaceContext';
import {
  pathForBacktestTab,
  type BacktestTab,
} from '../lib/chartUrlState';
import { resolveBacktestBenchmarkTicker, type Backtest } from '../lib/domain/backtest';
import { makePortfolioFormRowId, type PortfolioFormRow } from '../lib/portfolioFormState';
import { portfolioKey } from '../lib/domain/portfolio';
import type { Portfolio } from '../types';
import {
  buildDailyCpiInterpolator,
  computeCumulativeInflation,
  deflateCommonBacktestView,
  fetchCpiSeries,
  type CpiApiResponse,
  type CpiLoadStatus,
  type InflationMode,
} from '../lib/view/inflation';
import { resolveEntryColors } from '../utils';
import { AppLink } from './AppLink';
import { AnnualIncomeCard } from './AnnualIncomeCard';
import { AssetAttributionCard } from './AssetAttributionCard';
import { BacktestWindowStrip } from './BacktestWindowStrip';
import { CandidateScreenerCard } from './CandidateScreenerCard';
import { CorrelationMatrixCard } from './CorrelationMatrixCard';
import { DrawdownChart } from './DrawdownChart';
import { DrawdownEpisodesCard } from './DrawdownEpisodesCard';
import { EquityChart } from './EquityChart';
import { DateRangeBarControl } from './equity-chart/EquityChartDateRangeBar';
import { SeriesPillsBar } from './equity-chart/EquityChartSeriesPills';
import { InflationModeToggle } from './equity-chart/EquityChartToolbar';
import { ExportBacktestMenu } from './ExportBacktestMenu';
import { FactorRegressionCard } from './FactorRegressionCard';
import { MetricsTable } from './MetricsTable';
import { MonteCarloCard } from './MonteCarloCard';
import { PortfolioBuilder } from './PortfolioBuilder';
import { PortfolioOptimizerCard } from './PortfolioOptimizerCard';
import { RebalanceHistory } from './RebalanceHistory';
import { RebalanceSensitivityCard } from './RebalanceSensitivityCard';
import { ReturnsAnalysisCard } from './ReturnsAnalysisCard';
import { RetirementStatsCard } from './RetirementStatsCard';
import { RollingMetricsCard } from './RollingMetricsCard';
import { StrategyGridSearchCard } from './StrategyGridSearchCard';
import { StressTestsCard } from './StressTestsCard';
import { StrategyKpiStrip } from './StrategyKpiStrip';
import { ExposureAllocationSection } from './StrategyTelemetryChart';

const TaxEstimateCard = lazy(() =>
  import('./TaxEstimateCard').then((m) => ({ default: m.TaxEstimateCard }))
);

function SectionLoadingFallback() {
  return (
    <div className="flex h-36 items-center justify-center rounded-2xl border border-slate-800/80 bg-slate-900/50 text-xs text-slate-400">
      Loading view…
    </div>
  );
}

const BACKTEST_TABS: ReadonlyArray<{
  id: BacktestTab;
  label: string;
  Icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { id: 'returns', label: 'Returns', Icon: TrendingUp },
  { id: 'risk', label: 'Risk', Icon: ShieldAlert },
  { id: 'tools', label: 'Tools', Icon: Wrench },
  { id: 'planning', label: 'Planning', Icon: CalendarClock },
];

export function BacktestWorkspace() {
  const { state, actions } = useBacktestWorkspace();
  const {
    backtestTab,
    currentSearch,
    pickerPortfolios,
    strategies,
    backtestKeys,
    priceFeedOverrides,
    loading,
    loadingBacktest,
    error,
    backtestErrors,
    config,
    builderExpanded,
    hiddenSeries,
    scale,
    chartDateRange,
    dcaChartMode,
    showRebalances,
    activeBacktestKey,
    taxInputs,
    taxSettings,
    commonView,
    chartView,
    availableDateBounds,
    visibleStrategyOptions,
    selectedStrategy,
    selectedSnapshot,
    selectedRebalancePortfolio,
    activeRebalancePortfolioKey,
    selectedExposureFlags,
    activeRebalanceFilter,
    chartStrategyFilterOptions,
    rebalanceChartMarkers,
    selectedRebalanceDates,
    telemetryChartDates,
    activeAvgRfPct,
    activeDcaSummary,
    windowStripMeta,
    refBenchmark,
    refBenchLabel,
  } = state;

  const [inflationMode, setInflationMode] = useState<InflationMode>('nominal');
  const [cpiData, setCpiData] = useState<CpiApiResponse | null>(null);
  const [cpiStatus, setCpiStatus] = useState<CpiLoadStatus>('idle');
  const cpiFetchInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleLoadOptimizedPortfolio = useCallback(
    (draft: Portfolio, sourceBacktest: Backtest) => {
      const rows: PortfolioFormRow[] = draft.slices.map((slice) => {
        if (slice.kind === 'ticker') {
          return {
            id: makePortfolioFormRowId(),
            kind: 'ticker',
            ticker: slice.symbol,
            weight: String(Number(slice.weight.toFixed(4))),
          };
        }
        return {
          id: makePortfolioFormRowId(),
          kind: 'portfolio',
          ticker: slice.portfolio.name,
          portfolioKey: portfolioKey(slice.portfolio),
          weight: String(Number(slice.weight.toFixed(4))),
        };
      });
      actions.setPortfolioFormState({
        mode: { kind: 'create' },
        portfolioName: draft.name,
        rows,
        nativeStrategies: draft.strategies ?? [],
      });
      actions.setConfig((prev) => ({
        ...prev,
        benchmarkTicker: resolveBacktestBenchmarkTicker(sourceBacktest),
        initialCapital: String(sourceBacktest.initial_capital),
        riskFreeRate: sourceBacktest.risk_free_rate,
      }));
      actions.handleOpenCreateBacktest();
    },
    [actions]
  );

  const handleChangeInflationMode = useCallback(
    (nextMode: InflationMode) => {
      setInflationMode(nextMode);
      if (nextMode !== 'real' || cpiStatus === 'ready' || cpiFetchInFlightRef.current) {
        return;
      }
      cpiFetchInFlightRef.current = true;
      setCpiStatus('loading');
      void fetchCpiSeries().then((res) => {
        cpiFetchInFlightRef.current = false;
        if (!mountedRef.current) return;
        if (res.points.length > 0) {
          setCpiData(res);
          setCpiStatus('ready');
        } else {
          setCpiStatus('unavailable');
        }
      });
    },
    [cpiStatus]
  );

  const isMoneyWeightedActive =
    dcaChartMode === 'dollar' &&
    Boolean(selectedSnapshot?.dca_summary?.money_weighted_metrics || activeDcaSummary);

  const effectiveView = useMemo(
    () =>
      inflationMode === 'real' && cpiData && cpiData.points.length > 0 && commonView
        ? deflateCommonBacktestView(commonView, cpiData.points, {
            isMoneyWeighted: isMoneyWeightedActive,
          })
        : commonView,
    [inflationMode, cpiData, commonView, isMoneyWeightedActive]
  );

  const effectiveChartView = useMemo(() => {
    if (!effectiveView) return chartView;
    if (!chartView) return effectiveView;
    if (effectiveView === commonView) return chartView;
    return {
      ...effectiveView,
      ...(chartView.activeRebalanceDates
        ? { activeRebalanceDates: chartView.activeRebalanceDates }
        : {}),
      ...(chartView.activeRebalanceCount !== undefined
        ? { activeRebalanceCount: chartView.activeRebalanceCount }
        : {}),
    };
  }, [effectiveView, chartView, commonView]);

  const effectiveSelectedStrategy = useMemo(() => {
    if (!selectedStrategy || !effectiveView || effectiveView === commonView) return selectedStrategy;
    const entry = effectiveView.entries.find((e) => e.ticker === selectedStrategy.key);
    return entry ? { ...selectedStrategy, metrics: entry.metrics } : selectedStrategy;
  }, [selectedStrategy, effectiveView, commonView]);

  const effectiveRefBenchmark = useMemo(() => {
    if (!refBenchmark || !effectiveView || effectiveView === commonView) return refBenchmark;
    const entry = effectiveView.entries.find(
      (e) => e.kind === 'benchmark' && e.ticker === refBenchmark.ticker
    );
    return entry ? { ...refBenchmark, metrics: entry.metrics } : refBenchmark;
  }, [refBenchmark, effectiveView, commonView]);

  const cumulativeInflationPct = useMemo(() => {
    if (inflationMode !== 'real' || !cpiData || !effectiveView) return null;
    const interp = buildDailyCpiInterpolator(cpiData.points);
    if (!interp) return null;
    return computeCumulativeInflation(interp, effectiveView.start_date, effectiveView.end_date);
  }, [inflationMode, cpiData, effectiveView]);

  const hoistedSeriesMeta = useMemo(() => {
    const view = effectiveView ?? commonView;
    if (!view) return [];
    const entryColors = resolveEntryColors(view.entries);
    return view.entries.map((entry) => ({
      key: entry.ticker,
      label: entry.label,
      color: entryColors.get(entry.ticker) ?? '#94a3b8',
      isCustomBacktest: entry.kind === 'backtest',
    }));
  }, [effectiveView, commonView]);

  const activeData = effectiveChartView ?? effectiveView ?? commonView;
  const limiterSeriesKey = windowStripMeta.chartStartLimiter?.seriesKey;
  const handleHideLimitingSeries = limiterSeriesKey
    ? () => actions.handleToggleChartSeries(limiterSeriesKey)
    : undefined;

  return (
    <>
      <PortfolioBuilder
        config={config}
        onChange={actions.setConfig}
        onRun={() => void actions.handleRunBacktest()}
        loading={loadingBacktest}
        portfolios={pickerPortfolios}
        strategies={strategies}
        onManagePortfolios={() => actions.navigateToPage('portfolios')}
        onManageStrategies={() => actions.navigateToPage('strategies')}
        expanded={builderExpanded}
        onExpandedChange={actions.setBuilderExpanded}
      />

      <section className="space-y-6">
        {(error || backtestErrors.length > 0) && (
          <div className="flex items-start justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
              <div>
                <p className="font-semibold text-rose-100">Backtest Error</p>
                {error && <p className="mt-0.5 text-xs text-rose-200/90">{error}</p>}
                {backtestErrors.map((item) => (
                  <p key={item.specKey} className="mt-0.5 text-xs text-rose-200/90">
                    <span className="font-medium text-rose-100">{item.label}:</span> {item.message}
                  </p>
                ))}
              </div>
            </div>
            {backtestErrors.length > 0 && (
              <button
                type="button"
                onClick={() => actions.retryFailedBacktests()}
                className="shrink-0 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 transition hover:bg-rose-500/30"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {!commonView && loading && (
          <div className="flex h-72 flex-col items-center justify-center rounded-2xl border border-slate-800/80 bg-slate-900/50 text-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
            <p className="mt-4 text-sm font-medium text-slate-200">
              Syncing daily history &amp; loading benchmarks…
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Fetching full daily closing prices from Yahoo Finance into cache
            </p>
          </div>
        )}

        {commonView && activeData && (
          <>
            <div
              id="growth-chart-section"
              className="scroll-mt-20 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-5 shadow-xl shadow-black/30"
            >
              {/* Shared controls hoisted above the 5-tab bar */}
              <div className="space-y-3 border-b border-slate-800/80 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {visibleStrategyOptions.length > 0 && selectedStrategy && (
                      <div className="flex w-full max-w-md items-center gap-2">
                        <label
                          htmlFor="active-backtest-select"
                          className="shrink-0 text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
                        >
                          Backtest
                        </label>
                        <div className="relative min-w-0 flex-1">
                          <select
                            id="active-backtest-select"
                            aria-label="Selected backtest"
                            value={selectedStrategy.key}
                            onChange={(e) => actions.handleSelectStrategyKey(e.target.value)}
                            className="w-full appearance-none truncate rounded-xl border border-slate-700/80 bg-slate-950/90 py-1.5 pr-9 pl-3 font-mono text-xs font-semibold text-slate-100 transition hover:border-slate-600 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                          >
                            {(() => {
                              const visibleBacktests = visibleStrategyOptions.filter((opt) =>
                                backtestKeys.has(opt.key)
                              );
                              const visibleBenchmarks = visibleStrategyOptions.filter(
                                (opt) => !backtestKeys.has(opt.key)
                              );
                              if (visibleBacktests.length > 0 && visibleBenchmarks.length > 0) {
                                return (
                                  <>
                                    <optgroup label="Backtests">
                                      {visibleBacktests.map((opt) => (
                                        <option key={opt.key} value={opt.key}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </optgroup>
                                    <optgroup label="Benchmarks">
                                      {visibleBenchmarks.map((opt) => (
                                        <option key={opt.key} value={opt.key}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </optgroup>
                                  </>
                                );
                              }
                              return visibleStrategyOptions.map((opt) => (
                                <option key={opt.key} value={opt.key}>
                                  {opt.label}
                                </option>
                              ));
                            })()}
                          </select>
                          <ChevronDown
                            className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                            aria-hidden="true"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <InflationModeToggle
                      inflationMode={inflationMode}
                      cpiStatus={cpiStatus}
                      onChangeInflationMode={handleChangeInflationMode}
                    />
                    <ExportBacktestMenu
                      data={effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                      isMoneyWeighted={
                        dcaChartMode === 'dollar' &&
                        Boolean(effectiveView?.dca_summary ?? activeDcaSummary)
                      }
                      rebalancePortfolio={selectedRebalancePortfolio}
                      priceFeedOverrides={priceFeedOverrides}
                    />
                  </div>
                </div>

                <SeriesPillsBar
                  className="mt-0"
                  seriesMeta={hoistedSeriesMeta}
                  hidden={hiddenSeries}
                  onToggleSeries={actions.handleToggleChartSeries}
                  onRemoveBacktest={actions.handleRemoveBacktest}
                />

                <DateRangeBarControl
                  className="mt-0"
                  startDate={(effectiveView ?? commonView).start_date}
                  endDate={(effectiveView ?? commonView).end_date}
                  tradingDays={(effectiveView ?? commonView).series.length}
                  years={(effectiveView ?? commonView).years}
                  dateRange={chartDateRange}
                  availableDateBounds={availableDateBounds}
                  onChangeDateRange={actions.setChartDateRange}
                />

                <BacktestWindowStrip
                  className="mt-0"
                  startDate={commonView.start_date}
                  endDate={commonView.end_date}
                  years={commonView.years}
                  avgRfPct={activeAvgRfPct ?? commonView.risk_free_rate_pct}
                  historicalRfUsed={windowStripMeta.historicalRfUsed}
                  limitingTicker={windowStripMeta.limitingTicker}
                  focusedPortfolioLabel={windowStripMeta.focusedPortfolioLabel}
                  chartStartLimiter={windowStripMeta.chartStartLimiter}
                  onHideLimitingSeries={handleHideLimitingSeries}
                  tickerCoverage={windowStripMeta.tickerCoverage}
                />
              </div>

              {/* 5 task-based tabs */}
              <div className="my-5 flex justify-center">
                <div
                  role="tablist"
                  aria-label="Backtest view"
                  className="grid w-full max-w-2xl grid-cols-5 gap-1 rounded-2xl border border-slate-700/80 bg-slate-950/90 p-1.5 shadow-inner shadow-black/40"
                >
                  {BACKTEST_TABS.map(({ id, label, Icon }) => {
                    const isActive = backtestTab === id;
                    return (
                      <AppLink
                        key={id}
                        href={`${pathForBacktestTab(id)}${currentSearch}`}
                        role="tab"
                        id={`backtest-tab-${id}`}
                        aria-selected={isActive}
                        aria-controls={`backtest-panel-${id}`}
                        onNavigate={() => actions.navigateToBacktestTab(id)}
                        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold whitespace-nowrap transition sm:px-3 sm:text-sm ${
                          isActive
                            ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/25'
                            : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
                        <span>{label}</span>
                      </AppLink>
                    );
                  })}
                </div>
              </div>

              {backtestTab === 'overview' && (
                <div
                  role="tabpanel"
                  id="backtest-panel-overview"
                  aria-labelledby="backtest-tab-overview"
                  className="space-y-5"
                >
                  {effectiveSelectedStrategy && (
                    <div className="border-b border-slate-800/80 pb-5">
                      <StrategyKpiStrip
                        strategy={effectiveSelectedStrategy}
                        referenceBenchmark={effectiveRefBenchmark}
                        referenceLabel={refBenchLabel}
                        isMoneyWeighted={
                          dcaChartMode === 'dollar' &&
                          Boolean(selectedSnapshot?.dca_summary?.money_weighted_metrics)
                        }
                      />
                    </div>
                  )}

                  <EquityChart
                    className=""
                    data={activeData}
                    hidden={hiddenSeries}
                    onToggleSeries={actions.handleToggleChartSeries}
                    scale={scale}
                    onChangeScale={actions.setScale}
                    showRebalances={showRebalances}
                    onToggleRebalances={actions.handleToggleRebalances}
                    activePortfolioKey={effectiveSelectedStrategy?.key ?? activeBacktestKey ?? ''}
                    onRemoveBacktest={actions.handleRemoveBacktest}
                    dcaSummary={effectiveView?.dca_summary ?? activeDcaSummary}
                    dcaMode={dcaChartMode}
                    onChangeDcaMode={actions.setDcaChartMode}
                    inflationMode={inflationMode}
                    onChangeInflationMode={handleChangeInflationMode}
                    cpiStatus={cpiStatus}
                    cpiLastDate={cpiData?.last_date}
                    cumulativeInflationPct={cumulativeInflationPct}
                    dateRange={chartDateRange}
                    availableDateBounds={availableDateBounds}
                    onChangeDateRange={actions.setChartDateRange}
                    hideSeriesPills
                    hideDateRangeBar
                    hideInflationToggle
                    strategyFilter={
                      selectedRebalancePortfolio
                        ? {
                            options: chartStrategyFilterOptions,
                            totalEvents: selectedRebalancePortfolio.rebalance_events.length,
                            selected: activeRebalanceFilter.strategy,
                            onSelect: (strategy) =>
                              actions.handleChangeRebalanceFilter({
                                ...activeRebalanceFilter,
                                strategy,
                              }),
                          }
                        : undefined
                    }
                    rebalanceMarkers={rebalanceChartMarkers}
                    onRemoveSelectedEvent={actions.handleRemovePinnedRebalance}
                    onClearSelectedEvents={actions.handleClearPinnedRebalances}
                    onClearStrategyFilter={() =>
                      actions.handleChangeRebalanceFilter({
                        ...activeRebalanceFilter,
                        strategy: null,
                      })
                    }
                    onClearTradeFilter={() =>
                      actions.handleChangeRebalanceFilter({
                        ...activeRebalanceFilter,
                        tradeSide: 'all',
                        ticker: null,
                      })
                    }
                    onChangeTickerFilter={(ticker) =>
                      actions.handleChangeRebalanceFilter({
                        ...activeRebalanceFilter,
                        ticker,
                      })
                    }
                  >
                    {selectedRebalancePortfolio && (
                      <ExposureAllocationSection
                        key={activeRebalancePortfolioKey}
                        className="mt-4"
                        portfolioLabel={selectedRebalancePortfolio.label}
                        telemetry={selectedRebalancePortfolio.strategy_telemetry ?? []}
                        chartDates={telemetryChartDates}
                        showLeverage={
                          selectedExposureFlags.hasVolTargeting || selectedExposureFlags.hasLeverage
                        }
                        showWeights={selectedExposureFlags.hasRiskParity}
                      />
                    )}
                    <DrawdownChart
                      className="mt-3"
                      data={effectiveView ?? commonView}
                      hidden={hiddenSeries}
                    />
                  </EquityChart>

                  <MetricsTable
                    key="metrics-overview"
                    className="overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60"
                    data={effectiveView ?? commonView}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    onSelect={actions.handleSelectStrategyKey}
                    benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    isMoneyWeighted={
                      dcaChartMode === 'dollar' &&
                      Boolean(effectiveView?.dca_summary ?? activeDcaSummary)
                    }
                    defaultView="compact"
                    onOpenAllMetrics={() => actions.navigateToBacktestTab('risk')}
                  />
                </div>
              )}

              {backtestTab === 'returns' && (
                <div
                  role="tabpanel"
                  id="backtest-panel-returns"
                  aria-labelledby="backtest-tab-returns"
                  className="space-y-3"
                >
                  <ReturnsAnalysisCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    defaultExpanded
                  />
                  <AnnualIncomeCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    defaultExpanded
                  />
                  <RollingMetricsCard
                    data={activeData}
                    hidden={hiddenSeries}
                    benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    defaultExpanded
                  />
                </div>
              )}

              {backtestTab === 'risk' && (
                <div
                  role="tabpanel"
                  id="backtest-panel-risk"
                  aria-labelledby="backtest-tab-risk"
                  className="space-y-3"
                >
                  <MetricsTable
                    key="metrics-risk"
                    className="overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60"
                    data={effectiveView ?? commonView}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    onSelect={actions.handleSelectStrategyKey}
                    benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    isMoneyWeighted={
                      dcaChartMode === 'dollar' &&
                      Boolean(effectiveView?.dca_summary ?? activeDcaSummary)
                    }
                    defaultView="all"
                  />
                  <DrawdownEpisodesCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    defaultExpanded
                  />
                  <CorrelationMatrixCard
                    data={activeData}
                    hidden={hiddenSeries}
                    defaultExpanded
                  />
                  <AssetAttributionCard
                    data={effectiveView ?? commonView}
                    allocations={selectedRebalancePortfolio?.allocations ?? []}
                    priceFeedOverrides={priceFeedOverrides}
                    benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                  />
                  <FactorRegressionCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    riskFreeRate={config.riskFreeRate}
                    priceFeedOverrides={priceFeedOverrides}
                  />
                </div>
              )}

              {backtestTab === 'tools' && (
                <div
                  role="tabpanel"
                  id="backtest-panel-tools"
                  aria-labelledby="backtest-tab-tools"
                  className="space-y-3"
                >
                  <CandidateScreenerCard
                    data={activeData}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    priceFeedOverrides={priceFeedOverrides}
                    riskFreeRate={config.riskFreeRate}
                  />
                  <RebalanceSensitivityCard
                    backtests={state.backtests}
                    selectedKey={effectiveSelectedStrategy?.key ?? null}
                    startDate={chartDateRange.startDate || null}
                    endDate={chartDateRange.endDate || null}
                    priceFeedOverrides={priceFeedOverrides}
                    initialCapital={Number(config.initialCapital) || commonView.initial_capital}
                    riskFreeRate={config.riskFreeRate}
                  />
                  <StrategyGridSearchCard
                    backtests={state.backtests}
                    selectedKey={effectiveSelectedStrategy?.key ?? null}
                    startDate={chartDateRange.startDate || null}
                    endDate={chartDateRange.endDate || null}
                    priceFeedOverrides={priceFeedOverrides}
                    initialCapital={Number(config.initialCapital) || commonView.initial_capital}
                    riskFreeRate={config.riskFreeRate}
                    onSaveStrategy={actions.handleSaveStrategy}
                  />
                  <PortfolioOptimizerCard
                    backtests={state.backtests}
                    selectedKey={effectiveSelectedStrategy?.key ?? null}
                    startDate={chartDateRange.startDate || null}
                    endDate={chartDateRange.endDate || null}
                    priceFeedOverrides={priceFeedOverrides}
                    initialCapital={Number(config.initialCapital) || commonView.initial_capital}
                    riskFreeRate={config.riskFreeRate}
                    onLoadPortfolio={handleLoadOptimizedPortfolio}
                  />
                  {selectedRebalancePortfolio && (
                    <Suspense fallback={<SectionLoadingFallback />}>
                      <TaxEstimateCard
                        portfolio={selectedRebalancePortfolio}
                        years={commonView?.years}
                        inputs={taxInputs}
                        onChangeInputs={actions.setTaxInputs}
                      />
                    </Suspense>
                  )}
                </div>
              )}

              {backtestTab === 'planning' && (
                <div
                  role="tabpanel"
                  id="backtest-panel-planning"
                  aria-labelledby="backtest-tab-planning"
                  className="space-y-3"
                >
                  <StressTestsCard
                    data={effectiveView ?? commonView}
                    hidden={hiddenSeries}
                    defaultExpanded
                  />
                  <RetirementStatsCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    defaultExpanded
                  />
                  <MonteCarloCard
                    data={activeData}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                  />
                </div>
              )}
            </div>

            {backtestTab === 'overview' && selectedRebalancePortfolio && (
              <RebalanceHistory
                portfolio={selectedRebalancePortfolio}
                filter={activeRebalanceFilter}
                onChangeFilter={actions.handleChangeRebalanceFilter}
                selectedEventDates={selectedRebalanceDates}
                onToggleEvent={actions.handleToggleRebalanceEvent}
                onClearSelectedEvents={actions.handleClearPinnedRebalances}
                taxSettings={taxSettings}
              />
            )}
          </>
        )}
      </section>
    </>
  );
}
