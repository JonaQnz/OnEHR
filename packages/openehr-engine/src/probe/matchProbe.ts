import { flattenResource, type FhirLeaf, type MappingFieldResult, type MappingTarget } from 'core';
import { splitsOf, type PlannedField, type ProbePlan, type ProbeValue } from './buildProbe';

/** Says nothing about the form data: identity, bookkeeping and the human readable summary. */
const IGNORED = /^(?:resourceType|id|language|implicitRules|contained)$|^(?:meta|text)\.|\.url$/;

export interface ProbeMatch {
  results: MappingFieldResult[];
  /** Paths that change from document to document without following any single field. */
  unexplained: string[];
}

const HALF_DAY = 43_200_000;

function sameDay(value: string, day: number): boolean {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return false;
  // Every test date is a day of its own around noon, so no time zone moves it onto another one.
  const moment = Date.parse(value.length === 10 ? `${value}T12:00:00Z` : /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(moment) && Math.abs(moment - day) < HALF_DAY;
}

function carries(leaf: FhirLeaf, { token, numbers, day, exact }: ProbeValue): boolean {
  if (token) return typeof leaf.value === 'string' && leaf.value.toUpperCase().includes(token);
  if (day !== undefined) return typeof leaf.value === 'string' && sameDay(leaf.value, day);
  if (exact) return typeof leaf.value === 'string' && leaf.value.includes(exact);
  if (typeof leaf.value === 'boolean' || leaf.value === '') return false;
  const value = Number(leaf.value);
  return Boolean(numbers?.some((number) => Math.abs(number - value) <= Math.abs(number) * 1e-6));
}

type Choice = Extract<PlannedField, { kind: 'choice' }>;

/**
 * Compares the documents of a plan with the FHIR resources they became.
 * `resources[i]` belongs to `plan.documents[i]`; `undefined` where none turned up.
 */
export function matchProbe(plan: ProbePlan, resources: unknown[]): ProbeMatch {
  const available = plan.documents.map((_, index) => index).filter((index) => resources[index] !== undefined && resources[index] !== null);
  const results: MappingFieldResult[] = [];
  if (!available.length) {
    for (const { flatPath } of plan.fields) results.push({ flatPath, outcome: 'untested', targets: [], reason: 'not-converted' });
    return { results: withIntervals(results, plan), unexplained: [] };
  }
  const leaves = available.map((index) => flattenResource(resources[index]).filter(({ path }) => !IGNORED.test(path)));
  const all = (1 << available.length) - 1;
  // With most documents missing, nearly any change looks like the rhythm of some selection.
  const enough = available.length === plan.documents.length || (available.length >= 4 && available.length * 4 >= plan.documents.length * 3);
  const normal = (mask: number): number => (mask & 1 ? all ^ mask : mask);

  const choices = plan.fields.filter((field): field is Choice => field.kind === 'choice');
  const owners = new Map<number, Array<{ field: Choice; options: number[] }>>();
  for (const field of choices) {
    for (const [mask, options] of splitsOf(field.choice, available)) owners.set(mask, [...(owners.get(mask) ?? []), { field, options }]);
  }
  const optionsFor = (field: Choice, mask: number): string[] =>
    [...new Set(available.flatMap((document, bit) => (mask & (1 << bit) ? [field.choice[document] ?? -1] : [])))]
      .flatMap((option) => field.options[option]?.code ?? []);

  // 1. Free values: found where they turn up. What they explain is not up for the selections.
  const explained = new Set<string>();
  for (const field of plan.fields) {
    if (field.kind !== 'value') continue;
    const found = new Map<string, number>();
    leaves.forEach((list, bit) => {
      const value = field.values[available[bit] ?? -1];
      if (!value) return;
      for (const leaf of list) {
        if (!carries(leaf, value)) continue;
        found.set(leaf.path, (found.get(leaf.path) ?? 0) | (1 << bit));
        explained.add(`${bit}\n${leaf.pointer}`);
      }
    });
    const unique = Boolean(field.values[0]?.token);
    const targets = [...found].flatMap(([path, mask]): MappingTarget[] => {
      const hits = available.filter((_, bit) => mask & (1 << bit)).length;
      // A made-up text proves itself. A number could stand there by chance, once.
      if (!unique && hits < 2 && available.length > 1) return [];
      if (mask === all) return [{ path }];
      const causes = owners.get(normal(mask)) ?? [];
      const cause = causes.length === 1 ? causes[0] : undefined;
      return [cause ? { path, when: { flatPath: cause.field.flatPath, options: optionsFor(cause.field, mask) } } : { path }];
    });
    results.push({ flatPath: field.flatPath, outcome: targets.length ? 'arrives' : 'lost', targets });
  }

  // 2. Selections: found where something changes in their rhythm.
  const byPath = new Map<string, Map<string, number>>();
  leaves.forEach((list, bit) => {
    for (const leaf of list) {
      if (explained.has(`${bit}\n${leaf.pointer}`)) continue;
      const values = byPath.get(leaf.path) ?? new Map<string, number>();
      values.set(String(leaf.value), (values.get(String(leaf.value)) ?? 0) | (1 << bit));
      byPath.set(leaf.path, values);
    }
  });
  const targets = new Map<Choice, MappingTarget[]>();
  const possible = new Map<Choice, MappingTarget[]>();
  const unexplained: string[] = [];
  for (const [path, values] of enough ? byPath : []) {
    const changing = [...values].filter(([, mask]) => mask !== all);
    if (!changing.length) continue;
    const present = changing.reduce((union, [, mask]) => union | mask, 0);
    const documents = available.filter((_, bit) => present & (1 << bit)).length;
    // New every time: an id, a time stamp, a running number.
    if (documents > 2 && changing.length >= documents && changing.every(([, mask]) => (mask & (mask - 1)) === 0)) continue;
    const listed = changing.some(([, mask], index) => changing.some(([, other], position) => position > index && mask & other));
    const causes = changing.map(([, mask]) => owners.get(normal(mask)) ?? []);
    const candidates = new Set(causes.flat().map(({ field }) => field));
    const complete = [...candidates].filter((field) => causes.every((list) => list.some((cause) => cause.field === field)));
    // A single value per document can only follow one field. A list may collect several.
    const accepted = complete.length ? complete : listed ? [...candidates] : [];
    if (!accepted.length) { unexplained.push(path); continue; }
    for (const field of accepted) {
      const own = changing.filter((_, index) => causes[index]?.some((cause) => cause.field === field));
      const shared = complete.length > 1 || own.some((entry) => (causes[changing.indexOf(entry)]?.length ?? 0) > 1);
      const used = [...new Set(available.map((document) => field.choice[document] ?? -1))].filter((option) => option >= 0).sort((a, b) => a - b);
      const target: MappingTarget = {
        path,
        translations: used.flatMap((option) => {
          const mask = available.reduce((bits, document, bit) => (field.choice[document] === option ? bits | (1 << bit) : bits), 0);
          const entry = field.options[option];
          return entry ? [{ ...entry, values: own.filter(([, other]) => (mask & other) === mask).map(([value]) => value) }] : [];
        }),
      };
      const list = shared ? possible : targets;
      list.set(field, [...(list.get(field) ?? []), target]);
    }
  }
  for (const field of choices) {
    const certain = targets.get(field);
    const maybe = possible.get(field);
    const varies = enough && new Set(available.map((document) => field.choice[document])).size > 1;
    if (certain) results.push({ flatPath: field.flatPath, outcome: 'arrives', targets: certain });
    else if (maybe) results.push({ flatPath: field.flatPath, outcome: 'unclear', targets: maybe, reason: 'shared' });
    else if (!varies) results.push({ flatPath: field.flatPath, outcome: 'untested', targets: [], reason: 'not-converted' });
    else results.push({ flatPath: field.flatPath, outcome: 'lost', targets: [] });
  }
  for (const field of plan.fields) {
    if (field.kind === 'none') results.push({ flatPath: field.flatPath, outcome: field.reason === 'one-value' ? 'unclear' : 'untested', targets: [], reason: field.reason });
  }
  return { results: withIntervals(results, plan), unexplained: unexplained.sort() };
}

function withIntervals(results: MappingFieldResult[], plan: ProbePlan): MappingFieldResult[] {
  const byPath = new Map(results.map((result) => [result.flatPath, result]));
  return [...results, ...plan.intervals.flatMap(({ flatPath, bounds }): MappingFieldResult[] => {
    const parts = bounds.flatMap((bound) => byPath.get(bound) ?? []);
    const first = parts.find(({ outcome }) => outcome === 'arrives') ?? parts[0];
    return first ? [{ ...first, flatPath, targets: parts.flatMap((part) => (part.outcome === first.outcome ? part.targets : [])) }] : [];
  })];
}
