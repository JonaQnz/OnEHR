import type { MappingCounts, MappingFieldResult } from './result';
import type { MappingTestStart } from './testValues';

/** One conversion between two formats that a connected system carries out, as its configuration lists it. */
export interface ConnectionMapping {
  id: string;
  name: string;
  version?: string;
  /** False for a conversion that is listed but switched off. */
  active: boolean;
  /** For example protocol 'FHIR' with type 'Condition', or protocol 'HL7v2' with type 'OBX'. */
  source: { protocol: string; type: string };
  target: { protocol: string; type: string };
  /** The openEHR template on one of the two sides. */
  templateId?: string;
  /** What an incoming message must contain. Several values mean one of them, no value means any. */
  conditions: readonly { path: string; values: readonly string[] }[];
}

/** Why something cannot be shown or done, in words for the person in front of the screen. */
export interface MappingProblem {
  code: string;
  message: string;
}

/** The connected system whose mappings are shown. */
export interface MappingSystem {
  name: string;
  purpose?: 'test' | 'production';
  /** When the list of mappings was read. */
  loadedAt?: string;
  problem?: MappingProblem;
}

/** A field of a template as the mapping pages list it. */
export interface MappingField {
  flatPath: string;
  label: string;
  rmType: string;
  /** Headings above it, outermost first. */
  section: string[];
  /** Set where one entry can be filled in with different data types, e.g. "Zeitraum" or "Text". */
  variant?: string;
  repeatable: boolean;
  options?: Array<{ code: string; text: string }>;
}

export interface MappingForm {
  id: string;
  /** The same for all versions of a form. */
  lineageId: string;
  name: string;
  version: string;
  status: string;
  /** Flat paths of the template's fields that this form shows. */
  fields: string[];
}

/** Where a field is meant to arrive. */
export interface MappingPlanEntry {
  flatPath: string;
  resourceType: string;
  /** As in fhirElements. */
  targetPath: string;
  note?: string;
  updatedAt: string;
}

export interface MappingRun {
  id: string;
  templateId: string;
  resourceType: string;
  mappingVersion?: string;
  status: 'running' | 'finished' | 'failed' | 'cancelled';
  step: string;
  progress: { planned?: number; saved?: number; arrived?: number };
  message?: string;
  /** Test documents that still have to be deleted. */
  remaining: number;
  /** Deleted test documents that FHIR still shows. */
  leftInFhir?: number;
  startedAt: string;
  /** Missing until everything is tidied up. */
  finishedAt?: string;
}

export interface MappingRunResult extends MappingRun {
  results: MappingFieldResult[];
  unexplained: string[];
  /** One invented document and what became of it. */
  sample?: { document: Record<string, unknown>; resource: unknown };
}

export interface MappingOverviewTemplate {
  templateId: string;
  /** What the template becomes in FHIR; `null` without a mapping. */
  resourceType: string | null;
  forms: Array<Omit<MappingForm, 'fields'> & { fields: number; arrives: number }>;
  /** The last finished run. */
  run?: Pick<MappingRun, 'id' | 'startedAt'> & { counts: MappingCounts; outdated: boolean };
  planned: number;
}

export interface MappingOverview {
  system: MappingSystem;
  mappings: ConnectionMapping[];
  templates: MappingOverviewTemplate[];
  /** Why the templates of EHRbase are missing from the list. */
  templatesProblem?: MappingProblem;
}

export interface MappingTemplateDetail {
  system: MappingSystem;
  templateId: string;
  resourceType: string | null;
  /** All conversions into and out of this template. */
  mappings: ConnectionMapping[];
  fields: MappingField[];
  forms: MappingForm[];
  plan: MappingPlanEntry[];
  /** The last finished run. */
  run?: MappingRunResult & { outdated: boolean };
  /** The one before, to see what changed. */
  previous?: Pick<MappingRunResult, 'id' | 'startedAt' | 'mappingVersion' | 'results'>;
  /** A newer run that is not finished, or failed. */
  latest?: MappingRun;
  /** Why no run can be started. */
  blocked?: MappingProblem;
  /** What single values are tested with. Missing where nothing can be tested. */
  test?: MappingTestStart;
  /** Only for a template without a mapping. */
  suggestion?: {
    /** What it probably is in FHIR. */
    resourceType: string;
    /** Another version of the same template that has a mapping. */
    templateId?: string;
  };
}

/** What became of a document that was sent, as the check afterwards found it. */
export interface FhirArrival {
  id: string;
  at: string;
  ehrId?: string;
  resourceType: string;
  /** `failed`: FHIR could not be asked, so nobody knows. */
  state: 'arrived' | 'missing' | 'failed';
}

const withoutVersion = (templateId: string): string => templateId.replace(/\.v\d[\w.-]*$/, '');

/** Another version of the same template that has a mapping, the newest first. */
export function otherVersionOf(templateId: string, mapped: Iterable<string>): string | undefined {
  return [...new Set(mapped)].filter((id) => id !== templateId && withoutVersion(id) === withoutVersion(templateId))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
}

/** The conversion that decides what a template becomes in FHIR. */
export function fhirMappingOf(mappings: readonly ConnectionMapping[], templateId: string): ConnectionMapping | undefined {
  const candidates = mappings.filter((mapping) => mapping.templateId === templateId && mapping.source.protocol === 'FHIR' && mapping.target.protocol === 'openEHR');
  return candidates.find(({ active }) => active) ?? candidates[0];
}

const boundsOf = (flatPath: string): string[] => [`${flatPath}/lower`, `${flatPath}/upper`];

/** An interval holds nothing itself, its values are in its beginning and its end. So these are listed and counted, the interval is not. */
export function withoutIntervals<T extends { flatPath: string }>(entries: readonly T[]): T[] {
  const paths = new Set(entries.map(({ flatPath }) => flatPath));
  return entries.filter(({ flatPath }) => !boundsOf(flatPath).some((bound) => paths.has(bound)));
}

/** The same for paths alone, as a form lists them: an interval stands for its bounds, as far as they are known. */
export function valuePaths(paths: readonly string[], known: { has(flatPath: string): boolean }): string[] {
  return [...new Set(paths.flatMap((path) => {
    const bounds = boundsOf(path).filter((bound) => known.has(bound));
    return bounds.length ? bounds : [path];
  }))];
}
