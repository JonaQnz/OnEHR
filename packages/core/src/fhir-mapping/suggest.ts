import { FHIR_RESOURCE_TYPES, fhirElements, type FhirElement, type FhirElementKind } from './elements';

/** What is needed of a field to propose a target. Matches FieldRegistryItem. */
export interface SuggestField {
  flatPath: string;
  rmType: string;
  label?: string;
  /** Which end of an interval it is, or which data type of several. */
  variant?: string;
}

export interface FhirSuggestion {
  element: FhirElement;
  /** Higher is better; only comparable within one field. */
  score: number;
  /** The words of the field's name that led here, for "weil …". */
  because: string[];
}

/** How well an openEHR data type fits into a kind of element. Missing means: does not fit. */
const FITS: Record<string, Partial<Record<FhirElementKind, number>>> = {
  DV_CODED_TEXT: { concept: 1, code: 1, text: 0.6, boolean: 0.3, identifier: 0.3 },
  CODE_PHRASE: { concept: 1, code: 1 },
  DV_TEXT: { text: 1, concept: 0.95, code: 0.6, identifier: 0.7 },
  DV_ORDINAL: { concept: 1, number: 0.7, quantity: 0.6 },
  DV_SCALE: { concept: 1, quantity: 0.7 },
  DV_BOOLEAN: { boolean: 1, concept: 0.6, code: 0.6 },
  DV_QUANTITY: { quantity: 1, number: 0.4 },
  DV_PROPORTION: { quantity: 1, number: 0.4 },
  DV_COUNT: { number: 1, quantity: 0.8, text: 0.3 },
  DV_DATE_TIME: { date: 1 },
  DV_DATE: { date: 1 },
  DV_TIME: { time: 1 },
  DV_DURATION: { duration: 1, quantity: 0.6, text: 0.4 },
  DV_IDENTIFIER: { identifier: 1, text: 0.5 },
  DV_URI: { text: 0.6, reference: 0.6, identifier: 0.5 },
  DV_EHR_URI: { reference: 0.8, text: 0.4 },
  DV_PARSABLE: { text: 1 },
  DV_MULTIMEDIA: { text: 0.3 },
};

/** Names of tree levels every template has. They say nothing about the content. */
const EMPTY_WORDS = new Set([
  'any', 'event', 'value', 'coded', 'date', 'time', 'name', 'the', 'of', 'and', 'or', 'in', 'on', 'der', 'die', 'das', 'und', 'oder', 'des',
  'tree', 'list', 'item', 'data', 'details', 'management', 'context', 'identification', 'observation', 'code',
  'clinical', 'klinisch', 'klinische', 'klinischer', 'klinisches', 'klinischen',
]);
/** Say which end of an interval is meant, not what the interval is about. */
const BOUNDS = new Set(['lower', 'upper', 'von', 'bis', 'beginn', 'ende']);
/** What belongs to the case, like its beginning, says nothing about the content of the document. */
const CASE = new Set(['case', 'fall', 'encounter', 'aufenthalt']);
/** `…_value` levels name the data type of an alternative, not the content. */
const TYPE_LEVEL = /^(?:interval<[^>]+>|coded_text|text|quantity|count|date_time|date|time|duration|identifier|uri|ehr_uri|proportion|ordinal|scale|boolean|parsable|multimedia)_value$/;

function words(name: string): string[] {
  return name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1);
}

interface FieldWords {
  /** Every word with how much it says. The field's own name counts most, its group a little: "Tree / Dosage / Dose" is about a dose. */
  weights: Map<string, number>;
  /** The name in the template and the name in the form, usually one English and one German. */
  names: string[][];
}

function wordsOf(field: SuggestField): FieldWords {
  const levels = field.flatPath.split('/').slice(1).filter((level) => !TYPE_LEVEL.test(level));
  const bound = levels[levels.length - 1];
  const isBound = bound === 'lower' || bound === 'upper';
  const own = levels.slice(isBound ? -2 : -1);
  const names = [own.flatMap(words), words(`${field.label ?? ''} ${(isBound && field.variant) || ''}`)];
  const weights = new Map<string, number>();
  const add = (word: string, weight: number) => { if ((weights.get(word) ?? 0) < weight) weights.set(word, weight); };
  names.flat().forEach((word) => add(word, EMPTY_WORDS.has(word) ? 0.35 : 1));
  levels.slice(0, -own.length).slice(-2).flatMap(words).forEach((word) => add(word, EMPTY_WORDS.has(word) ? 0 : 0.4));
  return { weights, names: names.map((name) => name.filter((word) => !EMPTY_WORDS.has(word))).filter((name) => name.length) };
}

