import { flattenResource, isContentPath, type FhirLeaf } from './resource';
import type { MappingFieldResult, MappingTarget } from './result';
import type { MappingField } from './view';

/** What a field is filled with to see what becomes of it in FHIR. An empty `value` leaves the field out. */
export interface MappingTestValue {
  /** Text, number or ISO date as it stands in the document; for a selection the code of its option. */
  value: string;
  /** Of a quantity, or `minute`, `day` … of a duration. */
  unit?: string;
  /** The code that goes along with a text. */
  code?: string;
  terminology?: string;
  /** The text itself becomes a coded text. Otherwise the code is attached to it, as forms save it. */
  coded?: boolean;
}
export type MappingTestValues = Record<string, MappingTestValue>;

/** What a test starts from: the values of the last run, or invented ones. */
export interface MappingTestStart {
  values: MappingTestValues;
  /** Permitted units by flat path. */
  units: Record<string, string[]>;
}

/** One document that was saved, looked up in FHIR and deleted again. */
export interface MappingTest {
  /** What was really written: what the template demands is always filled. */
  values: MappingTestValues;
  document: Record<string, unknown>;
  /** Missing when the document did not turn up in FHIR. */
  resource?: Record<string, unknown>;
  at: string;
  milliseconds: number;
  /** The test document could not be deleted yet. */
  left: boolean;
}

/** The author of every test document. By this it is found again if it was left behind. */
export const TEST_AUTHOR = 'onEHR Testwert';
const OWN_AUTHOR = /^onEHR (?:Testwert|Probelauf)\b/;

const NUMBERS = /^DV_(?:QUANTITY|COUNT|PROPORTION|DURATION)$/;
const DURATION = /^P(T?)(\d+(?:\.\d+)?)([YMWDHS])$/;
const DURATION_UNITS: Record<string, string> = { Y: 'year', M: 'month', W: 'week', D: 'day', TH: 'hour', TM: 'minute', TS: 'second' };
const isSelection = ({ rmType, options }: MappingField): boolean => Boolean(options?.length) || rmType === 'DV_BOOLEAN';
const textOf = (value: unknown): string => (value === undefined || value === null ? '' : String(value));

/** The values of a FLAT document, by field. Fields it leaves out are missing. */
export function readTestValues(document: Readonly<Record<string, unknown>>, fields: readonly MappingField[]): MappingTestValues {
  const values: MappingTestValues = {};
  for (const { flatPath, rmType, options } of fields) {
    // The moment and author of the document are its own business.
    if (flatPath.startsWith('ctx/')) continue;
    const get = (suffix = ''): string => textOf(document[`${flatPath}${suffix}`]);
    const [code, mapped] = [get('|code'), get('/_mapping:0/target|code')];
    let entry: MappingTestValue = { value: get() };
    if (rmType === 'DV_QUANTITY') entry = { value: get('|magnitude'), unit: get('|unit') };
    else if (rmType === 'DV_PROPORTION') entry = { value: get('|numerator') };
    else if (rmType === 'DV_IDENTIFIER') entry = { value: get('|id') };
    else if (rmType === 'DV_DURATION') {
      const [, time = '', amount, letter = ''] = DURATION.exec(entry.value) ?? [];
      if (amount) entry = { value: amount, unit: DURATION_UNITS[`${time}${letter}`] ?? '' };
    } else if (options?.length && rmType !== 'DV_BOOLEAN') entry = { value: code };
    else if (code) entry = { value: get('|value') || entry.value, code, terminology: get('|terminology'), coded: true };
    else if (mapped) entry = { ...entry, code: mapped, terminology: get('/_mapping:0/target|terminology') };
    if (entry.value) values[flatPath] = entry;
  }
  return values;
}

const sameValue = (a?: MappingTestValue, b?: MappingTestValue): boolean =>
  (a?.value ?? '') === (b?.value ?? '') && (a?.unit ?? '') === (b?.unit ?? '') && (a?.code ?? '') === (b?.code ?? '')
  && (a?.terminology ?? '') === (b?.terminology ?? '') && Boolean(a?.coded) === Boolean(b?.coded);

