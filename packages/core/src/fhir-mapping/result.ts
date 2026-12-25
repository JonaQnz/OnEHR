/** What a test run found out about one field of a template. */
export type MappingOutcome =
  /** Its value turned up in the FHIR resource. */
  | 'arrives'
  /** It was filled in, and nothing in the FHIR resource follows it. */
  | 'lost'
  /** Something follows it, but it cannot be told apart from another field. */
  | 'unclear'
  /** Not filled in by the run, see `reason`. */
  | 'untested';

export type MappingReason =
  /** The template allows a single value and demands it, so nothing can change. */
  | 'one-value'
  /** Another field changes in step with this one. */
  | 'shared'
  /** onEHR cannot make up test values for this data type. */
  | 'unsupported'
  /** The document did not turn up as a FHIR resource. */
  | 'not-converted'
  /** With this field filled in, the whole document does not turn up. */
  | 'blocks'
  /** EHRbase does not accept a document with the test value. */
  | 'refused'
  /** More to test than one run may write. */
  | 'no-room';

/** What became of one option of a selection field. Empty `values`: this option does not arrive. */
export interface MappingTranslation {
  code: string;
  text: string;
  values: string[];
}

export interface MappingTarget {
  /** As flattenResource writes it. */
  path: string;
  translations?: MappingTranslation[];
  /** Only filled while another field holds one of these options. */
  when?: { flatPath: string; options: string[] };
}

export interface MappingFieldResult {
  flatPath: string;
  outcome: MappingOutcome;
  /** For `unclear` these are the possible targets. */
  targets: MappingTarget[];
  reason?: MappingReason;
  /** Arrives only while other fields are empty, e.g. because another field takes precedence. */
  onlyAlone?: boolean;
}

const RANK: Record<MappingOutcome, number> = { arrives: 3, unclear: 2, lost: 1, untested: 0 };

/** Adds what a later part of the run found out. A proven target is never lost again. */
export function mergeMappingResults(earlier: MappingFieldResult[], later: MappingFieldResult[], alone = false): MappingFieldResult[] {
  const merged = new Map(earlier.map((result) => [result.flatPath, result]));
  for (const result of later) {
    const before = merged.get(result.flatPath);
    if (before && RANK[before.outcome] >= RANK[result.outcome]) continue;
    merged.set(result.flatPath, alone && before && before.outcome === 'lost' && result.outcome === 'arrives' ? { ...result, onlyAlone: true } : result);
  }
  return [...merged.values()];
}

export type MappingCounts = Record<MappingOutcome, number>;

export function countMappingOutcomes(results: Array<{ outcome: MappingOutcome }>): MappingCounts {
  const counts: MappingCounts = { arrives: 0, lost: 0, unclear: 0, untested: 0 };
  results.forEach(({ outcome }) => { counts[outcome] += 1; });
  return counts;
}
