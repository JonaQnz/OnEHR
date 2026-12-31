import { currentLocale, t } from 'plugin-api';
import { formatRuntimeValue, NON_FIELD_LAYOUT_TYPES, type FormElementLayout } from 'core';
import type { JsonObject, PluginRecord } from 'plugin-api';

export type Cell = string | number | boolean | Date | null;
export interface Column { key: string; title: string; kind: 'number' | 'choice' | 'text' | 'date'; unitOf?: string; freeText?: boolean }
export interface Table { title: string; columns: Column[]; rows: Map<string, Cell>[] }
interface Definition { id?: string; layout: FormElementLayout; locales?: Record<string, Record<string, { label: string }>> }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const empty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
const idOf = (node: FormElementLayout) => node.id || node.name;

function labelOf(node: FormElementLayout, form: Definition): string {
  const name = node.name || node.id || '';
  return node.label || form.locales?.de?.[`[name='${name}']`]?.label || form.locales?.en?.[`[name='${name}']`]?.label || name;
}
const numeric = (value: unknown): number | undefined => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || !/^\s*-?\d+(?:[.,]\d+)?\s*$/.test(value)) return undefined;
  return Number(value.trim().replace(',', '.'));
};

/** Dates without a time stay on their day, whatever the time zone of the server. */
export function dateOf(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?.*)?$/);
  if (!parts) return undefined;
  const [, year, month, day, hour = '0', minute = '0', second = '0'] = parts;
  const date = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
  return date.getUTCDate() === +day ? date : undefined;
}

const FREE_TEXT = /^(input-)?(text|textarea|rich.*|multiline.*)$/i;

/** One value as one or two cells: a measurement keeps its number, its unit goes next to it. */
export function cellsOf(node: FormElementLayout, raw: unknown): { suffix: string; title?: string; kind: Column['kind']; value: Cell }[] {
  if (node.type === 'input-quantity') {
    const quantity = isRecord(raw) ? raw : { magnitude: raw };
    const magnitude = numeric(quantity.magnitude);
    return [{ suffix: '', kind: 'number', value: magnitude ?? null }, { suffix: '.unit', title: t('Einheit'), kind: 'choice', value: magnitude === undefined || empty(quantity.unit) ? null : String(quantity.unit) }];
  }
  if (node.type === 'input-proportion') {
    const share = isRecord(raw) ? raw : {};
    return [{ suffix: '', kind: 'number', value: numeric(share.numerator) ?? null }, { suffix: '.of', title: t('von'), kind: 'number', value: numeric(share.denominator) ?? null }];
  }
  if (node.type === 'input-interval') {
    const side = (value: unknown) => { const inner = isRecord(value) ? value.magnitude : value; return empty(inner) ? null : numeric(inner) ?? dateOf(inner) ?? String(inner); };
    const range = isRecord(raw) ? raw : {};
    return [{ suffix: '.lower', title: t('von'), kind: 'number', value: side(range.lower) }, { suffix: '.upper', title: t('bis'), kind: 'number', value: side(range.upper) }];
  }
  if (empty(raw)) return [{ suffix: '', kind: kindOf(node), value: null }];
  if (typeof raw === 'boolean') return [{ suffix: '', kind: 'choice', value: raw ? t('ja') : t('nein') }];
  if (isRecord(raw) && !node.codeMappings?.enabled) {
    if (typeof raw.code === 'string' || typeof raw.display === 'string') return [{ suffix: '', kind: 'choice', value: String(raw.display || raw.code) }, { suffix: '.code', title: 'Code', kind: 'choice', value: empty(raw.code) ? null : String(raw.code) }];
    return [{ suffix: '', kind: 'text', value: Object.values(raw).filter((part) => !empty(part) && !isRecord(part)).map(String).join(' ') || null }];
  }
  const options = (node.options || []).map((option) => ({ value: String(option.value), text: String(option.text) }));
  if (options.length || isRecord(raw)) return [{ suffix: '', kind: 'choice', value: formatRuntimeValue({ type: node.type, options, codeMappings: node.codeMappings } as never, raw as never) || null }];
  if (typeof raw === 'number') return [{ suffix: '', kind: 'number', value: raw }];
  const date = /date|time/i.test(node.type) ? dateOf(raw) : undefined;
  if (date) return [{ suffix: '', kind: 'date', value: date }];
  if (/number|integer|count|decimal/i.test(node.type)) { const number = numeric(raw); if (number !== undefined) return [{ suffix: '', kind: 'number', value: number }]; }
  return [{ suffix: '', kind: kindOf(node), value: Array.isArray(raw) ? raw.map(String).join(', ') : String(raw) }];
}
function kindOf(node: FormElementLayout): Column['kind'] {
  if (node.options?.length || /checkbox|boolean|switch|select|radio/i.test(node.type)) return 'choice';
  if (/number|integer|count|decimal/i.test(node.type)) return 'number';
  return /date|time/i.test(node.type) ? 'date' : 'text';
}

export interface TableOptions {
  /** What stands in the column "Patient"; without it there is no such column. */
  patient?: (record: PluginRecord) => string;
  freeText?: boolean;
}

/**
 * All documents as tables: one row per document, and for every group that can
 * repeat a table of its own that names the document it belongs to.
 * `definitions` come newest first; its words head the columns.
 */
