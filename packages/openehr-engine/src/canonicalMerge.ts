/**
 * Applies a form's changes to a complete, existing Composition.
 *
 * A form knows only part of a document. So an edit never rebuilds the document:
 * the form's view of it is built twice, with the stored values ("before") and
 * with the edited ones ("after"), and only what differs between the two is
 * carried over into the original. Everything else stays exactly as it is.
 *
 * Whenever the place of a change is not certain, or the change would silently
 * drop something the form does not show, this throws instead of guessing.
 */
import type { CanonicalForm, FormSessionValues, RuntimeValues } from 'core';
import { buildCanonicalComposition, builtFrom, type CanonicalCompositionContext, type WebTemplateTreeNode } from './canonicalComposition';
import { fromOpenEhrFlatComposition, toOpenEhrFlatComposition } from './flat/flatCodec';
import { sameValue } from './flat/preservation';

type Canonical = Record<string, unknown>;

/** `hidden`: the change touches content the form does not show.
 * `unmatched`: the place of the change could not be found in the original.
 * `unsupported`: the canonical format has no place for a field of the form. */
export type CompositionMergeProblem = 'hidden' | 'unmatched' | 'unsupported';

export class CompositionMergeError extends Error {
  constructor(public readonly problem: CompositionMergeProblem, message: string) {
    super(message);
    this.name = 'CompositionMergeError';
  }
}

const hidden = (label: string): never => {
  throw new CompositionMergeError('hidden', `„${label}“ enthält Angaben, die dieses Formular nicht zeigt, zum Beispiel einen Code oder eine Zuordnung. Sie gingen mit der Änderung verloren.`);
};
const unclearRows = (label: string): never => {
  throw new CompositionMergeError('hidden', `Die Einträge unter „${label}“ enthalten Angaben, die dieses Formular nicht zeigt. Gelöschte, ersetzte oder umsortierte Einträge lassen sich ihnen nicht eindeutig zuordnen.`);
};
const unmatched = (label: string): never => {
  throw new CompositionMergeError('unmatched', `Die Änderung an „${label}“ lässt sich im bestehenden Dokument nicht eindeutig zuordnen.`);
};

const isRecord = (value: unknown): value is Canonical => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
const isNode = (value: unknown): value is Canonical => isRecord(value) && (typeof value.archetype_node_id === 'string' || value._type === 'EVENT_CONTEXT');
const isNodeList = (value: unknown): value is Canonical[] => Array.isArray(value) && value.some(isNode);
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
const labelOf = (node: Canonical | undefined): string => String((node?.name as Canonical | undefined)?.value ?? node?.archetype_node_id ?? 'Dokument');

/** What identifies a node, as opposed to what it says. */
const IDENTITY = new Set(['_type', 'name', 'archetype_node_id', 'archetype_details', 'uid']);
/** Attributes of a data value that lose nothing clinical when the value itself is replaced. */
const INCIDENTAL = new Set(['_type', 'language', 'encoding', 'formatting', 'precision', 'preferred_term']);

