import { t } from '../i18n';
import type { CanonicalForm } from '../canonical';
import { collectRuntimeFields, requiredInStartedParts, type RuntimeFieldDescriptor, type RuntimeJsonValue, type RuntimeValues } from '../form-runtime';

/**
 * Taking a stored document over into a new one of another form, e.g. a known
 * diagnosis as this case's admission diagnosis. The values are copied by a
 * fixed mapping; the source document itself never changes.
 */

/** One field of the new document. Exactly one of `from`, `value` and `fromCase`. */
export interface WidgetTakeField {
  /** Field of the new document's form. */
  to: string;
  /** Field of the stored document's form. */
  from?: string;
  /** The same for every document, e.g. the role of the diagnosis. */
  value?: string | number | boolean;
  /** The id of the case the form was opened for. */
  fromCase?: true;
}

export interface WidgetTake {
  /** The form section of the new document. */
  formId: string;
  fields: WidgetTakeField[];
}

type Form = Pick<CanonicalForm, 'layout' | 'locales'>;

export function normalizeWidgetTake(value: unknown): WidgetTake | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('The take-over action must be an object');
  const input = value as { formId?: unknown; fields?: unknown };
  if (typeof input.formId !== 'string' || !input.formId.trim()) throw new Error('Taking a document over requires a target form');
  const fields = (Array.isArray(input.fields) ? input.fields : []).flatMap((item): WidgetTakeField[] => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof entry.to !== 'string' || !entry.to) return [];
    if (typeof entry.from === 'string' && entry.from) return [{ to: entry.to, from: entry.from }];
    if (entry.fromCase === true) return [{ to: entry.to, fromCase: true }];
    const fixed = entry.value;
    return (typeof fixed === 'string' && fixed !== '') || typeof fixed === 'boolean' || (typeof fixed === 'number' && Number.isFinite(fixed)) ? [{ to: entry.to, value: fixed }] : [];
  });
  if (new Set(fields.map((field) => field.to)).size !== fields.length) throw new Error('A field can only be filled once when taking a document over');
  return { formId: input.formId.trim(), fields };
}

const TEXT_TYPES = new Set(['input-text', 'textarea', 'input-textarea']);
const isText = (field: RuntimeFieldDescriptor) => TEXT_TYPES.has(field.type) && !field.codeMappings?.enabled;
const optionKey = (option: RuntimeFieldDescriptor['options'][number]) => JSON.stringify([option.value, option.rmValue || option.value, option.terminology || '']);

/** Fields a mapping can fill. Rows of a repeatable group have no fixed counterpart. */
export function widgetTakeFields(form: Form): RuntimeFieldDescriptor[] {
  return collectRuntimeFields(form).filter((field) => !field.repeatableGroupId);
}

/** Whether every value of `from` can be stored in `to` without converting it. */
export function canTakeField(from: RuntimeFieldDescriptor, to: RuntimeFieldDescriptor): boolean {
  if (from.type !== to.type && !(isText(from) && isText(to))) return false;
  if (from.repeatable !== to.repeatable || Boolean(from.codeMappings?.enabled) !== Boolean(to.codeMappings?.enabled)) return false;
  if (from.proportionType !== to.proportionType) return false;
  if (from.allowFreeText && !to.allowFreeText) return false;
  if (to.options.length > 0 && !to.allowFreeText) {
    const allowed = new Set(to.options.map(optionKey));
    if (from.options.length === 0 || from.options.some((option) => !allowed.has(optionKey(option)))) return false;
  }
  if (to.unitOptions.length > 0) {
    const units = new Set(to.unitOptions.map((option) => option.unit));
    if (from.unitOptions.length === 0 || from.unitOptions.some((option) => !units.has(option.unit))) return false;
  }
  return true;
}

function canHoldFixed(field: RuntimeFieldDescriptor, value: string | number | boolean): boolean {
  if (field.repeatable || field.codeMappings?.enabled) return false;
  if (field.options.length > 0) return field.options.some((option) => option.value === String(value)) || (field.allowFreeText && typeof value === 'string');
  if (field.type === 'input-boolean') return typeof value === 'boolean';
  if (field.type === 'input-number') return typeof value === 'number';
  return isText(field) && typeof value === 'string';
}

/** The fields the new document cannot do without, given what the mapping fills in. */
export function widgetTakeRequired(target: Form, take: Pick<WidgetTake, 'fields'>): Set<string> {
  const started = requiredInStartedParts(target, Object.fromEntries(take.fields.map((entry) => [entry.to, true])));
  return new Set(widgetTakeFields(target).filter((field) => field.required || started.has(field.id)).map((field) => field.id));
}

/**
 * Why the mapping cannot be used, as sentences for the person who designs it.
 * Empty means complete: everything it names exists and fits, and every
 * required field of the new document gets a value.
 */
export function widgetTakeProblems(source: Form, target: Form, take: Pick<WidgetTake, 'fields'>): string[] {
  const from = new Map(widgetTakeFields(source).map((field) => [field.id, field]));
  const targets = widgetTakeFields(target);
  const to = new Map(targets.map((field) => [field.id, field]));
  const problems: string[] = [];
  for (const entry of take.fields) {
    const field = to.get(entry.to);
    if (!field) { problems.push(t('Das Zielfeld „{to}“ gibt es nicht mehr.', { to: entry.to })); continue; }
    if (entry.from) {
      const origin = from.get(entry.from);
      if (!origin) problems.push(t('Das Quellfeld „{from}“ für „{label}“ gibt es nicht mehr.', { from: entry.from, label: field.label }));
      else if (!canTakeField(origin, field)) problems.push(t('„{label}“ passt nicht zu „{label2}“ (anderer Feldtyp oder andere Auswahl).', { label: origin.label, label2: field.label }));
    } else if (entry.fromCase ? !isText(field) || field.options.length > 0 || field.repeatable : !canHoldFixed(field, entry.value!)) {
      problems.push(entry.fromCase ? t('„{label}“ kann keine Fallnummer aufnehmen.', { label: field.label }) : t('Der feste Wert passt nicht zu „{label}“.', { label: field.label }));
    }
  }
  if (!take.fields.some((entry) => entry.from)) problems.push(t('Es ist noch kein Feld des Dokuments zugeordnet.'));
  const filled = new Set(take.fields.map((entry) => entry.to));
  const required = widgetTakeRequired(target, take);
  for (const field of targets) {
    // Shown only under a condition, or filled by the form itself: not the mapping's task.
    if (required.has(field.id) && !field.visibility && !field.readOnly && field.defaultValue === undefined && !filled.has(field.id)) problems.push(t('Das Pflichtfeld „{label}“ ist nicht zugeordnet.', { label: field.label }));
  }
  return problems;
}

/** The new document's values; fields the source left empty stay empty. */
export function applyWidgetTake(take: Pick<WidgetTake, 'fields'>, source: RuntimeValues, caseId?: string): RuntimeValues {
  const values: RuntimeValues = {};
  for (const entry of take.fields) {
    const value = entry.from ? source[entry.from] : entry.fromCase ? caseId : entry.value;
    if (value !== undefined && value !== null && value !== '') values[entry.to] = structuredClone(value) as RuntimeJsonValue;
  }
  return values;
}
