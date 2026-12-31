import { currentLocale, PROBE_CODE_SYSTEM, type MappingField, t } from 'core';

/** How the test value of a field is entered. */
export type ValueKind = 'choice' | 'number' | 'date' | 'moment' | 'time' | 'text';

const KINDS: Record<string, ValueKind> = {
  DV_BOOLEAN: 'choice', DV_QUANTITY: 'number', DV_COUNT: 'number', DV_PROPORTION: 'number', DV_DURATION: 'number', DV_DATE: 'date', DV_DATE_TIME: 'moment', DV_TIME: 'time',
  DV_TEXT: 'text', DV_PARSABLE: 'text', DV_CODED_TEXT: 'text', CODE_PHRASE: 'text', DV_IDENTIFIER: 'text', DV_URI: 'text', DV_EHR_URI: 'text',
};

/** Nothing for data types onEHR cannot fill, and for what belongs to the document as a whole. */
export function valueKind({ flatPath, rmType, options }: Pick<MappingField, 'flatPath' | 'rmType' | 'options'>): ValueKind | undefined {
  if (flatPath.startsWith('ctx/')) return undefined;
  return options?.length ? 'choice' : KINDS[rmType];
}

const YES_NO = [{ code: 'true', text: t('Ja') }, { code: 'false', text: t('Nein') }];
export const choicesOf = ({ rmType, options }: Pick<MappingField, 'rmType' | 'options'>): ReadonlyArray<{ code: string; text: string }> =>
  (rmType === 'DV_BOOLEAN' ? YES_NO.filter(({ code }) => !options?.length || options.some((option) => option.code === code)) : options ?? []);

const pad = (value: number): string => String(value).padStart(2, '0');

/** The moment of a document as the clock on the wall shows it, for a date field in the browser. */
export function toLocalMoment(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function fromLocalMoment(local: string): string {
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : `${date.toISOString().slice(0, 19)}Z`;
}

/** A date from FHIR as the fields beside it show theirs. Everything else stays as it is. */
export function readableContent(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return value;
  return new Date(value).toLocaleString(currentLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const LIMITS: Array<[RegExp, string]> = [[/at least/g, t('mindestens')], [/at most/g, t('höchstens')], [/less than/g, t('kleiner als')], [/greater than/g, t('größer als')], [/ and /g, t(' und ')]];

/** Why EHRbase refused a document. It names the place by its technical path, once for every rule that was broken. */
export function refusalText(message: string): string {
  const reasons = [...new Set(message.split(/, (?=\/(?:content|context)\b)/).map((part) => part.replace(/^\/(?:content|context)\b.*?: /, '').trim()))].map((reason) => {
    const limit = /^The value \S+ must be (.+?)\.?$/.exec(reason)?.[1];
    if (!limit) return reason;
    const numbers = limit.replace(/\d[\d,]*(?:\.\d+)?/g, (number) => Number(number.replace(/,/g, '')).toLocaleString(currentLocale()));
    return t('Der Wert muss {reduce} sein.', { reduce: LIMITS.reduce((text, [english, german]) => text.replace(english, german), numbers) });
  });
  return t('EHRbase nimmt das Dokument so nicht an. {reasons}', { reasons: reasons.join(' ') });
}

const UNITS: Record<string, string> = {
  year: t('Jahre'), month: t('Monate'), week: t('Wochen'), day: t('Tage'), hour: t('Stunden'), minute: t('Minuten'), second: t('Sekunden'),
  Cel: '°C', '[degF]': '°F', degF: '°F', 'mm[Hg]': 'mmHg', 'cm[H2O]': 'cmH₂O', 'kg/m2': 'kg/m²', '[lb_av]': 'lb', '[in_i]': 'in',
};
export const unitTitle = (unit: string): string => UNITS[unit] ?? unit;

export interface CodeSystem { id: string; label: string; /** A code that exists, to begin with. */ example: string }

/** Written as the names a platform uses in FHIR. Any other can be typed in. */
export const CODE_SYSTEMS: readonly CodeSystem[] = [
  { id: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', label: 'ICD-10-GM', example: 'I10.90' },
  { id: 'http://snomed.info/sct', label: 'SNOMED CT', example: '38341003' },
  { id: 'http://fhir.de/CodeSystem/bfarm/ops', label: 'OPS', example: '5-470.11' },
  { id: 'http://fhir.de/CodeSystem/bfarm/atc', label: 'ATC', example: 'C07AB02' },
  { id: 'http://loinc.org', label: 'LOINC', example: '8480-6' },
];
export const codeSystemLabel = (id: string): string => CODE_SYSTEMS.find((system) => system.id === id)?.label ?? (id === PROBE_CODE_SYSTEM ? t('Erfundenes Codesystem') : id);

/** Which fields can carry a code along with their text. */
export const takesCode = ({ rmType, options }: Pick<MappingField, 'rmType' | 'options'>): boolean => !options?.length && ['DV_TEXT', 'DV_CODED_TEXT', 'CODE_PHRASE'].includes(rmType);
