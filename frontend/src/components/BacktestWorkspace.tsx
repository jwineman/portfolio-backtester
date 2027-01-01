import { AlertCircle, BarChart3, ChevronDown, TrendingUp } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBacktestWorkspace } from '../context/BacktestWorkspaceContext';
import { pathForBacktestTab } from '../lib/chartUrlState';
import {
  buildDailyCpiInterpolator,
  computeCumulativeInflation,
  deflateCommonBacktestView,
  fetchCpiSeries,
  type CpiApiResponse,
  type CpiLoadStatus,
  type InflationMode,
} from '../lib/view/inflation';
import { AppLink } from './AppLink';
import { AnnualIncomeCard } from './AnnualIncomeCard';
import { AnnualReturnsChart } from './AnnualReturnsChart';
import { AssetAttributionCard } from './AssetAttributionCard';
import { BacktestWindowStrip } from './BacktestWindowStrip';
import { CandidateScreenerCard } from './CandidateScreenerCard';
import { CorrelationMatrixCard } from './CorrelationMatrixCard';
import { DrawdownChart } from './DrawdownChart';
import { DrawdownEpisodesCard } from './DrawdownEpisodesCard';
import { EquityChart } from './EquityChart';
import { ExportBacktestMenu } from './ExportBacktestMenu';
import { FactorRegressionCard } from './FactorRegressionCard';
import { MetricsTable } from './MetricsTable';
import { MonteCarloCard } from './MonteCarloCard';
import { PortfolioBuilder } from './PortfolioBuilder';
import { RebalanceHistory } from './RebalanceHistory';
import { RebalanceSensitivityCard } from './RebalanceSensitivityCard';
import { ReturnsAnalysisCard } from './ReturnsAnalysisCard';
import { RetirementStatsCard } from './RetirementStatsCard';
import { RollingMetricsCard } from './RollingMetricsCard';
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

        {commonView && (
          <>
            <div
              id="growth-chart-section"
              className="scroll-mt-20 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-5 shadow-xl shadow-black/30"
            >
              <div className="mb-5 grid grid-cols-1 items-center gap-3 border-b border-slate-800/80 pb-4 md:grid-cols-[1fr_auto_1fr]">
                <div className="flex w-full items-center justify-center md:justify-start">
                  {visibleStrategyOptions.length > 0 && selectedStrategy && (
                    <div className="flex w-full max-w-xs items-center gap-2">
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
                          className="w-full appearance-none truncate rounded-xl border border-slate-700/80 bg-slate-950/90 py-1.5 pr-8 pl-3 font-mono text-xs font-semibold text-slate-100 transition hover:border-slate-600 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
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

                <div
                  role="tablist"
                  aria-label="Backtest view"
                  className="grid w-full max-w-sm grid-cols-2 gap-1.5 justify-self-center rounded-2xl border border-slate-700/80 bg-slate-950/90 p-1.5 shadow-inner shadow-black/40 md:min-w-[260px]"
                >
                  <AppLink
                    href={`${pathForBacktestTab('chart')}${currentSearch}`}
                    role="tab"
                    id="backtest-tab-chart"
                    aria-selected={backtestTab === 'chart'}
                    aria-controls="backtest-panel-chart"
                    onNavigate={() => actions.navigateToBacktestTab('chart')}
                    className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition ${
                      backtestTab === 'chart'
                        ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/25'
                        : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <TrendingUp className="h-4 w-4" aria-hidden="true" />
                    Chart
                  </AppLink>
                  <AppLink
                    href={`${pathForBacktestTab('data')}${currentSearch}`}
                    role="tab"
                    id="backtest-tab-data"
                    aria-selected={backtestTab === 'data'}
                    aria-controls="backtest-panel-data"
                    onNavigate={() => actions.navigateToBacktestTab('data')}
                    className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition ${
                      backtestTab === 'data'
                        ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/25'
                        : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <BarChart3 className="h-4 w-4" aria-hidden="true" />
                    Data
                  </AppLink>
                </div>

                <div className="flex w-full items-center justify-center md:justify-end">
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

              {effectiveSelectedStrategy && (
                <div className="mb-5 border-b border-slate-800/80 pb-5">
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

              {backtestTab === 'chart' ? (
                <div
                  role="tabpanel"
                  id="backtest-panel-chart"
                  aria-labelledby="backtest-tab-chart"
                >
                  <EquityChart
                    className=""
                    data={effectiveChartView ?? effectiveView ?? commonView}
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
                    <DrawdownEpisodesCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    />
                    <AnnualReturnsChart
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                    />
                    <ReturnsAnalysisCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    />
                    <AnnualIncomeCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    />
                    <CorrelationMatrixCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                    />
                    <RollingMetricsCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    />
                    <AssetAttributionCard
                      className="mt-3"
                      data={effectiveView ?? commonView}
                      allocations={selectedRebalancePortfolio?.allocations ?? []}
                      priceFeedOverrides={priceFeedOverrides}
                      benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    />
                    <CandidateScreenerCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                      priceFeedOverrides={priceFeedOverrides}
                      riskFreeRate={config.riskFreeRate}
                    />
                    <RebalanceSensitivityCard
                      className="mt-3"
                      backtests={state.backtests}
                      selectedKey={effectiveSelectedStrategy?.key ?? null}
                      startDate={chartDateRange.startDate || null}
                      endDate={chartDateRange.endDate || null}
                      priceFeedOverrides={priceFeedOverrides}
                      initialCapital={Number(config.initialCapital) || commonView.initial_capital}
                      riskFreeRate={config.riskFreeRate}
                    />
                    <StressTestsCard
                      className="mt-3"
                      data={effectiveView ?? commonView}
                      hidden={hiddenSeries}
                    />
                    <RetirementStatsCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    />
                    <FactorRegressionCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                      riskFreeRate={config.riskFreeRate}
                      priceFeedOverrides={priceFeedOverrides}
                    />
                    <MonteCarloCard
                      className="mt-3"
                      data={effectiveChartView ?? effectiveView ?? commonView}
                      hidden={hiddenSeries}
                      selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    />
                    <BacktestWindowStrip
                      startDate={commonView.start_date}
                      avgRfPct={activeAvgRfPct ?? commonView.risk_free_rate_pct}
                      historicalRfUsed={windowStripMeta.historicalRfUsed}
                      limitingTicker={windowStripMeta.limitingTicker}
                      focusedPortfolioLabel={windowStripMeta.focusedPortfolioLabel}
                      chartStartLimiter={windowStripMeta.chartStartLimiter}
                      tickerCoverage={windowStripMeta.tickerCoverage}
                    />
                  </EquityChart>
                </div>
              ) : (
                <div role="tabpanel" id="backtest-panel-data" aria-labelledby="backtest-tab-data">
                  <MetricsTable
                    className="-mx-5 -mb-5 overflow-hidden"
                    data={effectiveView ?? commonView}
                    hidden={hiddenSeries}
                    selectedKey={effectiveSelectedStrategy?.key ?? ''}
                    onSelect={actions.handleSelectStrategyKey}
                    benchmarkTicker={effectiveRefBenchmark?.ticker ?? null}
                    isMoneyWeighted={
                      dcaChartMode === 'dollar' &&
                      Boolean(effectiveView?.dca_summary ?? activeDcaSummary)
                    }
                  />
                </div>
              )}
            </div>

            {backtestTab === 'chart' ? (
              selectedRebalancePortfolio && (
                <RebalanceHistory
                  portfolio={selectedRebalancePortfolio}
                  filter={activeRebalanceFilter}
                  onChangeFilter={actions.handleChangeRebalanceFilter}
                  selectedEventDates={selectedRebalanceDates}
                  onToggleEvent={actions.handleToggleRebalanceEvent}
                  onClearSelectedEvents={actions.handleClearPinnedRebalances}
                  taxSettings={taxSettings}
                />
              )
            ) : (
              selectedRebalancePortfolio && (
                <Suspense fallback={<SectionLoadingFallback />}>
                  <TaxEstimateCard
                    portfolio={selectedRebalancePortfolio}
                    years={commonView?.years}
                    inputs={taxInputs}
                    onChangeInputs={actions.setTaxInputs}
                  />
                </Suspense>
              )
            )}
          </>
        )}
      </section>
    </>
  );
}
