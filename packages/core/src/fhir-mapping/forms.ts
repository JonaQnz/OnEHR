import type { CanonicalForm, FormElementLayout } from '../canonical';
import { collectRuntimeFields } from '../form-runtime';
import type { MappingFieldResult, MappingOutcome } from './result';
import { valuePaths, type MappingPlanEntry } from './view';

export interface BoundFields {
  fields: string[];
  /** Text fields that are saved together with a code. */
  coded: string[];
}

/** A repeated entry is one field for the mapping. */
const withoutIndexes = (flatPath: string): string => flatPath.replace(/:\d+(?=\/|$)/g, '');

/** Which fields of which templates a form shows. */
export function boundTemplateFields(definition: CanonicalForm): Map<string, BoundFields> {
  const templates = new Map<string, BoundFields>();
  for (const { id } of definition.sourceTemplates ?? []) templates.set(id, { fields: [], coded: [] });
  const only = definition.sourceTemplates?.length === 1 ? definition.sourceTemplates[0]?.id : undefined;
  for (const field of collectRuntimeFields(definition)) {
    const binding = field.binding as FormElementLayout['binding'];
    const template = templates.get(binding?.templateId ?? only ?? '');
    if (!template || !binding?.flatPath) continue;
    const flatPath = withoutIndexes(binding.flatPath);
    if (!template.fields.includes(flatPath)) template.fields.push(flatPath);
    if (field.codeMappings) template.coded.push(flatPath);
  }
  return templates;
}

/** What is known about the fields of a template, without the rest of its page. */
export interface MappingFindings {
  /** The last finished run. */
  run?: { resourceType: string; startedAt: string; results: MappingFieldResult[] };
  plan: MappingPlanEntry[];
}

/** What becomes of a field someone puts into a form. */
export interface FieldFinding {
  /** `partly`: of an interval only the beginning or only the end. */
  outcome: MappingOutcome | 'partly';
  /** Filled in, it keeps the whole document from arriving. */
  blocks: boolean;
  /** Paths in the FHIR resource its value turns up at. */
  targets: string[];
  plan?: MappingPlanEntry;
}

/** Looks up what is known about a field. An interval arrives as far as its beginning and its end do. */
export function fieldFindings({ run, plan }: MappingFindings): (flatPath: string) => FieldFinding {
  const results = new Map(run?.results.map((result) => [result.flatPath, result]));
  return (flatPath) => {
    const paths = valuePaths([withoutIndexes(flatPath)], results);
    const found = paths.flatMap((path) => results.get(path) ?? []);
    const outcomes = new Set(found.map(({ outcome }) => outcome));
    const planned = plan.find((entry) => paths.includes(entry.flatPath));
    return {
      outcome: outcomes.size > 1 ? 'partly' : [...outcomes][0] ?? 'untested',
      blocks: found.some(({ reason }) => reason === 'blocks'),
      targets: [...new Set(found.flatMap(({ targets }) => targets.map(({ path }) => path)))],
      ...(planned ? { plan: planned } : {}),
    };
  };
}
