import { currentLocale, t } from 'core';
import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, BarChart3, Plus } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { CompositionDataBlock, WidgetAction, WidgetActions } from 'core';

/**
 * Renders one clinical data widget's already-fetched rows as metric/table/
 * trend/text - whatever `block.display` says. Single source of truth for
 * this: it used to be defined only inside CompositionRuntime.tsx, which
 * meant the only way to see what a widget actually looks like was to build
 * a whole Composition first. Widgets admin's own preview reuses this same
 * component so both places render a widget identically, and a future third
 * consumer doesn't have to duplicate chart code to get there.
 */
export type WidgetDataState = { rows?: Record<string, unknown>[]; error?: string; loading?: boolean; actions?: WidgetActions & { unavailable?: string; takeUnavailable?: string; /** The form's own words for coded values, by the text stored in the document. */ labels?: Record<string, string> } };

type Row = Record<string, unknown>;

const first = (row: Record<string, unknown>, column?: string): unknown => column && row[column] !== undefined ? row[column] : Object.values(row).find((value) => value !== undefined && value !== null) ?? '—';
const number = (row: Record<string, unknown>, column?: string): number | undefined => { const value = Number(first(row, column)); return Number.isFinite(value) ? value : undefined; };
const date = (row: Record<string, unknown>, column?: string): number | undefined => { const value = first(row, column); const parsed = typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : NaN; return Number.isFinite(parsed) ? parsed : undefined; };

const ISO_MOMENT = /^(\d{4})-(\d{2})(?:-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?)?$/;
/** A value of a stored query the way people write it: 24.12.2026, 09:30 instead of 2026-12-24T09:30:00. */
export function shownValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? t('Ja') : t('Nein');
  if (typeof value === 'number') return value.toLocaleString(currentLocale(), { useGrouping: false, maximumFractionDigits: 10 });
  const [, year, month, day, time] = (typeof value === 'string' && ISO_MOMENT.exec(value)) || [];
  if (!year || Number(month) < 1 || Number(month) > 12) return typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (!time) return [day, month, year].filter(Boolean).join('.');
  const moment = new Date(String(value).replace(',', '.'));
  return Number.isNaN(moment.getTime()) ? String(value) : moment.toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' });
}

function severity(value: number | undefined, block: CompositionDataBlock): 'normal' | 'warning' | 'critical' { if (value === undefined) return 'normal'; const range = block.referenceRange; if (!range) return 'normal'; if ((range.criticalLow !== undefined && value < range.criticalLow) || (range.criticalHigh !== undefined && value > range.criticalHigh)) return 'critical'; if ((range.min !== undefined && value < range.min) || (range.max !== undefined && value > range.max)) return 'warning'; return 'normal'; }

function Metric({ value, level }: { value: number | undefined; level: 'normal' | 'warning' | 'critical' }) { const color = level === 'critical' ? '#b91c1c' : level === 'warning' ? '#a16207' : '#0f172a'; return <div style={{ display: 'flex', gap: '.6rem', alignItems: 'center', fontSize: '2rem', fontWeight: 700, color }}>{level !== 'normal' && <AlertTriangle size={22} />}{shownValue(value)}</div>; }