function equal(left: unknown, right: unknown): boolean {
  if (isBlank(left) && isBlank(right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  if (isRecord(left) && isRecord(right)) return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => equal(left[key], right[key]));
  return !isRecord(left) && !isRecord(right) && !Array.isArray(left) && !Array.isArray(right) && !isBlank(left) && !isBlank(right) && sameValue(left, right);
}

/** Whether everything `part` states is found in `whole`. */
function includes(whole: unknown, part: unknown): boolean {
  if (isBlank(part)) return true;
  if (Array.isArray(part)) {
    if (!Array.isArray(whole)) return false;
    if (!isNodeList(part)) return whole.length === part.length && part.every((item, index) => includes(whole[index], item));
    const free = [...whole];
    return part.every((item) => {
      if (!hasElement(item)) return true;
      const index = free.findIndex((candidate) => isRecord(candidate) && candidate.archetype_node_id === (item as Canonical).archetype_node_id && includes(candidate, item));
      if (index >= 0) free.splice(index, 1);
      return index >= 0;
    });
  }
  if (!isRecord(part)) return !isBlank(whole) && sameValue(whole, part);
  if (!isRecord(whole)) return false;
  return Object.keys(part).every((key) => {
    if (key === '_type') return whole._type === undefined || whole._type === part._type;
    if (isNode(part) && IDENTITY.has(key)) return true;
    // Entry metadata and defaults of the builder, not something the form states.
    if (isNode(part) && !isNode(part[key]) && !isNodeList(part[key]) && part._type !== 'ELEMENT') return true;
    // The code decides, its label may be in another language.
    if (key === 'value' && part.defining_code) return true;
    return includes(whole[key], part[key]);
  });
}

/** Whether `whole` says something `part` does not. */
function exceeds(whole: unknown, part: unknown): boolean {
  if (isBlank(whole)) return false;
  if (Array.isArray(whole)) {
    const known = Array.isArray(part) ? [...part] : [];
    if (!isNodeList(whole)) return whole.length > known.length || whole.some((item, index) => exceeds(item, known[index]));
    return whole.some((item) => {
      const index = known.findIndex((candidate) => isRecord(candidate) && candidate.archetype_node_id === item.archetype_node_id && includes(item, candidate));
      if (index < 0) return true;
      return exceeds(item, known.splice(index, 1)[0]);
    });
  }
  if (!isRecord(whole)) return part === undefined;
  if (!isRecord(part)) return true;
  return Object.keys(whole).some((key) => {
    if (isNode(whole) ? IDENTITY.has(key) : INCIDENTAL.has(key)) return false;
    if (key === 'magnitude_status' && whole[key] === '=') return false;
    return exceeds(whole[key], part[key]);
  });
}

function hasElement(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasElement);
  if (!isRecord(value)) return false;
  if (value._type === 'ELEMENT') return !isBlank(value.value) || !isBlank(value.null_flavour);
  return Object.values(value).some((item) => typeof item === 'object' && hasElement(item));
}

/** Drops the empty optional structures the builder keeps for comparison. */
function pruned(node: Canonical): Canonical {
  return Object.fromEntries(Object.entries(node).flatMap(([key, value]): Array<[string, unknown]> => {
    if (isNodeList(value)) {
      return [[key, value.filter((item) => hasElement(item) || (builtFrom(item)?.node.min ?? 1) > 0).map(pruned)]];
    }
    if (isNode(value)) return (key === 'protocol' || key === 'other_context') && !hasElement(value) ? [] : [[key, pruned(value)]];
    return [[key, value]];
  }));
}

/** Replaces one data value, if the form shows all there is to it. */
function mergeValue(original: unknown, before: unknown, after: unknown, label: string): unknown {
  if (isBlank(before)) return isBlank(original) ? clone(after) : hidden(label);
  if (isBlank(original) || !includes(original, before)) {
    // A coded value behind a plain text field, for example.
    if (isRecord(original) && isRecord(before) && original._type !== before._type && sameValue(original.value, before.value)) return isBlank(after) ? undefined : hidden(label);
    return unmatched(label);
  }
  // Clearing a field removes what belongs to its value as well.
  if (isBlank(after)) return undefined;
  return exceeds(original, before) ? hidden(label) : clone(after);
}

function names(node: WebTemplateTreeNode): Set<string> {
  const localized = (node as unknown as { localizedNames?: Record<string, string> }).localizedNames || {};
  const predicate = node.aqlPath?.match(/(?:name\/value\s*=\s*|,\s*)'([^']+)'\]?(?:\/value)?$/)?.[1];
  return new Set([node.name, node.localizedName, predicate, ...Object.values(localized)].filter((name): name is string => Boolean(name)));
}

/** Coded elements come without a nodeId; their path still ends in it. */
const nodeIdOf = (node: WebTemplateTreeNode): string => node.nodeId || node.aqlPath?.match(/\[([^\],\s]+)[^\]]*\](?:\/value)?$/)?.[1] || node.id;

/** The entries of the original list a built node can stand for. */
function candidates(list: Canonical[], sample: Canonical): Canonical[] {
  const same = list.filter((item) => item.archetype_node_id === sample.archetype_node_id);
  const origin = builtFrom(sample);
  if (!origin) return same;
  const own = names(origin.node);
  // Templates may use one archetype several times and tell them apart by name.
  const others = origin.siblings.filter((node) => nodeIdOf(node) === nodeIdOf(origin.node) && ![...names(node)].some((name) => own.has(name)));
  if (!others.length) return same;
  return same.filter((item) => {
    const name = labelOf(item);
    if (own.has(name)) return true;
    return others.some((node) => names(node).has(name)) ? false : unmatched(labelOf(sample));
  });
}

