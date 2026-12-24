/**
 * Turns a form and its values into what a printed page shows: sections with
 * "label: value" lines, repeated groups as numbered entries. Only fields with
 * a value are listed unless asked otherwise.
 */
import { formatRuntimeValue, NON_FIELD_LAYOUT_TYPES, type FormElementLayout, type RuntimeFieldDescriptor } from 'core';

export interface DocumentLine { label: string; value: string; long: boolean }
export interface DocumentSection { title?: string; lines: DocumentLine[]; entries?: DocumentSection[] }
export interface PrintableForm { name: string; layout: FormElementLayout; locales?: Record<string, Record<string, { label: string }>> }

type Values = Record<string, unknown>;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const idOf = (node: FormElementLayout) => node.id || node.name;

function labelOf(node: FormElementLayout, form: PrintableForm): string {
  const name = node.name || node.id || '';
  return node.label || form.locales?.de?.[`[name='${name}']`]?.label || form.locales?.en?.[`[name='${name}']`]?.label || name;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/** A date as Germans write it; everything else as the runtime shows it. */
export function readable(node: FormElementLayout, value: unknown): string {
  if (typeof value === 'string') {
    const date = value.match(ISO_DATE);
    if (date) return `${date[3]}.${date[2]}.${date[1]}`;
    const time = value.match(ISO_DATE_TIME);
    if (time && /date|time/i.test(node.type)) return `${time[3]}.${time[2]}.${time[1]}, ${time[4]}:${time[5]} Uhr`;
  }
  if (isRecord(value) && node.type === 'input-proportion' && value.numerator !== undefined) {
    return value.denominator !== undefined && value.denominator !== '' ? `${value.numerator} / ${value.denominator}` : String(value.numerator);
  }
  if (isRecord(value) && node.type === 'input-interval') {
    const bound = (side: unknown) => (isRecord(side) ? readable({ ...node, type: 'input-quantity' }, side) : side === undefined || side === null ? '' : String(side));
    const lower = bound(value.lower); const upper = bound(value.upper);
    return lower || upper ? `${lower || '…'} bis ${upper || '…'}` : '';
  }
  if (isRecord(value) && !node.codeMappings?.enabled && node.type !== 'input-quantity') {
    // A code picked from a terminology.
    if (typeof value.display === 'string') return value.code ? `${value.display} (${value.code})` : value.display;
    return Object.values(value).filter((part) => part !== undefined && part !== null && part !== '').map(String).join(' ');
  }
  const field = { type: node.type, options: (node.options || []).map((option) => ({ value: String(option.value), text: String(option.text) })), codeMappings: node.codeMappings } as Pick<RuntimeFieldDescriptor, 'type' | 'options' | 'codeMappings'>;
  return formatRuntimeValue(field, value as never);
}

const LONG_TYPES = /textarea|rich|multiline/i;

export function documentSections(form: PrintableForm, values: Values, { includeEmpty = false } = {}): DocumentSection[] {
  const sections: DocumentSection[] = [];

  function collect(node: FormElementLayout, scope: Values, into: DocumentSection, out: DocumentSection[]): void {
    if (node.alwaysHidden) return;
    const id = idOf(node);
    if (node.type === 'container' && node.repeatable && id) {
      const rows = Array.isArray(scope[id]) ? (scope[id] as unknown[]).filter(isRecord) : [];
      const group: DocumentSection = { title: labelOf(node, form), lines: [], entries: [] };
      rows.forEach((row, index) => {
        const entry: DocumentSection = { title: `${index + 1}.`, lines: [] };
        const nested: DocumentSection[] = [];
        node.children?.forEach((child) => collect(child, row, entry, nested));
        if (entry.lines.length || nested.length) group.entries!.push(entry, ...nested);
      });
      if (group.entries!.length) out.push(group);
      return;
    }
    if (node.type === 'container' && node !== form.layout) {
      const section: DocumentSection = { title: labelOf(node, form), lines: [] };
      const nested: DocumentSection[] = [];
      node.children?.forEach((child) => collect(child, scope, section, nested));
      if (section.lines.length || nested.length) out.push(section, ...nested);
      return;
    }
    if (id && !NON_FIELD_LAYOUT_TYPES.has(node.type)) {
      const value = readable(node, scope[id]);
      if (value || includeEmpty) into.lines.push({ label: labelOf(node, form), value, long: LONG_TYPES.test(node.type) || value.length > 90 || value.includes('\n') });
      return;
    }
    node.children?.forEach((child) => collect(child, scope, into, out));
  }

  const top: DocumentSection = { lines: [] };
  const rest: DocumentSection[] = [];
  collect(form.layout, values, top, rest);
  if (top.lines.length) sections.push(top);
  sections.push(...rest);
  return sections;
}