function Trend({ points, block, onPick }: { points: Array<{ row: Record<string, unknown>; value: number; time?: number; label?: string }>; block: CompositionDataBlock; onPick: (row: Record<string, unknown>) => void }) {
  // A bar chart is the one "trend" chart type that isn't actually about
  // time - block.labelColumn (categories, e.g. analyte names) is its x-axis,
  // not block.timeColumn. Line/area stay genuinely time-based.
  const categorical = block.chartType === 'bar' && !block.timeColumn;
  const chartData = points.map((point) => ({
    value: point.value,
    recordedAt: categorical ? (point.label ?? '') : new Date(point.time!).toLocaleDateString(currentLocale()),
    recordedAtFull: categorical ? (point.label ?? '') : new Date(point.time!).toLocaleString(currentLocale()),
    row: point.row,
  }));
  const Chart = block.chartType === 'area' ? AreaChart : block.chartType === 'bar' ? BarChart : LineChart;
  const series = block.chartType === 'area'
    ? <Area type="monotone" dataKey="value" stroke="#2563eb" fill="#bfdbfe" strokeWidth={2} activeDot={{ r: 5 }} />
    : block.chartType === 'bar'
      ? <Bar dataKey="value" fill="#2563eb" radius={[4, 4, 0, 0]} />
      : <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 5 }} />;
  return <div style={{ height: 260, minWidth: 0 }}><ResponsiveContainer width="100%" height="100%"><Chart data={chartData} margin={{ top: 12, right: 18, bottom: 0, left: 0 }} onClick={(event: any) => { const row = event?.activePayload?.[0]?.payload?.row; if (row) onPick(row); }}><CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" /><XAxis dataKey="recordedAt" tick={{ fontSize: 12, fill: '#64748b' }} /><YAxis tick={{ fontSize: 12, fill: '#64748b' }} width={42} />{block.referenceRange?.min !== undefined && block.referenceRange?.max !== undefined && <ReferenceArea y1={block.referenceRange.min} y2={block.referenceRange.max} fill="#dcfce7" fillOpacity={0.35} />}<Tooltip labelFormatter={(_label, payload) => payload?.[0]?.payload?.recordedAtFull || ''} formatter={(value: unknown) => [shownValue(value), block.title]} />{series}</Chart></ResponsiveContainer></div>;
}

/** Pivots a flat AQL result set into a rows-by-columns grid instead of one
 * widget per series: block.labelColumn distinguishes the series (e.g. one
 * row per lab analyte, so the widget isn't fixed to a single value column)
 * and becomes the row axis; block.timeColumn becomes the column axis,
 * bucketed to a calendar day so several same-day draws land in one cell -
 * when two rows land in the same (label, day) cell, the later one by full
 * timestamp wins. block.referenceRange is intentionally not applied here
 * (one range can't meaningfully cover every row's different analyte). */