/** Compounds end in them, but what comes before decides: a "Remissionsstatus" is not just any status. */
const LOOSE_ENDS = new Set(['status', 'datum', 'nummer', 'kennung', 'zeitpunkt', 'ergebnis', 'messung', 'kriterium']);

/** Also with another ending. Of a German compound the end counts: a "Verlaufsnotiz" is a "Notiz", but a "Gemeindeschlüssel" is no "Gemeinde". */
function isKindOf(word: string, known: string): boolean {
  if (word === known) return true;
  if (Math.min(word.length, known.length) < 5) return false;
  return (Math.abs(word.length - known.length) <= 3 && (word.startsWith(known) || known.startsWith(word))) || (word.endsWith(known) && !LOOSE_ENDS.has(known));
}

/** Words that only repeat what kind of value an element holds. */
const KIND_WORDS: Partial<Record<FhirElementKind, RegExp>> = {
  identifier: /^(?:ids?|identifi\w*|kennung\w*|kennzeichnung|number|nummer|\w+nummer|schlüssel|key)$/,
  date: /^(?:datum|zeit|zeitpunkt|zeitstempel|timestamp)$/,
  number: /^(?:anzahl|number|nummer)$/,
};

/** Best first. Empty when nothing about the field's type or name points anywhere. */
export function suggestFhirTargets(field: SuggestField, resourceType: string, limit = 5): FhirSuggestion[] {
  const fits = FITS[field.rmType.replace(/^DV_INTERVAL<(.+)>$/, '$1')] ?? {};
  const { weights, names } = wordsOf(field);
  const aboutCase = names.flat().some((word) => CASE.has(word));
  const suggestions: FhirSuggestion[] = [];
  for (const element of fhirElements(resourceType)) {
    const fit = fits[element.kind];
    // Free text is only an identifier when it says so.
    const byKind = (word: string): boolean => KIND_WORDS[element.kind]?.test(word) ?? false;
    if (!fit || (element.kind === 'identifier' && field.rmType !== 'DV_IDENTIFIER' && !names.flat().some(byKind))) continue;
    if (aboutCase && !element.words.some((word) => CASE.has(word))) continue;
    const meant = (word: string): boolean => element.words.some((known) => isKindOf(word, known));
    const because: string[] = [];
    let match = 0;
    for (const [word, weight] of weights) if (weight > 0 && meant(word)) { match += weight; because.push(word); }
    // Words the element expects but the field lacks make a target less likely: "onset last" is not "onset first".
    const coverage = match / (match + 0.15 * Math.max(0, element.words.length / 2 - match) + 0.0001);
    // Words of the field that the element does not explain do so too: "status of clothing" is not the status.
    const explains = (name: string[]): number => {
      const known = name.filter((word) => meant(word) || byKind(word)).length;
      return known / (known + name.filter((word) => !meant(word) && !byKind(word) && !BOUNDS.has(word)).length || 1);
    };
    const explained = names.length ? Math.max(...names.map(explains)) : 1;
    const score = fit * match * (0.75 + 0.25 * coverage) * (0.2 + 0.8 * explained);
    if (score > 0.3) suggestions.push({ element, score: Math.round(score * 100) / 100, because });
  }
  suggestions.sort((a, b) => b.score - a.score || a.element.path.length - b.element.path.length);
  const main = mainValue(field, resourceType, false);
  if (main && !suggestions.some(({ element }) => element.path === main.path)) suggestions.push({ element: main, score: 0.3, because: [] });
  return suggestions.slice(0, limit);
}

/** Written once per document and never the result of a measurement. */
const ABOUT_DOCUMENT = /^(?:ctx\/|[^/]+\/context\/)/;

/** The value a measurement is about has no telling name of its own ("Gewicht"), only its type gives it away. */
function mainValue(field: SuggestField, resourceType: string, several: boolean): FhirElement | undefined {
  if (resourceType !== 'Observation' || ABOUT_DOCUMENT.test(field.flatPath)) return undefined;
  const kind = ({
    DV_QUANTITY: 'Quantity', DV_PROPORTION: 'Quantity', DV_COUNT: 'Integer', DV_CODED_TEXT: 'CodeableConcept', DV_ORDINAL: 'CodeableConcept',
    DV_TEXT: 'String', DV_BOOLEAN: 'Boolean',
  } as Record<string, string>)[field.rmType];
  return kind ? fhirElements(resourceType).find((element) => element.path === `${several ? 'component.' : ''}value${kind}`) : undefined;
}

/** Weaker matches are shown when someone asks for one field, but not proposed for a whole template. */
const GOOD = 0.65;
/** A second choice must be nearly as good as the first. No proposal is better than a wrong one. */
const SECOND_CHOICE = 0.8;

