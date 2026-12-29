/** Finds the content of an existing Composition a form cannot write back.
 *
 * An edit always sends a complete new version built from the form's fields.
 * Anything the form does not know (an unbound element, an ICD code behind a
 * plain-text field, a link, an extra repetition) would be missing from that
 * version. This compares the loaded FLAT Composition with what the form would
 * write if nobody changed anything; every difference is a loss. */

import type { CanonicalForm } from 'core';
import { fromOpenEhrFlatComposition, toOpenEhrFlatComposition } from './flatCodec';

export interface CompositionPreservation {
  /** FLAT paths (without `|suffix`) that would be lost or altered. */
  lostPaths: string[];
  /** The original event time. Pass it on as the encoder's `time`, otherwise
   * the new version claims the documented event happened "now". */
  startTime?: string;
}

/** `foo:0/bar` and `foo/bar` address the same node. */
function normalizeKey(key: string): string {
  return key.replace(/:0(?=[/|]|$)/g, '');
}

function basePath(key: string): string {
  return key.replace(/\|.*$/, '');
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right || String(left) === String(right)) return true;
  if (typeof left === 'number' || typeof right === 'number') return Number(left) === Number(right);
  const isDateTime = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value);
  return isDateTime(left) && isDateTime(right) && Date.parse(left) === Date.parse(right);
}

/** The same for two times of day: EHRbase 2.30.0 returns "10:15" as "10:15:00".
 * Only for values known to be one, because in a text the two differ. */
export function sameTime(left: unknown, right: unknown): boolean {
  const full = (value: unknown) => String(value).replace(/^(\d{2}:\d{2})(?=$|Z|[+-])/, '$1:00').replace(/^(\d{2}:\d{2}:\d{2})\.0+(?=$|Z|[+-])/, '$1');
  return full(left) === full(right);
}

/** Attributes every version gets anew (author, UID) or that the template and
 * the encoder define themselves. None of them is clinical content. */
function isGeneratedAttribute(path: string, original: Map<string, unknown>): boolean {
  if (/^[^/]+\/(category|language|territory|composer|_uid)$/.test(path)) return true;
  const last = path.slice(path.lastIndexOf('/') + 1);
  // ENTRY.language/encoding are bare CODE_PHRASEs. A clinical field with the
  // same id (a person's language) is a coded text and carries a |value.
  if (last === 'language' || last === 'encoding') return !original.has(`${path}|value`) && original.has(`${path}|code`);
  if (last === 'subject') return original.get(`${path}|_type`) === 'PARTY_SELF';
  if (path.endsWith('/context/setting')) return String(original.get(`${path}|code`)) === '238';
  return false;
}

export function checkCompositionPreservation(
  definition: CanonicalForm,
  composition: Record<string, unknown>,
  webTemplateTree?: unknown,
): CompositionPreservation {
  const index = (flat: Record<string, unknown>) => new Map(Object.entries(flat).map(([key, value]) => [normalizeKey(key), value]));
  const original = index(composition);
  const startKey = [...original.keys()].find((key) => /^[^/]+\/context\/start_time$/.test(key));
  const startTime = startKey ? original.get(startKey) : undefined;
  const values = fromOpenEhrFlatComposition(definition, composition, webTemplateTree);
  const written = index(toOpenEhrFlatComposition(
    definition, values, typeof startTime === 'string' ? { time: startTime } : {}, webTemplateTree,
  ));

  const lost = new Set<string>();
  for (const [key, value] of original) {
    if (value === undefined || value === null || value === '') continue;
    const path = basePath(key);
    if (key.startsWith('ctx/') || key === startKey || isGeneratedAttribute(path, original)) continue;
    if (written.has(key) && sameValue(value, written.get(key))) continue;
    const codeKept = written.has(`${path}|code`) && sameValue(original.get(`${path}|code`), written.get(`${path}|code`));
    // The archetype itself defines the label (and rank) of a local code.
    if (codeKept && /\|(value|ordinal)$/.test(key) && ['local', undefined].includes(original.get(`${path}|terminology`) as string | undefined)) continue;
    // EHRbase adds the calculated quotient next to a DV_PROPORTION's parts.
    if (key === path && written.has(`${path}|numerator`) && original.has(`${path}|denominator`)) continue;
    // An unmapped event time defaults to the Composition's start time, which
    // the edit keeps - only a time of its own would be overwritten.
    if (!written.has(key) && /\/(time|origin)$/.test(path) && startTime !== undefined && sameValue(value, startTime)) continue;
    lost.add(path);
  }
  return { lostPaths: [...lost].sort(), ...(typeof startTime === 'string' ? { startTime } : {}) };
}
