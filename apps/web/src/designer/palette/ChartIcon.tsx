import { AreaChart, BarChart3, GanttChartSquare, Grid3x3, Hash, LineChart, Table2, Type } from 'lucide-react';
import type { WidgetChart } from './paletteModel';

const ICONS: Record<WidgetChart, typeof LineChart> = {
  line: LineChart, area: AreaChart, bar: BarChart3, metric: Hash, table: Table2, text: Type, matrix: Grid3x3, timeline: GanttChartSquare,
};

/** The same symbols as in the widget editor. */
export function ChartIcon({ type, size = 17 }: { type: WidgetChart; size?: number }) {
  const Icon = ICONS[type] ?? BarChart3;
  return <Icon size={size} aria-hidden />;
}
