import type { CanonicalForm } from '../canonical';

export {
  flattenResource, isContentPath, readableConditionPath, codeSystemName, shortUrl, PROBE_CODE_SYSTEM, type FhirLeaf,
} from './resource';
export {
  FHIR_RESOURCE_TYPES, describeFhirPath, fhirElementOf, fhirElements, fhirPathWords, fhirPlaceOf, fhirResourceLabel, plainFhirPath,
  type FhirElement, type FhirElementKind,
} from './elements';
export {
  countMappingOutcomes, mergeMappingResults,
  type MappingCounts, type MappingFieldResult, type MappingOutcome, type MappingReason, type MappingTarget, type MappingTranslation,
} from './result';
export {
  changedTestValues, otherTypesOf, readMappingTest, readTestValues, TEST_AUTHOR,
  type MappingTest, type MappingTestStart, type MappingTestValue, type MappingTestValues, type TestReading, type TestState,
} from './testValues';
export { boundTemplateFields, fieldFindings, type BoundFields, type FieldFinding, type MappingFindings } from './forms';
export { suggestFhirPlan, suggestFhirResourceType, suggestFhirTargets, type FhirSuggestion, type SuggestField } from './suggest';
export {
  fhirMappingOf, otherVersionOf, valuePaths, withoutIntervals,
  type ConnectionMapping, type FhirArrival, type MappingField, type MappingForm, type MappingOverview, type MappingOverviewTemplate, type MappingPlanEntry,
  type MappingProblem, type MappingRun, type MappingRunResult, type MappingSystem, type MappingTemplateDetail,
} from './view';

/**
 * Which FHIR resource a Form Section's submitted data should show up as on
 * the FHIR CDR - set by a designer via the FormBuilder "FHIR" tab.
 * The platform converts a committed openEHR Composition into FHIR server-side
 * (see apps/api/src/services/fhirCdrService.ts's own doc comment); this key
 * only records *what to search for* to verify that conversion landed, it
 * never drives a write - Forms itself never authors these resources.
 */
export const FORM_FHIR_MAPPING_EXTENSION_KEY = 'formbuilder.fhir-mapping' as const;

export interface FormFhirMapping {
  /** e.g. "ServiceRequest", "Procedure", "Observation", "MedicationRequest". */
  resourceType: string;
  /** Extra FHIR search parameters beyond `patient=<fhirPatientId>`, e.g. { code: '...' }. */
  searchParams?: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a FHIR resource is what became of this version of an openEHR
 * document. The platform keeps the id of the document and counts `meta.versionId` along
 * with its versions (seen on the real system). Without a number the id decides.
 * Not for `Patient`: a person has an id of their own in FHIR.
 */
export function isConvertedFrom(resource: Record<string, unknown> | undefined, versionUid: string): boolean {
  const [id, , version] = versionUid.split('::');
  const meta = isRecord(resource?.meta) ? resource.meta : {};
  return resource?.id === id && !(Number(meta.versionId) < Number(version));
}

/** `null` when the form has no FHIR mapping configured yet - not an error,
 * most forms don't have one. */
export function getFormFhirMapping(
  form: Pick<CanonicalForm, 'layout'> & { extensions?: Record<string, unknown> },
): FormFhirMapping | null {
  const raw = form.extensions?.[FORM_FHIR_MAPPING_EXTENSION_KEY];
  if (!isRecord(raw) || typeof raw.resourceType !== 'string' || !raw.resourceType.trim()) return null;
  const searchParams = isRecord(raw.searchParams)
    ? Object.fromEntries(Object.entries(raw.searchParams).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : undefined;
  return {
    resourceType: raw.resourceType.trim(),
    ...(searchParams && Object.keys(searchParams).length > 0 ? { searchParams } : {}),
  };
}