function Matrix({ rows, block, onPick }: { rows: Record<string, unknown>[]; block: CompositionDataBlock; onPick: (row: Record<string, unknown>) => void }) {
  const { labels, columns, cells } = useMemo(() => {
    const cellMap = new Map<string, { value: unknown; time: number; row: Record<string, unknown> }>();
    const labelSet = new Set<string>();
    const columnTimes = new Map<string, number>();
    for (const row of rows) {
      const time = date(row, block.timeColumn);
      if (time === undefined) continue;
      const label = String(first(row, block.labelColumn));
      const dayKey = new Date(time).toLocaleDateString(currentLocale());
      labelSet.add(label);
      if (!columnTimes.has(dayKey)) columnTimes.set(dayKey, time);
      const key = `${label}\u0000${dayKey}`;
      const existing = cellMap.get(key);
      if (!existing || time > existing.time) cellMap.set(key, { value: first(row, block.valueColumn), time, row });
    }
    const labels = [...labelSet].sort((a, b) => a.localeCompare(b, currentLocale()));
    const columns = [...columnTimes.entries()].sort((a, b) => a[1] - b[1]).map(([dayKey]) => dayKey);
    return { labels, columns, cells: cellMap };
  }, [rows, block.labelColumn, block.timeColumn, block.valueColumn]);

  if (labels.length === 0 || columns.length === 0) return null;
  return <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.85rem' }}>
    <thead><tr>
      <th style={{ textAlign: 'left', color: '#64748b', padding: '.45rem', borderBottom: '1px solid #e2e8f0', position: 'sticky', left: 0, background: '#fff' }}>{t('Parameter')}</th>
      {columns.map((col) => <th key={col} style={{ textAlign: 'right', color: '#64748b', padding: '.45rem', borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>{col}</th>)}
    </tr></thead>
    <tbody>{labels.map((label) => <tr key={label}>
      <td style={{ padding: '.45rem', borderBottom: '1px solid #f1f5f9', fontWeight: 600, position: 'sticky', left: 0, background: '#fff' }}>{label}</td>
      {columns.map((col) => {
        const cell = cells.get(`${label}\u0000${col}`);
        return <td key={col} onClick={cell ? () => onPick(cell.row) : undefined} style={{ padding: '.45rem', borderBottom: '1px solid #f1f5f9', textAlign: 'right', cursor: cell ? 'pointer' : undefined, color: cell ? undefined : '#cbd5e1' }}>{shownValue(cell?.value)}</td>;
      })}
    </tr>)}</tbody>
  </table></div>;
}

/** Chronological event feed, rendered as a vertical timeline of entries
 * instead of a chart, for cases where "when did this happen and what was
 * it" matters more than a continuous curve (e.g. a mixed history of
 * diagnoses/procedures/lab flags rather than one numeric series). Severity
 * coloring (via block.referenceRange) applies per entry, unlike Matrix -
 * a timeline is one series over time, not several pivoted together.
 *
 * Deliberately NOT fed Trend's `points` memo: that one drops any row whose
 * valueColumn isn't numeric (a real chart point needs a number to plot),
 * but a timeline entry's value is optional context, not something that
 * must be numeric to appear at all - e.g. the "Versorgungsverlauf" widget's
 * valueColumn is `composer` (who authored it), and every entry would
 * silently vanish if that were required to parse as a number. Only a
 * usable point in time is required here. */
function Timeline({ points, block, onPick, renderActions }: { points: Array<{ row: Record<string, unknown>; value: number | undefined; time: number; label?: string }>; block: CompositionDataBlock; onPick: (row: Record<string, unknown>) => void; renderActions: (row: Row) => ReactNode }) {
  if (points.length === 0) return null;
  return <div style={{ display: 'grid', gap: 0 }}>{points.map((point, index) => {
    const level = severity(point.value, block);
    const dotColor = level === 'critical' ? '#dc2626' : level === 'warning' ? '#d97706' : '#2563eb';
    return <div key={index} onClick={() => onPick(point.row)} style={{ display: 'flex', gap: '.7rem', cursor: 'pointer' }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 10, flexShrink: 0 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: dotColor, flexShrink: 0, marginTop: 4 }} />
        {index < points.length - 1 && <span style={{ flex: 1, width: 2, background: '#e2e8f0', minHeight: '.9rem' }} />}
      </div>
      <div style={{ paddingBottom: '.85rem' }}>
        <div style={{ fontSize: '.72rem', color: '#64748b' }}>{new Date(point.time).toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' })}</div>
        <div style={{ fontSize: '.9rem' }}><strong>{shownValue(point.label)}</strong>{point.value !== undefined && <span style={{ marginLeft: '.4rem', fontWeight: 600, color: level === 'critical' ? '#b91c1c' : level === 'warning' ? '#a16207' : undefined }}>{shownValue(point.value)}</span>}</div>
        {renderActions(point.row)}
      </div>
    </div>;
  })}</div>;
}

export interface WidgetDataCardProps {
  block: CompositionDataBlock;
  state?: WidgetDataState;
  onPick?: (row: Row) => void;
  /** Without it, e.g. in the admin preview, the actions are shown but disabled. */
  onAction?: (action: WidgetAction, reference?: string) => void;
  /** Whether this row's document was already taken over in the open form. */
  isTaken?: (reference: string) => boolean;
  busy?: boolean;
}

export function WidgetDataCard({ block, state, onPick, onAction, isTaken, busy }: WidgetDataCardProps) {
  const actions = state?.actions;
  const disabled = busy || !onAction || Boolean(actions?.unavailable);
  const actionButton = (action: WidgetAction, label: ReactNode, reference?: string, locked?: string | boolean) => (
    <button key={action} type="button" className="btn btn-secondary" disabled={disabled || Boolean(locked)} title={actions?.unavailable || (typeof locked === 'string' ? locked : undefined)}
      style={{ fontSize: '.78rem', padding: '.25rem .6rem', whiteSpace: 'nowrap', ...(locked ? { opacity: .55, cursor: 'not-allowed' } : {}) }}
      onClick={(event) => { event.stopPropagation(); onAction?.(action, reference); }}>{label}</button>
  );
  const rowActions = (row: Row): ReactNode => {
    const reference = actions?.referenceColumn ? row[actions.referenceColumn] : undefined;
    // A row without a document, e.g. an aggregate, has nothing to open.
    if (typeof reference !== 'string' || !reference || !(actions?.open || actions?.edit || actions?.take)) return null;
    const taken = isTaken?.(reference);
    return <span style={{ display: 'inline-flex', gap: '.35rem' }}>
      {actions.open && actionButton('open', t('Öffnen'), reference)}
      {actions.edit && actionButton('edit', t('Bearbeiten'), reference)}
      {actions.take && actionButton('take', taken ? t('Übernommen') : t('Übernehmen'), reference, taken || actions.takeUnavailable)}
    </span>;
  };
  const hasRowActions = Boolean(actions?.referenceColumn && (actions.open || actions.edit || actions.take));
  const [period, setPeriod] = useState<'all' | '7d' | '30d' | '90d'>('all'); const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const rows = state?.rows || []; const filtered = useMemo(() => { if (period === 'all' || !block.timeColumn) return rows; const start = Date.now() - ({ '7d': 7, '30d': 30, '90d': 90 }[period] * 86400000); return rows.filter((row) => (date(row, block.timeColumn) || 0) >= start); }, [rows, period, block.timeColumn]);
  // A bar chart with no timeColumn is categorical (block.labelColumn is its
  // x-axis, e.g. one bar per analyte) rather than a time series - it never
  // had a time value to require or sort by in the first place.
  const categoricalBar = block.chartType === 'bar' && !block.timeColumn;
  const points = useMemo(() => {
    const mapped = filtered.map((row) => ({ row, value: number(row, block.valueColumn), time: date(row, block.timeColumn), label: String(first(row, block.labelColumn)) }));
    return categoricalBar
      ? mapped.filter((item): item is typeof item & { value: number } => item.value !== undefined)
      : mapped.filter((item): item is typeof item & { value: number; time: number } => item.value !== undefined && item.time !== undefined).sort((a, b) => a.time! - b.time!);
  }, [filtered, block.valueColumn, block.timeColumn, block.labelColumn, categoricalBar]);
  // Timeline gets its own points rather than reusing the memo above: unlike
  // a trend chart, an entry doesn't need a numeric value to be placed on
  // the timeline, only a usable point in time - requiring both (as `points`
  // does, for Trend's sake) silently dropped every entry whose valueColumn
  // isn't numeric, e.g. "Versorgungsverlauf"'s valueColumn is `composer`
  // (a name), so every entry vanished.
  const timelinePoints = useMemo(() => {
    if (block.display !== 'timeline') return [];
    return filtered
      .map((row) => ({ row, value: number(row, block.valueColumn), time: date(row, block.timeColumn), label: String(first(row, block.labelColumn)) }))
      .filter((item): item is typeof item & { time: number } => item.time !== undefined)
      .sort((a, b) => a.time - b.time);
  }, [filtered, block.valueColumn, block.timeColumn, block.labelColumn, block.display]);
  // Columns come from every row's keys, not just filtered[0]'s - a widget
  // whose rows don't all share identical shape (e.g. an AQL query that
  // returns a column only when it has a value) used to silently drop any
  // column absent from the first row for every other row too, since both
  // the header and every cell were keyed off filtered[0] alone.
  const listColumns = useMemo(() => {
    if (block.display !== 'list') return [];
    const seen = new Set<string>();
    for (const row of filtered) for (const key of Object.keys(row)) if (key !== actions?.referenceColumn) seen.add(key);
    return [...seen];
  }, [filtered, block.display, actions?.referenceColumn]);
  // Only a column made up of nothing but known choices is put in the form's
  // words: free text that happens to read "Active" stays as it was entered.
  const labels = actions?.labels;
  const choiceColumns = useMemo(() => new Set(labels ? listColumns.filter((key) => {
    const present = rows.map((row) => row[key]).filter((value) => value !== undefined && value !== null && value !== '');
    return present.length > 0 && present.every((value) => typeof value === 'string' && Object.prototype.hasOwnProperty.call(labels, value));
  }) : []), [labels, listColumns, rows]);
  return <section className="card"><div style={{ display: 'flex', gap: '.5rem', alignItems: 'center', marginBottom: '.8rem' }}><BarChart3 size={18} color="#2563eb" /><strong>{block.title}</strong><label style={{ marginLeft: 'auto', fontSize: '.78rem', color: '#64748b' }}>{t('Zeitraum')} <select value={period} onChange={(event) => setPeriod(event.target.value as typeof period)} style={{ marginLeft: '.35rem' }}><option value="all">{t('Alle')}</option><option value="7d">{t('7 Tage')}</option><option value="30d">{t('30 Tage')}</option><option value="90d">{t('90 Tage')}</option></select></label>{actions?.create && actionButton('create', <><Plus size={14} /> {t('Neu')}</>)}</div>{actions?.unavailable && <p style={{ margin: '0 0 .7rem', fontSize: '.82rem', color: '#92400e' }}>{actions.unavailable}</p>}{!actions?.unavailable && actions?.takeUnavailable && <p style={{ margin: '0 0 .7rem', fontSize: '.82rem', color: '#92400e' }}>{actions.takeUnavailable}</p>}{state?.loading && <span style={{ color: '#64748b' }}>{t('Daten werden abgefragt…')}</span>}{state?.error && <span style={{ color: '#b91c1c' }}>{state.error}</span>}{!state?.loading && !state?.error && filtered.length === 0 && <span style={{ color: '#64748b' }}>{t('Keine Daten im gewählten Zeitraum.')}</span>}{block.referenceRange && block.display !== 'matrix' && <div style={{ fontSize: '.78rem', color: '#64748b', marginBottom: '.7rem' }}>{t('Referenz:')} {block.referenceRange.min ?? '−∞'} {t('bis')} {block.referenceRange.max ?? '+∞'}{block.referenceRange.criticalLow !== undefined || block.referenceRange.criticalHigh !== undefined ? t(' · kritisch außerhalb {criticalLow}–{criticalHigh}', { criticalLow: block.referenceRange.criticalLow ?? '−∞', criticalHigh: block.referenceRange.criticalHigh ?? '+∞' }) : ''}</div>}{block.display === 'matrix' && filtered.length > 0 && <Matrix rows={filtered} block={block} onPick={(row) => { setSelected(row); onPick?.(row); }} />}{block.display === 'metric' && filtered[0] && <Metric value={number(filtered[0], block.valueColumn)} level={severity(number(filtered[0], block.valueColumn), block)} />}{block.display === 'metric' && filtered[0] && rowActions(filtered[0])}{block.display === 'text' && filtered.map((row, index) => <p key={index} style={{ margin: '.4rem 0', color: severity(number(row, block.valueColumn), block) === 'critical' ? '#b91c1c' : undefined }}>{shownValue(first(row, block.labelColumn))}: <strong>{shownValue(first(row, block.valueColumn))}</strong> {rowActions(row)}</p>)}{block.display === 'trend' && points.length > 0 && <Trend points={points} block={block} onPick={(row) => { setSelected(row); onPick?.(row); }} />}{block.display === 'timeline' && <Timeline points={timelinePoints} block={block} renderActions={rowActions} onPick={(row) => { setSelected(row); onPick?.(row); }} />}{block.display === 'list' && filtered.length > 0 && <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.85rem' }}><thead><tr>{listColumns.map((key) => <th key={key} style={{ textAlign: 'left', color: '#64748b', padding: '.45rem', borderBottom: '1px solid #e2e8f0' }}>{key}</th>)}{hasRowActions && <th aria-label={t('Aktionen')} style={{ borderBottom: '1px solid #e2e8f0' }} />}</tr></thead><tbody>{filtered.map((row, index) => <tr key={index} onClick={() => { setSelected(row); onPick?.(row); }} style={{ cursor: 'pointer', background: severity(number(row, block.valueColumn), block) === 'critical' ? '#fef2f2' : severity(number(row, block.valueColumn), block) === 'warning' ? '#fffbeb' : undefined }}>{listColumns.map((key) => <td key={key} style={{ padding: '.45rem', borderBottom: '1px solid #f1f5f9' }}>{shownValue(choiceColumns.has(key) && row[key] ? labels![row[key] as string] : row[key])}</td>)}{hasRowActions && <td style={{ padding: '.3rem .45rem', borderBottom: '1px solid #f1f5f9', textAlign: 'right' }}>{rowActions(row)}</td>}</tr>)}</tbody></table></div>}{selected && <details open style={{ marginTop: '.9rem', borderTop: '1px solid #e2e8f0', paddingTop: '.7rem' }}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('Composition-Version / Datendetails')}</summary>{(block.display === 'trend' || block.display === 'matrix') && <div style={{ margin: '.6rem 0' }}>{rowActions(selected)}</div>}<pre style={{ overflow: 'auto', background: '#f8fafc', padding: '.75rem', fontSize: '.75rem' }}>{JSON.stringify(selected, null, 2)}</pre></details>}</section>;
}