function insert(list: Canonical[], item: Canonical): void {
  const siblings = builtFrom(item)?.siblings ?? [];
  const rank = (id: unknown) => siblings.findIndex((node) => nodeIdOf(node) === id);
  const own = rank(item.archetype_node_id);
  const next = list.findIndex((other) => rank(other.archetype_node_id) > own);
  list.splice(own < 0 || next < 0 ? list.length : next, 0, clone(pruned(item)));
}

function sharesContent(left: unknown, right: unknown): boolean {
  const elements = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(elements);
    if (!isRecord(value)) return [];
    if (value._type === 'ELEMENT') return isBlank(value.value) ? [] : [JSON.stringify([value.archetype_node_id, value.value])];
    return Object.values(value).flatMap(elements);
  };
  const known = new Set(elements(left));
  return elements(right).some((element) => known.has(element));
}

/** Pairs what the form read with the entries it was read from. */
function locate(before: Canonical[], found: Canonical[], label: string): Array<Canonical | undefined> {
  const single = before.length === 1 ? before[0] : undefined;
  if (single && !hasElement(single) && found.length <= 1) return [found[0]];
  if (found.length === before.length) return found;
  const free = [...found];
  return before.map((item) => {
    if (!hasElement(item)) return undefined;
    const matches = free.filter((candidate) => includes(candidate, item));
    if (matches.length !== 1) return unmatched(label);
    free.splice(free.indexOf(matches[0]!), 1);
    return matches[0];
  });
}

function mergeEntry(list: Canonical[], original: Canonical | undefined, before: Canonical, after: Canonical): void {
  if (equal(before, after)) return;
  const label = labelOf(after);
  if (!original) {
    if (hasElement(before)) unmatched(label);
    if (hasElement(after)) insert(list, after);
    return;
  }
  if (after._type === 'ELEMENT') {
    original.value = mergeValue(original.value, before.value, after.value, label);
    return;
  }
  mergeNode(original, before, after);
  if (hasElement(before) && !hasElement(original) && (builtFrom(after)?.node.min ?? 1) === 0) list.splice(list.indexOf(original), 1);
}

function mergeGroup(list: Canonical[], before: Canonical[], after: Canonical[]): void {
  const sample = (after[0] ?? before[0]) as Canonical;
  const label = labelOf(sample);
  const origin = builtFrom(sample);
  const found = candidates(list, sample);
  const repeating = origin !== undefined && origin.node.max !== undefined && origin.node.max !== 1;

  if (!before.length && !repeating && found.length) {
    const target = found[0]!;
    // Only an element recorded as "unknown" has room for a first value.
    if (found.length > 1 || target._type !== 'ELEMENT' || !isBlank(target.value)) hidden(label);
    target.value = clone(after[0]!.value);
    delete target.null_flavour;
    delete target.null_reason;
    return;
  }

  const pairs = locate(before, found, label);
  // Rows have no identity of their own. That matters only if one of them
  // holds content that must stay with the right row.
  const rows = origin?.row === true || (repeating && sample._type === 'ELEMENT');
  if (rows && pairs.some((original, index) => original && exceeds(original, before[index]))) {
    if (after.length < before.length) unclearRows(label);
    before.forEach((item, index) => {
      const next = after[index]!;
      if (equal(item, next)) return;
      const moved = before.some((other, position) => position !== index && equal(other, next));
      if (moved || (exceeds(pairs[index], item) && !sharesContent(item, next))) unclearRows(label);
    });
  }
  before.forEach((item, index) => {
    const next = after[index];
    if (next) return mergeEntry(list, pairs[index], item, next);
    const original = pairs[index];
    if (!original || !includes(original, item)) {
      if (!original || original._type !== 'ELEMENT' || !sameValue((original.value as Canonical | undefined)?.value, (item.value as Canonical | undefined)?.value)) return unmatched(label);
    }
    list.splice(list.indexOf(original), 1);
  });
  after.slice(before.length).forEach((item) => insert(list, item));
}