/**
 * One proposal per field for a whole template. An element that holds a single
 * entry is given to the best matching field only, so no two fields end up
 * overwriting each other. `used` are elements that other fields already fill.
 */
export function suggestFhirPlan(fields: SuggestField[], resourceType: string, used: Iterable<string> = []): Map<string, FhirElement> {
  const plan = new Map<string, FhirElement>();
  /** Which entry got an element. Alternatives of one entry share it, because only one of them is ever filled in. */
  const taken = new Map<string, string | undefined>([...used].map((path) => [path, undefined]));
  // The beginning of a period stands for its date where there is room for only one.
  const entryOf = ({ flatPath }: SuggestField): string => flatPath.split('/').filter((level) => !TYPE_LEVEL.test(level)).join('/').replace(/\/lower$/, '');
  const isFree = (element: FhirElement, field: SuggestField): boolean => element.list || !taken.has(element.path) || taken.get(element.path) === entryOf(field);
  const candidates = fields
    .flatMap((field) => suggestFhirTargets(field, resourceType).map((suggestion, _index, [best]) => ({ field, suggestion, best: best!.score })))
    .filter(({ suggestion, best }) => suggestion.score >= Math.max(GOOD, best * SECOND_CHOICE))
    .sort((a, b) => b.suggestion.score - a.suggestion.score);
  for (const { field, suggestion: { element } } of candidates) {
    if (plan.has(field.flatPath) || !isFree(element, field)) continue;
    plan.set(field.flatPath, element);
    taken.set(element.path, entryOf(field));
  }
  // Text without a telling name may be anything, so it is left to a person.
  const open = fields.filter((field) => field.rmType !== 'DV_TEXT' && !plan.has(field.flatPath) && mainValue(field, resourceType, false));
  for (const field of open) {
    const element = mainValue(field, resourceType, open.length > 1);
    if (element && isFree(element, field)) { plan.set(field.flatPath, element); taken.set(element.path, entryOf(field)); }
  }
  return plan;
}

/** Every resource has these, so they say nothing about which one fits. */
const EVERYWHERE = /^(?:note|identifier|encounter|context|status|statusReason|category|reasonCode|basedOn)\b/;

/** openEHR and FHIR both keep what was observed, judged, ordered and done apart. */
const RESOURCES_OF_ENTRY: Record<string, string[]> = {
  OBSERVATION: ['Observation', 'DiagnosticReport'],
  EVALUATION: ['Condition', 'AllergyIntolerance', 'MedicationStatement'],
  INSTRUCTION: ['ServiceRequest', 'MedicationRequest'],
  ACTION: ['Procedure', 'MedicationAdministration', 'Immunization'],
};
/** Other words that templates use for a resource. */
const ALSO_CALLED: Record<string, string> = {
  AllergyIntolerance: 'allergy unverträglichkeit', Composition: 'document brief letter', Condition: 'diagnosis problem', Immunization: 'vaccination',
  Patient: 'person', Procedure: 'operation prozedur eingriff', ServiceRequest: 'order auftrag', Specimen: 'sample',
};

/**
 * Which resource a template without a mapping probably belongs to: one that is
 * called like it, else the one with room for most of its fields. `entries`
 * holds the kind of openEHR entry of each field, e.g. "OBSERVATION".
 */
export function suggestFhirResourceType(templateId: string, fields: SuggestField[], entries: readonly string[] = []): string {
  const split = (name: string): string[] => words(name.replace(/([a-zäöü])([A-ZÄÖÜ])/g, '$1 $2').replace(/_/g, ' '));
  const about = split(templateId.replace(/\.v\d.*$/, ''));
  const content = fields.filter(({ flatPath }) => !ABOUT_DOCUMENT.test(flatPath));
  // An order beside a result only says who asked for it.
  const kinds = entries.some((entry) => entry !== 'INSTRUCTION') ? entries.filter((entry) => entry !== 'INSTRUCTION') : entries;
  let best = { type: 'Observation', points: 0 };
  for (const { type, label } of FHIR_RESOURCE_TYPES) {
    const names = [...split(type), ...words(label), ...words(ALSO_CALLED[type] ?? '')];
    const named = about.filter((word) => names.some((name) => isKindOf(word, name))).length;
    const places = new Set([...suggestFhirPlan(content, type).values()].map(({ path }) => path).filter((path) => !EVERYWHERE.test(path)));
    const share = kinds.filter((entry) => RESOURCES_OF_ENTRY[entry]?.includes(type)).length / (kinds.length || 1);
    const points = named * 20 + places.size * (1 + share);
    if (points > best.points) best = { type, points };
  }
  return best.type;
}