export function buildTables(definitions: readonly JsonObject[], records: readonly PluginRecord[], { patient, freeText = true }: TableOptions = {}): Table[] {
  const forms = definitions as unknown as (Definition & { version?: string })[];
  const tables = new Map<string, Table>();
  const table = (key: string, title: string, columns: Column[]) => {
    let found = tables.get(key);
    if (!found) tables.set(key, found = { title, columns, rows: [] });
    return found;
  };
  const main = table('', t('Dokumente'), [
    { key: '#document', title: t('Dokument'), kind: 'text' }, ...(patient ? [{ key: '#patient', title: 'Patient', kind: 'text' as const }] : []),
    { key: '#created', title: t('Dokumentiert am'), kind: 'date' }, { key: '#sent', title: t('Zuletzt geändert am'), kind: 'date' }, { key: '#version', title: t('Formularversion'), kind: 'text' },
  ]);

  function walk(node: FormElementLayout, form: Definition, scope: Record<string, unknown> | undefined, target: Table, row: Map<string, Cell> | undefined, path: { key: string; document: string; position: string }): void {
    if (node.alwaysHidden) return;
    const id = idOf(node);
    if (node.type === 'container' && node.repeatable && id) {
      const key = `${path.key}/${id}`;
      const group = table(key, labelOf(node, form), [{ key: '#document', title: t('Dokument'), kind: 'text' }, { key: '#position', title: t('Nr.'), kind: 'text' }]);
      const entries = scope && Array.isArray(scope[id]) ? (scope[id] as unknown[]).filter(isRecord) : [];
      // Once without values, so that a group nobody used still has its columns.
      for (const [index, entry] of [undefined, ...entries].entries()) {
        const position = `${path.position}${path.position ? '.' : ''}${index}`;
        const line = entry ? new Map<string, Cell>([['#document', path.document], ['#position', position]]) : undefined;
        node.children?.forEach((child) => walk(child, form, entry, group, line, { key, document: path.document, position }));
        if (line && line.size > 2) group.rows.push(line);
      }
      return;
    }
    if (id && !NON_FIELD_LAYOUT_TYPES.has(node.type)) {
      const free = !node.options?.length && !node.codeMappings?.enabled && FREE_TEXT.test(node.type);
      if (free && !freeText) return;
      const label = labelOf(node, form);
      for (const cell of cellsOf(node, scope?.[id])) {
        const key = `${id}${cell.suffix}`;
        const known = target.columns.find((column) => column.key === key);
        if (!known) target.columns.push({ key, title: cell.title ? `${label} (${cell.title})` : label, kind: cell.kind, ...(cell.suffix === '.unit' ? { unitOf: id } : {}), ...(free ? { freeText: true } : {}) });
        if (row && cell.value !== null) row.set(key, cell.value);
      }
    }
    node.children?.forEach((child) => walk(child, form, scope, target, row, path));
  }

  for (const form of forms) walk(form.layout, form, undefined, main, undefined, { key: '', document: '', position: '' });
  records.forEach((record, index) => {
    const form = forms.find((item) => item.id === record.formId);
    if (!form) return;
    const document = String(index + 1);
    const row = new Map<string, Cell>([
      ['#document', document], ...(patient ? [['#patient', patient(record)] as [string, Cell]] : []),
      ['#created', localTime(record.createdAt)], ['#sent', localTime(record.submittedAt)], ['#version', record.formVersion],
    ]);
    walk(form.layout, form, record.values, main, row, { key: '', document, position: '' });
    main.rows.push(row);
  });
  return [...tables.values()];
}

/** The time as a clock in Germany shows it, carried in the UTC fields like every date here. */
export function localTime(iso: string, timeZone = 'Europe/Berlin'): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second));
}

const german = (value: number) => value.toLocaleString(currentLocale(), { maximumFractionDigits: 2 });

/** One line per field: how often it is filled in, and what was entered. */
export function summary(table: Table): { title: string; filled: number; text: string }[] {
  return table.columns.filter((column) => !column.key.startsWith('#') && !column.unitOf && !column.key.endsWith('.code')).map((column) => {
    const values = table.rows.map((row) => row.get(column.key)).filter((value): value is Exclude<Cell, null> => value !== undefined && value !== null);
    const line = { title: column.title, filled: values.length, text: '–' };
    if (!values.length) return line;
    const numbers = values.filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
    if (numbers.length === values.length) {
      const units = new Set(table.rows.map((row) => row.get(`${column.key}.unit`)).filter(Boolean));
      // Kilograms and pounds have no common mean.
      if (units.size > 1) return { ...line, text: t('Verschiedene Einheiten ({value}), daher kein Mittelwert', { value: [...units].join(', ') }) };
      const unit = units.size ? ` ${[...units][0]}` : '';
      const middle = numbers.length >> 1;
      const median = numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
      return { ...line, text: t('Mittel {german}{unit}, Median {german2}, von {german3} bis {german4}', { german: german(numbers.reduce((sum, value) => sum + value, 0) / numbers.length), unit, german2: german(median), german3: german(numbers[0]), german4: german(numbers[numbers.length - 1]) }) };
    }
    const dates = values.filter((value): value is Date => value instanceof Date).sort((a, b) => a.getTime() - b.getTime());
    if (dates.length === values.length) {
      const day = (value: Date) => value.toLocaleDateString(currentLocale(), { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' });
      return { ...line, text: t('von {day} bis {day2}', { day: day(dates[0]), day2: day(dates[dates.length - 1]) }) };
    }
    if (column.freeText) return { ...line, text: t('Freitext') };
    const counts = new Map<string, number>();
    for (const value of values) counts.set(String(value), (counts.get(String(value)) || 0) + 1);
    const sorted = [...counts].sort((a, b) => b[1] - a[1]);
    return { ...line, text: sorted.slice(0, 6).map(([name, count]) => `${name}: ${count}`).join(' · ') + (sorted.length > 6 ? t(' · {count} weitere', { count: sorted.length - 6 }) : '') };
  });
}
