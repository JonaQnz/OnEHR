/**
 * Finds what a form was answered with but its stored document does not say.
 *
 * Until December 2026 a document written as canonical JSON lost rows of
 * repeatable measurements and orders without a word. The answers are still in
 * the form session, and the FLAT writer never had this fault: what it writes
 * for them is what the document should say.
 */
import type { CanonicalForm, FormSessionValues } from 'core';
import { collectRuntimeFields } from 'core';
import { fieldBinding, indexFlatPaths } from '../webTemplate/binding';
import { buildOpenEhrPathMap } from '../webTemplate/pathIndex';
import { resolveFlatPath, toOpenEhrFlatComposition } from './flatCodec';
import { sameValue } from './preservation';

export interface MissingAnswer {
  /** The name of the field in the form. */
  field: string;
  /** How many answers the form has for it. */
  answers: number;
  /** How many of them the document does not have. */
  missing: number;
}

/** What onEHR fills in where nobody answered. That it is there proves nothing. */
const HAS_DEFAULT = /\/(time|timing|narrative|current_state|start_time|setting|category)$/;

/** The fields with missing answers, in the order of the form. */
export function findMissingAnswers(
  definition: CanonicalForm,
  values: FormSessionValues,
  document: Record<string, unknown>,
  webTemplateTree: unknown,
): MissingAnswer[] {
  const pathMap = buildOpenEhrPathMap(webTemplateTree);
  const aqlPaths = indexFlatPaths(pathMap);

  /** The element a FLAT path leads to: the same one for every row and for every
   * type its value can have. */
  const placeOf = (path: string): string => {
    const steps = path.replace(/:\d+/g, '').split('/');
    for (let length = steps.length; length > 0; length -= 1) {
      const known = aqlPaths.get(steps.slice(0, length).join('/'));
      if (known) return [known.replace(/\/value$/, ''), ...steps.slice(length)].join('/');
    }
    return steps.join('/');
  };

  /** Every place that says something, with each occurrence and its value. */
  const read = (flat: Record<string, unknown>) => {
    const places = new Map<string, Map<string, unknown>>();
    for (const [key, value] of Object.entries(flat)) {
      if (key.startsWith('ctx/') || value === undefined || value === null || value === '') continue;
      const [path = '', suffix] = key.split('|');
      const place = placeOf(path);
      const occurrence = path.replace(/:0(?=\/|$)/g, '');
      const occurrences = places.get(place) ?? new Map<string, unknown>();
      if (!occurrences.has(occurrence) || !suffix || suffix === 'code') occurrences.set(occurrence, value);
      places.set(place, occurrences);
    }
    return places;
  };

  // Older definitions bind an id without a field in the layout.
  const fields = [
    ...collectRuntimeFields(definition),
    ...Object.keys(definition.bindings).map((id) => ({ id, label: id, binding: undefined })),
  ].flatMap((field) => {
    const { binding } = fieldBinding(field, definition.bindings);
    const path = binding && resolveFlatPath(binding, pathMap);
    return path ? [{ label: field.label, place: placeOf(path) }] : [];
  });

  const stored = read(document);
  const missing = new Map<string, MissingAnswer>();
  for (const [place, answers] of read(toOpenEhrFlatComposition(definition, values, {}, webTemplateTree))) {
    // Every answer needs an occurrence of its own. Its number does not matter:
    // a blank row has no place in the document, the ones behind it move up.
    const left = [...(stored.get(place)?.values() ?? [])];
    let found = 0;
    for (const answer of answers.values()) {
      const index = left.findIndex((value) => !HAS_DEFAULT.test(place) || sameValue(answer, value));
      if (index < 0) continue;
      left.splice(index, 1);
      found += 1;
    }
    if (found === answers.size) continue;
    // A bound of an interval or an attached code belongs to the field above it.
    const field = fields.find((item) => place === item.place || place.startsWith(`${item.place}/`)) ?? { label: place, place };
    if (!missing.has(field.place)) missing.set(field.place, { field: field.label, answers: answers.size, missing: answers.size - found });
  }
  const inForm = (place: string) => fields.findIndex((field) => field.place === place);
  return [...missing].sort(([left], [right]) => inForm(left) - inForm(right)).map(([, answer]) => answer);
}