function mergeList(owner: Canonical, key: string, before: Canonical[], after: Canonical[]): void {
  if (owner[key] === undefined && ['ITEM_SINGLE', 'ITEM_TABLE'].includes(String(owner._type))) unmatched(labelOf(owner));
  const list = (Array.isArray(owner[key]) ? owner[key] : []) as Canonical[];
  owner[key] = list;
  if (key === 'events' || key === 'activities') {
    // The builder writes exactly one, whose id a template may leave out.
    const target = list.length === 1 ? list[0] : list.find((item) => item.archetype_node_id === before[0]?.archetype_node_id);
    if (before.length !== 1 || after.length !== 1 || !target) return unmatched(labelOf(owner));
    return mergeNode(target, before[0]!, after[0]!);
  }
  const groups = new Map<unknown, { before: Canonical[]; after: Canonical[] }>();
  const collect = (items: Canonical[], side: 'before' | 'after') => items.forEach((item) => {
    const place = builtFrom(item)?.node ?? item.archetype_node_id;
    const group = groups.get(place) ?? { before: [], after: [] };
    group[side].push(item);
    groups.set(place, group);
  });
  collect(before, 'before');
  collect(after, 'after');
  // Alternatives of one element (text or code) are separate template nodes.
  for (const [place, group] of groups) {
    const twin = [...groups].find(([other, candidate]) => other !== place && !group.after.length && !candidate.before.length
      && group.before[0]?._type === 'ELEMENT' && candidate.after[0]?.archetype_node_id === group.before[0].archetype_node_id
      && labelOf(candidate.after[0]) === labelOf(group.before[0]));
    if (!twin) continue;
    group.after = twin[1].after;
    groups.delete(twin[0]);
  }
  for (const group of groups.values()) {
    if (!equal(group.before, group.after)) mergeGroup(list, group.before, group.after);
  }
}

function mergeNode(original: Canonical, before: Canonical, after: Canonical): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (IDENTITY.has(key) || equal(before[key], after[key])) continue;
    const from = before[key];
    const to = after[key];
    if (Array.isArray(from) || Array.isArray(to)) {
      mergeList(original, key, (from ?? []) as Canonical[], (to ?? []) as Canonical[]);
    } else if (isNode(from) && isNode(to)) {
      if (isRecord(original[key])) mergeNode(original[key], from, to);
      else if (hasElement(from)) unmatched(labelOf(after));
      else original[key] = clone(pruned(to));
    } else {
      original[key] = mergeValue(original[key], from, to, labelOf(after));
    }
  }
}

/** Every changed field must reach the canonical form, otherwise the edit would be dropped without a word. */
function assertRepresented(definition: CanonicalForm, before: FormSessionValues, after: FormSessionValues, tree: unknown, context: CanonicalCompositionContext): void {
  const flat = (values: FormSessionValues) => toOpenEhrFlatComposition(definition, values, context, tree);
  const canonical = (values: FormSessionValues) => buildCanonicalComposition(definition, values as RuntimeValues, tree, context);
  const base = { flat: flat(before), canonical: canonical(before) };
  const check = (label: string, values: FormSessionValues) => {
    if (!equal(flat(values), base.flat) && equal(canonical(values), base.canonical)) {
      throw new CompositionMergeError('unsupported', `Das Feld „${label}“ lässt sich in einem bestehenden Dokument nicht ändern.`);
    }
  };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const from = before[key];
    const to = after[key];
    if (equal(from, to)) continue;
    check(key, { ...before, [key]: to } as FormSessionValues);
    if (!Array.isArray(from) || !Array.isArray(to) || from.length !== to.length || !to.every(isRecord)) continue;
    for (const member of new Set(to.flatMap((row) => Object.keys(row as Canonical)))) {
      const rows = from.map((row, index) => (isRecord(row) ? { ...row, [member]: (to[index] as Canonical)[member] } : row));
      if (!equal(rows, from)) check(member, { ...before, [key]: rows } as FormSessionValues);
    }
  }
}

/**
 * Returns the next version of `original` with the form's changes applied.
 * `flat` is the same version in FLAT format, which is what forms are filled
 * from. Neither input is modified.
 */
export function applyFormChanges(
  definition: CanonicalForm,
  original: Record<string, unknown>,
  flat: Record<string, unknown>,
  values: FormSessionValues,
  webTemplateTree: unknown,
  context: CanonicalCompositionContext = {},
): Record<string, unknown> {
  const start = ((original.context as Canonical | undefined)?.start_time as Canonical | undefined)?.value;
  const encoding = { ...context, ...(typeof start === 'string' ? { time: start } : { time: context.time || new Date().toISOString() }) };
  const stored = fromOpenEhrFlatComposition(definition, flat, webTemplateTree);
  assertRepresented(definition, stored, values, webTemplateTree, encoding);
  const build = (source: FormSessionValues) => buildCanonicalComposition(definition, source as RuntimeValues, webTemplateTree, encoding, { keepEmpty: true });
  const after = build(values);
  const next = clone(original);
  mergeNode(next, build(stored), after);
  // Who wrote this version is new with every version, and so is its UID.
  next.composer = after.composer;
  delete next.uid;
  return next;
}
