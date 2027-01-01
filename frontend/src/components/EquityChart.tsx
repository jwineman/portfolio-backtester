import { EquityChartCanvas } from './equity-chart/EquityChartCanvas';
import {
  EquityChartRoot,
  type ChartDateRangeValue,
  type ChartStrategyFilter,
  type DcaChartMode,
  type EquityChartProps,
} from './equity-chart/EquityChartContext';
import { EquityChartDateRangeBar } from './equity-chart/EquityChartDateRangeBar';
import { EquityChartOverlayBar } from './equity-chart/EquityChartOverlayBar';
import { EquityChartScreenshotToast } from './equity-chart/EquityChartScreenshotToast';
import { EquityChartSeriesPills } from './equity-chart/EquityChartSeriesPills';
import { EquityChartToolbar } from './equity-chart/EquityChartToolbar';

export type { ChartDateRangeValue, ChartStrategyFilter, DcaChartMode, EquityChartProps };

interface EquityChartBaseProps extends EquityChartProps {
  hideSeriesPills?: boolean;
  hideDateRangeBar?: boolean;
  hideInflationToggle?: boolean;
}

function EquityChartBase({
  children,
  hideSeriesPills = false,
  hideDateRangeBar = false,
  hideInflationToggle = false,
  ...props
}: EquityChartBaseProps) {
  return (
    <EquityChartRoot {...props}>
      <EquityChartToolbar hideInflationToggle={hideInflationToggle} />
      {!hideSeriesPills && <EquityChartSeriesPills />}
      {!hideDateRangeBar && <EquityChartDateRangeBar />}
      <EquityChartOverlayBar />
      <EquityChartCanvas />
      {children}
      <EquityChartScreenshotToast />
    </EquityChartRoot>
  );
}

/**
 * Compound EquityChart component:
 * - Default usage `<EquityChart {...props}>{children}</EquityChart>` composes all standard chart regions.
 * - Custom layouts can compose `<EquityChart.Root>`, `<EquityChart.Toolbar>`, `<EquityChart.SeriesPills>`,
 *   `<EquityChart.DateRangeBar>`, `<EquityChart.OverlayBar>`, `<EquityChart.Canvas>`, and `<EquityChart.ScreenshotToast>`.
 */
export const EquityChart = Object.assign(EquityChartBase, {
  Root: EquityChartRoot,
  Toolbar: EquityChartToolbar,
  SeriesPills: EquityChartSeriesPills,
  DateRangeBar: EquityChartDateRangeBar,
  OverlayBar: EquityChartOverlayBar,
  Canvas: EquityChartCanvas,
  ScreenshotToast: EquityChartScreenshotToast,
});
