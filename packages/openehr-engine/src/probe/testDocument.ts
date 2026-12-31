import { t } from 'core';
import type { MappingTestValue, MappingTestValues } from 'core';
import { wtInputs, wtUnitInput, wtUnitOptions } from '../webTemplate/normalize';
import { buildProbe, codedOptions, DOCUMENT_AUTHOR, DOCUMENT_TIME, DURATION_PARTS, leavesByPath, numberLeaf, type Leaf, type ProbeRequest } from './buildProbe';

/** A value the field cannot hold, in words for the person who typed it. */
export class TestValueError extends Error {
  constructor(readonly flatPath: string, message: string) { super(message); }
}

export interface TestDocumentRequest extends Pick<ProbeRequest, 'tree' | 'fields' | 'prefer' | 'coded' | 'language'> {
  /** Missing: every field gets an invented value. Otherwise only these are filled, and what the template demands. */
  values?: MappingTestValues;
  author: string;
  /** Stays the same from test to test, or it would look like a change. */
  time?: string;
}

/** The units a person can choose from, by field. */
export function testUnits(tree: unknown, fields: Iterable<string>): Record<string, string[]> {
  const units: Record<string, string[]> = {};
  for (const [flatPath, { node, rmType }] of leavesByPath(tree, new Set(fields))) {
    const own = rmType === 'DV_QUANTITY' ? wtUnitOptions(wtUnitInput(node)?.list).map(({ unit }) => unit)
      : rmType === 'DV_DURATION' ? wtInputs(node).map(({ suffix }) => String(suffix ?? '')).filter((unit) => DURATION_PARTS[unit]) : [];
    if (own.length) units[flatPath] = own;
  }
  return units;
}

function numberOf({ flatPath }: Leaf, value: string, whole = false): number {
  const number = Number(value.trim().replace(',', '.'));
  if (!value.trim() || !Number.isFinite(number)) throw new TestValueError(flatPath, t('„{value}“ ist keine Zahl.', { value }));
  if (whole && !Number.isInteger(number)) throw new TestValueError(flatPath, t('Hier ist nur eine ganze Zahl möglich.'));
  return number;
}

/** Writes the value as EHRbase expects it for this data type. */
function write(out: Record<string, unknown>, leaf: Leaf, { value, unit, code, terminology, coded }: MappingTestValue): void {
  const { flatPath, rmType, node } = leaf;
  const set = (suffix: string, content: unknown): void => { out[`${flatPath}${suffix}`] = content; };
  const moment = (pattern: RegExp, name: string): void => {
    if (!pattern.test(value) || (rmType !== 'DV_TIME' && Number.isNaN(Date.parse(value)))) throw new TestValueError(flatPath, t('„{value}“ ist {name}.', { value, name }));
    set('', value);
  };
  switch (rmType) {
    case 'DV_QUANTITY': {
      const permitted = wtUnitOptions(wtUnitInput(node)?.list).map((option) => option.unit);
      set('|magnitude', numberOf(leaf, value));
      set('|unit', unit || permitted[0] || 'mm');
      if (unit && permitted.length && !permitted.includes(unit)) throw new TestValueError(flatPath, t('Die Einheit „{unit}“ sieht das Template nicht vor.', { unit }));
      return;
    }
    case 'DV_COUNT': return set('', numberOf(leaf, value, true));
    case 'DV_PROPORTION': {
      const number = numberOf(leaf, value);
      try { numberLeaf(leaf)?.write(out, number); } catch (error) { throw new TestValueError(flatPath, error instanceof Error ? error.message : t('Dieser Wert ist hier nicht möglich.')); }
      return;
    }
    case 'DV_DURATION': {
      const [before, after] = DURATION_PARTS[unit || 'minute'] ?? ['PT', 'M'];
      return set('', `${before}${numberOf(leaf, value, true)}${after}`);
    }
    case 'DV_BOOLEAN': return set('', value === 'true');
    case 'DV_DATE_TIME': return moment(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, t('kein Zeitpunkt'));
    case 'DV_DATE': return moment(/^\d{4}-\d{2}-\d{2}$/, t('kein Datum'));
    case 'DV_TIME': return moment(/^\d{2}:\d{2}(?::\d{2})?/, t('keine Uhrzeit'));
    case 'DV_IDENTIFIER': return set('|id', value);
    case 'DV_ORDINAL':
    case 'DV_CODED_TEXT':
    case 'CODE_PHRASE': {
      const selection = codedOptions(leaf);
      if (selection) {
        const option = selection.options.findIndex((entry) => entry.code === value);
        if (option < 0) throw new TestValueError(flatPath, t('„{value}“ steht nicht in der Auswahl.', { value }));
        return selection.write(out, option);
      }
      set('|code', code || value); set('|value', value); set('|terminology', terminology || 'local');
      return;
    }
    case 'DV_TEXT':
      if (code && coded) { set('|code', code); set('|value', value); set('|terminology', terminology || 'local'); return; }
      set('', value);
      if (code) { set('/_mapping:0|match', '='); set('/_mapping:0/target|code', code); set('/_mapping:0/target|terminology', terminology || 'local'); }
      return;
    default:
      set('', value);
      if (rmType === 'DV_PARSABLE') set('|formalism', 'text/plain');
  }
}

/** One document with the values somebody chose, ready to be saved. */
export function buildTestDocument({ tree, fields, values, prefer, coded, language, author, time }: TestDocumentRequest): Record<string, unknown> {
  const known = new Set(fields);
  const filled = values && Object.keys(values).filter((path) => values[path]?.value.trim());
  const wanted = filled ? new Set(filled) : prefer;
  const [document = {}] = buildProbe({
    tree, fields: known, maxDocuments: 1, round: 1, author, ...(filled ? { only: new Set(filled) } : {}),
    ...(wanted ? { prefer: wanted } : {}), ...(coded ? { coded } : {}), ...(language ? { language } : {}),
  }).documents;
  const leaves = leavesByPath(tree, known);
  const holds = (path: string): string[] => Object.keys(document).filter((key) => key === path || key.startsWith(`${path}|`) || key.startsWith(`${path}/_mapping`));
  for (const path of filled ?? []) {
    const [leaf, entry] = [leaves.get(path), values?.[path]];
    if (!leaf || !entry) throw new TestValueError(path, t('Dieses Feld gibt es im Template nicht.'));
    const keys = holds(path);
    if (!keys.length) throw new TestValueError(path, t('Dieses Feld kann onEHR nicht füllen, oder ein anderes Feld belegt schon seinen Platz.'));
    keys.forEach((key) => { delete document[key]; });
    write(document, leaf, entry);
  }
  document[DOCUMENT_AUTHOR] = author;
  if (time) document[DOCUMENT_TIME] = time;
  return document;
}
