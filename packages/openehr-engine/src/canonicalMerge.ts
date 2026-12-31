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
import { t } from 'core';
import type { CanonicalForm, FormSessionValues, RuntimeValues } from 'core';
import type { Answer } from './answers';
import { answersIn, buildDocument, builtFrom, nodeIdOf, refusal, type CanonicalCompositionContext, type WebTemplateTreeNode } from './canonicalComposition';
import { fromOpenEhrFlatComposition } from './flat/flatCodec';
import { sameTime, sameValue } from './flat/preservation';

type Canonical = Record<string, unknown>;

/** `hidden`: the change touches content the form does not show.
 * `unmatched`: the place of the change could not be found in the original.
 * `unsupported`: the document has no place for what was entered. */
export type CompositionMergeProblem = 'hidden' | 'unmatched' | 'unsupported';

export class CompositionMergeError extends Error {
  constructor(public readonly problem: CompositionMergeProblem, message: string) {
    super(message);
    this.name = 'CompositionMergeError';
  }
}

const hidden = (label: string): never => {
  throw new CompositionMergeError('hidden', t('„{label}“ enthält Angaben, die dieses Formular nicht zeigt, zum Beispiel einen Code oder eine Zuordnung. Sie gingen mit der Änderung verloren.', { label }));
};
const unclearRows = (label: string): never => {
  throw new CompositionMergeError('hidden', t('Die Einträge unter „{label}“ enthalten Angaben, die dieses Formular nicht zeigt. Gelöschte, ersetzte oder umsortierte Einträge lassen sich ihnen nicht eindeutig zuordnen.', { label }));
};
const unmatched = (label: string): never => {
  throw new CompositionMergeError('unmatched', t('Die Änderung an „{label}“ lässt sich im bestehenden Dokument nicht eindeutig zuordnen.', { label }));
};

const isRecord = (value: unknown): value is Canonical => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
const isNode = (value: unknown): value is Canonical => isRecord(value) && (typeof value.archetype_node_id === 'string' || value._type === 'EVENT_CONTEXT');
const isNodeList = (value: unknown): value is Canonical[] => Array.isArray(value) && value.some(isNode);
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
/** Whether the form says anything with a part it built, or only keeps the place. */
const says = (built: unknown): boolean => answersIn(built).length > 0;
const labelOf = (node: Canonical | undefined): string => String((node?.name as Canonical | undefined)?.value ?? node?.archetype_node_id ?? t('Dokument'));

/** What identifies a node, as opposed to what it says. */
const IDENTITY = new Set(['_type', 'name', 'archetype_node_id', 'archetype_details', 'uid']);
/** Attributes of a data value that lose nothing clinical when the value itself is replaced. */
const INCIDENTAL = new Set(['_type', 'language', 'encoding', 'formatting', 'precision', 'preferred_term']);

