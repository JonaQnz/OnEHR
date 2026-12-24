import { collectRuntimeFields, formatRuntimeValue, isBlockingIssue, isRuntimeFieldVisible, validateRuntimeValues, type CanonicalForm, type FormElementLayout, type RuntimeFieldDescriptor, type RuntimeValue, type RuntimeValues } from 'core';

type Form = Pick<CanonicalForm, 'layout' | 'locales'>;
export interface Askable { key: string; field: RuntimeFieldDescriptor; section: string }
export interface Suggestion { fieldId: string; label: string; section: string; value: RuntimeValue; shown: string; quote: string }
export interface Answer { key?: unknown; value?: unknown; unit?: unknown; quote?: unknown }

const KINDS: Record<string, string> = {
  'input-text': 'Text', 'input-textarea': 'Text', 'input-select': 'Auswahl', 'input-ordinal': 'Auswahl', 'input-boolean': 'true oder false', 'input-number': 'Zahl', 'input-range': 'Zahl',
  'input-quantity': 'Zahl mit Einheit', 'input-date': 'Datum JJJJ-MM-TT', 'input-date-time': 'Zeitpunkt JJJJ-MM-TTThh:mm', 'input-time': 'Uhrzeit hh:mm',
};
export const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)
  || (typeof value === 'object' && !Array.isArray(value) && 'magnitude' in value && isEmpty((value as { magnitude: unknown }).magnitude));

function sections(form: Form): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (node: FormElementLayout, section: string) => {
    const name = node.name || node.id || '';
    const own = node.type === 'container' ? node.label || form.locales?.de?.[`[name='${name}']`]?.label || form.locales?.en?.[`[name='${name}']`]?.label : undefined;
    if (node.id || node.name) found.set((node.id || node.name)!, section);
    node.children?.forEach((child) => walk(child, own || section));
  };
  walk(form.layout, '');
  return found;
}

/** The fields a text can fill in: visible, editable, one plain value. */
export function askable(form: Form, values: RuntimeValues): Askable[] {
  const titles = sections(form);
  return collectRuntimeFields(form)
    .filter((field) => KINDS[field.type] && !field.readOnly && !field.alwaysHidden && !field.repeatable && !field.repeatableGroupId && !field.codeMappings?.enabled && isRuntimeFieldVisible(field, values))
    .filter((field) => !['input-select', 'input-ordinal'].includes(field.type) || field.options.length > 0)
    .map((field, index) => ({ key: `f${index + 1}`, field, section: titles.get(field.id) || '' }));
}

export function describe(fields: readonly Askable[]): string {
  return fields.map(({ key, field, section }) => [
    `${key}: ${[section, field.label].filter(Boolean).join(' / ')} [${KINDS[field.type]}]`,
    field.options.length ? `erlaubt: ${field.options.map((option) => JSON.stringify(option.text)).join(', ')}${field.allowFreeText ? ' oder freier Text' : ''}` : '',
    field.unitOptions.length ? `Einheiten: ${field.unitOptions.map((option) => option.unit).join(', ')}` : '',
    field.description ? `Hinweis: ${field.description.slice(0, 200)}` : '',
  ].filter(Boolean).join('; ')).join('\n');
}

const same = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const number = (value: unknown): number | undefined => {
  const found = typeof value === 'number' ? value : typeof value === 'string' && /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(value) ? Number(value.replace(',', '.')) : NaN;
  return Number.isFinite(found) ? found : undefined;
};
function isDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function toValue(field: RuntimeFieldDescriptor, { value, unit }: Answer): RuntimeValue {
  const text = typeof value === 'string' ? value.trim() : '';
  switch (field.type) {
    case 'input-boolean': return typeof value === 'boolean' ? value : /^(true|ja)$/i.test(text) ? true : /^(false|nein)$/i.test(text) ? false : undefined;
    case 'input-number': case 'input-range': return number(value);
    case 'input-quantity': {
      const magnitude = number(value);
      if (magnitude === undefined) return undefined;
      if (!field.unitOptions.length) return { magnitude, ...(typeof unit === 'string' && unit ? { unit } : {}) };
      const wanted = typeof unit === 'string' ? unit.trim() : '';
      const known = field.unitOptions.find((option) => option.unit === wanted) || field.unitOptions.find((option) => same(option.unit) === same(wanted));
      // Never guess a unit: 80 kg and 80 lb are different patients.
      return known ? { magnitude, unit: known.unit } : undefined;
    }
    case 'input-date': return isDay(text) ? text : undefined;
    case 'input-date-time': return isDay(text.slice(0, 10)) && /^T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text.slice(10)) ? text : undefined;
    case 'input-time': return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text) ? text : undefined;
    default: {
      if (!field.options.length) return text || undefined;
      const option = field.options.find((entry) => same(entry.text) === same(text)) || field.options.find((entry) => entry.value === text);
      return option?.value ?? (field.allowFreeText && text ? text : undefined);
    }
  }
}

/**
 * What of the answers can be offered. Everything the model says is checked:
 * the field exists, the quoted words are in the text, the form takes the value.
 */
export function check(form: Form, values: RuntimeValues, fields: readonly Askable[], answers: readonly Answer[], text: string, restore: (value: string) => string): { suggestions: Suggestion[]; dropped: number } {
  const source = same(text);
  const suggestions = new Map<string, Suggestion>();
  let dropped = 0;
  for (const answer of answers) {
    const asked = fields.find((entry) => entry.key === answer?.key);
    if (!asked || isEmpty(answer.value)) continue;
    const { field, section } = asked;
    const quote = typeof answer.quote === 'string' ? answer.quote.trim() : '';
    const value = toValue(field, typeof answer.value === 'string' ? { ...answer, value: restore(answer.value) } : answer);
    const fits = value !== undefined && same(quote).length > 1 && source.includes(same(quote))
      && !validateRuntimeValues(form, { ...values, [field.id]: value }, { mode: 'draft' }).issues.some((issue) => issue.path === field.id && isBlockingIssue(issue));
    if (!fits || suggestions.has(field.id)) { dropped += 1; continue; }
    const shown = formatRuntimeValue(field, value);
    if (shown === formatRuntimeValue(field, values[field.id])) continue; // already there
    suggestions.set(field.id, { fieldId: field.id, label: field.label, section, value, shown, quote: restore(quote).slice(0, 200) });
  }
  return { suggestions: [...suggestions.values()], dropped };
}
