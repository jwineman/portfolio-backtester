import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  buildAiExportJson,
  buildAiMarkdownSummary,
  buildAnnualReturnsCsv,
  buildDailySeriesCsv,
  buildExportFilename,
  buildMetricsCsv,
  buildRebalanceLogCsv,
  copyTextToClipboard,
  downloadTextFile,
  getVisibleEntries,
} from '../lib/view/exportBacktest';
import type { CommonBacktestView, PortfolioResult, PriceFeedRule } from '../types';

export interface ExportBacktestMenuProps {
  data: CommonBacktestView;
  hidden: Readonly<Record<string, boolean>>;
  benchmarkTicker?: string | null;
  isMoneyWeighted?: boolean;
  rebalancePortfolio?: PortfolioResult | null;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  className?: string;
}

type ExportStatus =
  | { kind: 'idle' }
  | { kind: 'success'; label: string }
  | { kind: 'error'; label: string };

export function ExportBacktestMenu({
  data,
  hidden,
  benchmarkTicker = null,
  isMoneyWeighted = false,
  rebalancePortfolio = null,
  priceFeedOverrides,
  className = '',
}: ExportBacktestMenuProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<ExportStatus>({ kind: 'idle' });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const menuId = useId();

  const visibleCount = getVisibleEntries(data, hidden).length;
  const hasRebalanceEvents = Boolean(
    rebalancePortfolio && rebalancePortfolio.rebalance_events.length > 0
  );
  const canExportAny = visibleCount > 0 || hasRebalanceEvents;

  const showStatus = (next: ExportStatus) => {
    setStatus(next);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatus({ kind: 'idle' });
      statusTimerRef.current = null;
    }, 2200);
  };

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const closeMenu = () => setOpen(false);

  const handleDownloadMetricsCsv = () => {
    const csv = buildMetricsCsv(data, hidden, { benchmarkTicker, isMoneyWeighted });
    downloadTextFile(csv, buildExportFilename('metrics', data), 'text/csv;charset=utf-8');
    closeMenu();
    showStatus({ kind: 'success', label: 'Metrics CSV saved' });
  };

  const handleDownloadDailyCsv = () => {
    const csv = buildDailySeriesCsv(data, hidden);
    downloadTextFile(csv, buildExportFilename('daily-series', data), 'text/csv;charset=utf-8');
    closeMenu();
    showStatus({ kind: 'success', label: 'Daily CSV saved' });
  };

  const handleDownloadAnnualCsv = () => {
    const csv = buildAnnualReturnsCsv(data, hidden);
    downloadTextFile(csv, buildExportFilename('annual-returns', data), 'text/csv;charset=utf-8');
    closeMenu();
    showStatus({ kind: 'success', label: 'Annual CSV saved' });
  };

  const handleDownloadRebalanceCsv = () => {
    if (!rebalancePortfolio || !hasRebalanceEvents) return;
    const csv = buildRebalanceLogCsv(rebalancePortfolio);
    downloadTextFile(
      csv,
      buildExportFilename('rebalances', data, rebalancePortfolio.label),
      'text/csv;charset=utf-8'
    );
    closeMenu();
    showStatus({ kind: 'success', label: 'Rebalances CSV saved' });
  };

  const handleCopyMarkdown = async () => {
    const markdown = buildAiMarkdownSummary(data, hidden, {
      benchmarkTicker,
      isMoneyWeighted,
      priceFeedOverrides,
      activePortfolio: rebalancePortfolio,
    });
    const ok = await copyTextToClipboard(markdown);
    closeMenu();
    if (ok) {
      showStatus({ kind: 'success', label: 'Copied Markdown' });
    } else {
      showStatus({ kind: 'error', label: 'Clipboard blocked' });
    }
  };

  const handleDownloadJson = () => {
    const json = buildAiExportJson(data, hidden, {
      benchmarkTicker,
      isMoneyWeighted,
      priceFeedOverrides,
      activePortfolio: rebalancePortfolio,
    });
    downloadTextFile(json, buildExportFilename('ai-json', data), 'application/json;charset=utf-8');
    closeMenu();
    showStatus({ kind: 'success', label: 'JSON saved' });
  };

  const itemClass =
    'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-slate-800/90 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent';

  return (
    <div ref={containerRef} className={`relative inline-flex items-center gap-2 ${className}`.trim()}>
      {status.kind !== 'idle' && (
        <span
          role="status"
          aria-live="polite"
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
            status.kind === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
              : 'border-rose-500/35 bg-rose-500/15 text-rose-200'
          }`}
        >
          {status.kind === 'success' && <Check className="h-3 w-3 shrink-0" aria-hidden="true" />}
          {status.label}
        </span>
      )}

      <button
        ref={triggerRef}
        type="button"
        disabled={!canExportAny}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-600 hover:bg-slate-800/80 hover:text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
      >
        <Download className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        Export
        <ChevronDown
          className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Export backtest data"
          className="absolute top-full right-0 z-40 mt-2 w-64 origin-top-right rounded-xl border border-slate-700/90 bg-slate-950/95 p-1.5 shadow-2xl shadow-black/50 backdrop-blur"
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            CSV Downloads
          </div>

          <button
            type="button"
            role="menuitem"
            disabled={visibleCount === 0}
            onClick={handleDownloadMetricsCsv}
            className={itemClass}
          >
            <FileSpreadsheet className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-100">Metrics CSV</span>
              <span className="block text-[11px] text-slate-400">
                Visible rows &amp; expanded risk stats
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={visibleCount === 0 || data.series.length === 0}
            onClick={handleDownloadDailyCsv}
            className={itemClass}
          >
            <FileSpreadsheet className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-100">Daily Series CSV</span>
              <span className="block text-[11px] text-slate-400">
                Equity values &amp; drawdowns
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={visibleCount === 0 || data.series.length < 2}
            onClick={handleDownloadAnnualCsv}
            className={itemClass}
          >
            <FileSpreadsheet className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-100">Annual Returns CSV</span>
              <span className="block text-[11px] text-slate-400">
                Calendar-year TWR breakdown
              </span>
            </span>
          </button>

          {hasRebalanceEvents && rebalancePortfolio && (
            <button
              type="button"
              role="menuitem"
              onClick={handleDownloadRebalanceCsv}
              className={itemClass}
            >
              <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">
                  Rebalance Log CSV
                </span>
                <span className="block text-[11px] text-slate-400">
                  {rebalancePortfolio.rebalance_events.length}{' '}
                  {rebalancePortfolio.rebalance_events.length === 1 ? 'event' : 'events'} ·{' '}
                  {rebalancePortfolio.label}
                </span>
              </span>
            </button>
          )}

          <div className="my-1.5 border-t border-slate-800/90" />

          <div className="px-2.5 pt-0.5 pb-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            Export for AI
          </div>

          <button
            type="button"
            role="menuitem"
            disabled={visibleCount === 0}
            onClick={() => void handleCopyMarkdown()}
            className={itemClass}
          >
            <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-100">
                Copy Markdown Summary
              </span>
              <span className="block text-[11px] text-slate-400">
                Window, metrics &amp; annual returns
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={visibleCount === 0}
            onClick={handleDownloadJson}
            className={itemClass}
          >
            <FileCode2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-100">Download JSON</span>
              <span className="block text-[11px] text-slate-400">
                Specs, overrides, metrics &amp; returns
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