function equal(left: unknown, right: unknown): boolean {
  if (isBlank(left) && isBlank(right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  if (isRecord(left) && isRecord(right) && left._type === 'DV_TIME' && right._type === 'DV_TIME') return sameTime(left.value, right.value);
  if (isRecord(left) && isRecord(right)) return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => equal(left[key], right[key]));
  return !isRecord(left) && !isRecord(right) && !Array.isArray(left) && !Array.isArray(right) && !isBlank(left) && !isBlank(right) && sameValue(left, right);
}

/** Whether everything the form states with `part` is found in `whole`. */
function includes(whole: unknown, part: unknown): boolean {
  if (isBlank(part) || (isNode(part) && !says(part))) return true;
  if (Array.isArray(part)) {
    if (!Array.isArray(whole)) return false;
    if (!isNodeList(part)) return whole.length === part.length && part.every((item, index) => includes(whole[index], item));
    const free = [...whole];
    return part.every((item) => {
      if (!says(item)) return true;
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
    if (isNode(part) && !says(part[key])) return true;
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
  const { siblings, compact } = builtFrom(item)!;
  const rank = (id: unknown) => siblings.findIndex((node) => nodeIdOf(node) === id);
  const own = rank(item.archetype_node_id);
  const next = list.findIndex((other) => rank(other.archetype_node_id) > own);
  list.splice(own < 0 || next < 0 ? list.length : next, 0, clone(compact()!));
}

/** A HISTORY needs an event, so its last one is emptied instead. */
function remove(list: Canonical[], item: Canonical): void {
  if (!String(item._type).endsWith('EVENT') || list.length > 1) return void list.splice(list.indexOf(item), 1);
  (item.data as Canonical).items = [];
  delete item.state;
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

/** Pairs what the form read with the entries it was read from. It reads them in
 * their order, so each is looked for at its own place first. */
function locate(before: Canonical[], found: Canonical[], label: string): Array<Canonical | undefined> {
  if (found.length === before.length) return found;
  if (before.every((item, index) => !says(item) || includes(found[index], item))) return before.map((_, index) => found[index]);
  const free = [...found];
  return before.map((item) => {
    if (!says(item)) return undefined;
    const matches = free.filter((candidate) => includes(candidate, item));
    if (matches.length !== 1) return unmatched(label);
    free.splice(free.indexOf(matches[0]!), 1);
    return matches[0];
  });
}

/** What an entry has of its own that the form neither shows nor misses, like the time of a measurement. */
function aside(original: Canonical, built: Canonical): Canonical {
  return Object.fromEntries(Object.entries(original).filter(([key, value]) => !IDENTITY.has(key) && !isNode(value) && !isNodeList(value) && !says(built[key])));
}

/** The rows that are left if some were removed and nothing else happened. */
function keptRows(before: Canonical[], after: Canonical[]): number[] | undefined {
  const search = (rows: Canonical[], wanted: Canonical[]): number[] => {
    const places: number[] = [];
    rows.forEach((row, index) => { if (places.length < wanted.length && equal(row, wanted[places.length])) places.push(index); });
    return places;
  };
  const first = search(before, after);
  const last = search([...before].reverse(), [...after].reverse()).map((index) => before.length - 1 - index).reverse();
  // Of two equal rows nobody can tell which one was removed.
  return first.length === after.length && equal(first, last) ? first : undefined;
}

/**
 * What became of every row, undefined for a removed one. Rows have no identity
 * of their own. That matters as soon as one of them holds something the form
 * does not show: it must stay with the right row.
 */
function followRows(before: Canonical[], after: Canonical[], pairs: Array<Canonical | undefined>, label: string): Array<Canonical | undefined> {
  const hides = (index: number): boolean => pairs[index] !== undefined && exceeds(pairs[index], before[index]);
  const own = pairs.flatMap((original, index) => (original ? [aside(original, before[index]!)] : []));
  const delicate = before.some((_, index) => hides(index)) || own.some((part) => !equal(part, own[0]));
  const kept = after.length < before.length ? keptRows(before, after) : undefined;
  if (kept) return before.map((_, index) => (kept.includes(index) ? after[kept.indexOf(index)] : hides(index) ? hidden(label) : undefined));
  if (delicate) {
    if (after.length < before.length) unclearRows(label);
    before.forEach((item, index) => {
      const next = after[index]!;
      if (equal(item, next)) return;
      const moved = before.some((other, position) => position !== index && equal(other, next));
      if (moved || (hides(index) && !sharesContent(item, next))) unclearRows(label);
    });
  }
  return before.map((_, index) => after[index]);
}

function mergeEntry(list: Canonical[], original: Canonical | undefined, before: Canonical, after: Canonical): void {
  if (equal(before, after)) return;
  const label = labelOf(after);
  if (!original) {
    if (says(before)) unmatched(label);
    if (says(after)) insert(list, after);
    return;
  }
  if (after._type === 'ELEMENT') {
    original.value = mergeValue(original.value, before.value, after.value, label);
    return;
  }
  mergeNode(original, before, after);
  // An emptied entry goes, as far as the template can do without it.
  if (!says(before) || says(after) || hasElement(original)) return;
  if (after._type === 'ACTIVITY' || candidates(list, after).length > (builtFrom(after)?.node.min ?? 1)) remove(list, original);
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
  const rows = origin?.row === true || (repeating && sample._type === 'ELEMENT');
  const following = rows ? followRows(before, after, pairs, label) : after;
  before.forEach((item, index) => {
    const next = following[index];
    if (next) return mergeEntry(list, pairs[index], item, next);
    const original = pairs[index];
    if (!original || !includes(original, item)) {
      if (!original || original._type !== 'ELEMENT' || !sameValue((original.value as Canonical | undefined)?.value, (item.value as Canonical | undefined)?.value)) return unmatched(label);
    }
    remove(list, original);
  });
  after.slice(before.length).filter(says).forEach((item) => {
    // An entry without any content was only there because one is needed.
    const placeholder = found.find((candidate) => list.includes(candidate) && !pairs.includes(candidate) && !hasElement(candidate));
    insert(list, item);
    if (placeholder) list.splice(list.indexOf(placeholder), 1);
  });
}

function mergeList(owner: Canonical, key: string, before: Canonical[], after: Canonical[]): void {
  if (owner[key] === undefined && ['ITEM_SINGLE', 'ITEM_TABLE'].includes(String(owner._type))) unmatched(labelOf(owner));
  const list = (Array.isArray(owner[key]) ? owner[key] : []) as Canonical[];
  owner[key] = list;
  if ((key === 'events' || key === 'activities') && ![...before, ...after].some(builtFrom)) {
    // The template allows only one and leaves it out, so its id is a guess.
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
  if (key === 'activities' && !list.length) delete owner[key];
}

function mergeNode(original: Canonical, before: Canonical, after: Canonical): void {
  // A measurement gets another type with its first, and its last, width.
  if (original._type === before._type) original._type = after._type;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (IDENTITY.has(key) || key === 'origin' || equal(before[key], after[key])) continue;
    const from = before[key];
    const to = after[key];
    if (Array.isArray(from) || Array.isArray(to)) {
      mergeList(original, key, (from ?? []) as Canonical[], (to ?? []) as Canonical[]);
    } else if (isNode(from) && isNode(to)) {
      if (!isRecord(original[key])) {
        if (says(from)) unmatched(labelOf(after));
        // Its content follows, only the shell is new.
        original[key] = Object.fromEntries(Object.entries(clone(to)).filter(([, part]) => !isNode(part)).map(([name, part]) => [name, Array.isArray(part) ? [] : part]));
      }
      mergeNode(original[key] as Canonical, from, to);
    } else {
      original[key] = mergeValue(original[key], from, to, labelOf(after));
    }
  }
  if (after._type === 'HISTORY') mergeOrigin(original, before, after);
}

/** A history starts with its earliest measurement, or before it. */
function mergeOrigin(original: Canonical, before: Canonical, after: Canonical): void {
  if (equal(original.origin, before.origin)) {
    original.origin = clone(after.origin);
    return;
  }
  const time = (value: unknown): number => Date.parse(String((value as Canonical | undefined)?.value));
  for (const event of original.events as Canonical[]) if (time(event.time) < time(original.origin)) original.origin = clone(event.time);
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
  const build = (source: FormSessionValues) => buildDocument(definition, source as RuntimeValues, webTemplateTree, encoding, { keepEmpty: true });
  const before = build(stored);
  const after = build(values);
  // A change that does not reach the document would be dropped without a word.
  const named = ({ field, position, value }: Answer) => JSON.stringify([field.id, position, value]);
  const only = (some: Answer[], others: Answer[]) => some.filter((answer) => !others.some((other) => named(other) === named(answer)));
  const dropped = [...only(after.missing, before.missing), ...only(before.missing, after.missing)];
  if (dropped.length) throw new CompositionMergeError('unsupported', refusal(dropped, after.composition));
  // Every other attribute has a default, the start of a document only itself.
  const startOf = ({ composition }: { composition: Canonical }): Answer | undefined => answersIn((composition.context as Canonical).start_time)[0];
  const cleared = !startOf(after) && startOf(before);
  if (cleared) throw new CompositionMergeError('unsupported', t('„{label}“ lässt sich in einem bestehenden Dokument nicht leeren.', { label: cleared.field.label }));
  const next = clone(original);
  mergeNode(next, before.composition, after.composition);
  // Who wrote this version is new with every version, and so is its UID.
  next.composer = after.composition.composer;
  delete next.uid;
  return next;
}