/** Fields that are filled differently. */
export function changedTestValues(before: MappingTestValues, after: MappingTestValues): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => !sameValue(before[path], after[path]));
}

const entryOf = (flatPath: string): string => flatPath.replace(/\/(?:lower|upper)$/, '').replace(/\/[^/]*_value$/, '');

/** The same entry with another data type, e.g. a text instead of a quantity. A document holds only one of them. */
export function otherTypesOf(flatPath: string, paths: Iterable<string>): string[] {
  const own = flatPath.replace(/\/(?:lower|upper)$/, '');
  const entry = entryOf(flatPath);
  if (entry === own) return [];
  return [...paths].filter((path) => entryOf(path) === entry && path.replace(/\/(?:lower|upper)$/, '') !== own && path !== entry);
}

const DAY = 86_400_000;
const momentOf = (value: string): number => Date.parse(value.length === 10 ? `${value}T12:00:00Z` : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);

/** Whether this value of the resource is what the field was filled with. `strict` where it could be there by chance. */
function carries({ value }: FhirLeaf, { rmType }: MappingField, entry: MappingTestValue, strict: boolean): boolean {
  const found = String(value).trim().toLowerCase();
  const wanted = entry.value.trim().toLowerCase();
  if (!found || !wanted) return false;
  if (rmType.startsWith('DV_DATE')) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(found)) return false;
    // The other system may give the same moment in its own time zone, or only the day.
    return found === wanted || Math.abs(momentOf(found) - momentOf(wanted)) < (strict && rmType === 'DV_DATE_TIME' ? 60_000 : 0.6 * DAY);
  }
  if (NUMBERS.test(rmType)) {
    if (typeof value === 'boolean') return false;
    const number = Number(DURATION.exec(found.toUpperCase())?.[2] ?? found);
    const own = Number(wanted);
    return (rmType === 'DV_PROPORTION' ? [own, own / 100] : [own]).some((candidate) => Math.abs(candidate - number) <= Math.abs(candidate) * 1e-6);
  }
  return found === wanted || found === entry.code?.trim().toLowerCase() || (wanted.length >= 4 && found.includes(wanted));
}

/** Whether a value proves something even where nobody expects it: 1 or "ja" stand in every other resource. */
const isTelling = ({ rmType }: MappingField, { value, code }: MappingTestValue): boolean =>
  (NUMBERS.test(rmType) ? value.replace(/\D/g, '').length >= 2 : Math.max(value.length, code?.length ?? 0) >= 3);

export interface TestState {
  values: MappingTestValues;
  resource: unknown;
}

const CLOCK = 10 * 60_000;

/** Where the contents of a resource differ. Leaves out what only names the document, its author or the moment of saving. */
function changedPaths(before: unknown, after: unknown): string[] {
  const read = (resource: unknown): Map<string, string> => {
    const { id, meta } = (resource ?? {}) as { id?: unknown; meta?: { lastUpdated?: unknown } };
    const saved = Date.parse(textOf(meta?.lastUpdated));
    const values = new Map<string, string>();
    for (const { path, value } of flattenResource(resource)) {
      const text = String(value);
      if (!isContentPath(path) || (id && text.includes(String(id))) || OWN_AUTHOR.test(text)) continue;
      if (/^\d{4}-\d{2}-\d{2}T/.test(text) && Math.abs(momentOf(text) - saved) < CLOCK) continue;
      values.set(path, `${values.get(path) ?? ''}\n${text}`);
    }
    return values;
  };
  const [old, now] = [read(before), read(after)];
  return [...new Set([...old.keys(), ...now.keys()])].filter((path) => old.get(path) !== now.get(path));
}

/** What is known of the fields after a run or a test. */
export interface TestReading {
  /** What became of the fields, as the picture shows it. */
  results: MappingFieldResult[];
  /** The same with every target ever seen, for reading the next test. */
  known: MappingFieldResult[];
}

/** Which of its possible places hold the value of a field in this document. */
function locate(fields: readonly MappingField[], known: ReadonlyMap<string, MappingFieldResult>, { values, resource }: TestState) {
  const leaves = flattenResource(resource).filter(({ path }) => isContentPath(path));
  const present = new Set(leaves.map(({ path }) => path));
  const free = fields.filter((field) => values[field.flatPath]?.value && !isSelection(field));
  const found = new Map(free.map((field) => {
    const entry = values[field.flatPath] ?? { value: '' };
    const own = new Set(known.get(field.flatPath)?.targets.map(({ path }) => path));
    const alone = isTelling(field, entry) && !free.some((other) => other !== field && values[other.flatPath]?.value === entry.value);
    return [field.flatPath, new Set(leaves.filter((leaf) => (own.has(leaf.path) ? carries(leaf, field, entry, false) : alone && carries(leaf, field, entry, true))).map(({ path }) => path))];
  }));
  return {
    present, found,
    holds: (flatPath: string, path: string): boolean => Boolean(values[flatPath]?.value) && (found.get(flatPath) ?? present).has(path),
  };
}

/**
 * Reads a single test document. Free values are found by themselves. What a
 * selection turns into cannot be told from one document: that takes what a run
 * found out, or a test in which nothing but this field was changed.
 */
export function readMappingTest({ fields, last, now, before }: {
  fields: readonly MappingField[];
  /** What the last run or the test before found out. */
  last: TestReading;
  now: TestState;
  before?: TestState;
}): TestReading & {
  /** Paths in the resource that are different from the test before. */
  changed: string[];
} {
  const priors = new Map(last.known.map((result) => [result.flatPath, result]));
  const here = locate(fields, priors, now);
  const there = before && locate(fields, priors, before);
  const changed = before ? changedPaths(before.resource, now.resource) : [];
  const edited = before ? changedTestValues(before.values, now.values) : [];

  const results = new Map(last.results.map((result) => [result.flatPath, result]));
  const known = new Map(priors);
  for (const { flatPath } of fields) {
    const prior = priors.get(flatPath);
    // What holds the value of another field only moved along, e.g. because it gave way.
    const caused = edited.length === 1 && edited[0] === flatPath ? changed.filter((path) => ![...here.found].some(([other, paths]) => other !== flatPath && paths.has(path))) : [];
    // A run may have left it open which of several places belongs to the field. Now it is settled.
    const settled = prior?.outcome === 'unclear' && caused.length > 0;
    const targets = new Map<string, MappingTarget>((settled ? [] : prior?.targets ?? []).map((target) => [target.path, target]));
    for (const path of [...(here.found.get(flatPath) ?? []), ...caused]) if (!targets.has(path)) targets.set(path, { path });
    if (caused.length || targets.size > (prior?.targets.length ?? 0)) known.set(flatPath, { flatPath, outcome: 'arrives', targets: [...targets.values()] });
    if (!now.values[flatPath]?.value) continue;

    const arriving = [...targets.values()].filter(({ path }) => here.holds(flatPath, path) || (caused.includes(path) && here.present.has(path)));
    if (arriving.length) results.set(flatPath, prior?.outcome === 'unclear' && !settled ? prior : { flatPath, outcome: 'arrives', targets: arriving });
    // Where it was missing before, too, this document says nothing new: some fields only arrive along with others.
    // And a selection nobody has changed yet may stand anywhere.
    else if (edited.includes(flatPath) || (there ? [...targets.keys()].some((path) => there.holds(flatPath, path)) : here.found.has(flatPath))) {
      results.set(flatPath, { flatPath, outcome: 'lost', targets: [], ...(prior?.onlyAlone ? { onlyAlone: true } : {}) });
    }
  }
  return { results: [...results.values()], known: [...known.values()], changed: changed.sort() };
}
