import { PROBE_CODE_SYSTEM, type ProportionKind, t as translate } from 'core';
import { proportionParts } from '../rmNumeric';
import { wtCodeListInput, wtInputs, wtNumericConstraint, wtProportionKinds, wtRmType, wtUnitInput, wtUnitOptions, type WtNumericConstraint } from '../webTemplate/normalize';

/**
 * Test documents for finding out where a template's fields end up after some
 * other system converted them (a platform that turns openEHR documents into FHIR).
 *
 * Two kinds of fields need two kinds of evidence:
 * - Free values (text, numbers, dates) get a value of their own in every
 *   document. Where that value turns up, the field has arrived.
 * - Selections have a handful of codes, and the other system translates them.
 *   They are recognised by rhythm instead: across the documents every
 *   selection changes in a pattern that belongs to it alone, whatever the
 *   codes are translated to and even if several of them become the same.
 */

/** A free value and all the shapes in which it may be recognised. */
export interface ProbeValue {
  /** Part of every text and code of this field and document, and of nothing else. */
  token?: string;
  /** Alternatives, e.g. 97.2 percent or 0.972. */
  numbers?: number[];
  /** Milliseconds since 1970 of that day's noon (UTC). */
  day?: number;
  exact?: string;
}

export interface ProbeOption {
  code: string;
  text: string;
}

export type PlannedField =
  | { flatPath: string; kind: 'value'; values: ProbeValue[] }
  /** `choice[document]` is the index of the option written there, -1 where the field was left out. */
  | { flatPath: string; kind: 'choice'; options: ProbeOption[]; choice: number[] }
  | { flatPath: string; kind: 'none'; reason: 'one-value' | 'unsupported' | 'no-room' };

export interface ProbePlan {
  /** EHRbase FLAT documents, ready to be saved. */
  documents: Array<Record<string, unknown>>;
  fields: PlannedField[];
  /** An interval has no value of its own: it arrives with its lower or upper bound. */
  intervals: Array<{ flatPath: string; bounds: string[] }>;
}

export interface ProbeRequest {
  /** `tree` of the WebTemplate. */
  tree: unknown;
  /** The flat paths that are fields for onEHR. Everything else is technical and left to EHRbase. */
  fields: Iterable<string>;
  /** Fill only these. Without it, every field is filled. What the template demands is always filled. */
  only?: ReadonlySet<string>;
  /** Where a template offers several data types for one entry, a document can hold only one: these win. */
  prefer?: ReadonlySet<string>;
  /** Text fields that forms save together with a code (codeMappings). */
  coded?: ReadonlySet<string>;
  maxDocuments: number;
  /** 1 to 9. Keeps the values of several parts of one run apart. */
  round: number;
  language?: string;
  /** Stands in front of the author's test value, so that the documents of a run can be found again. */
  author?: string;
}

/** The moment and author of a document. No form shows them, but FHIR usually does. */
export const DOCUMENT_TIME = 'ctx/time';
export const DOCUMENT_AUTHOR = 'ctx/composer_name';

type Node = Record<string, unknown>;

export interface Leaf {
  flatPath: string;
  rmType: string;
  node: Node;
  /** The document stays valid without it. */
  optional: boolean;
}

const MAX_OPTIONS = 8;
/** Fewer possible values than this, and a number is treated as a selection of a few values. */
const FEW_VALUES = 40;
const DAY = 86_400_000;
const FIRST_DAY = Date.UTC(2005, 0, 1, 12);
const DAYS_PER_ROUND = 700;
/** Names of moments that must not lie before their counterpart. */
const LATE = /(?:^|[/_])(?:end|upper|until|expiry|expiration|resolution|discontinued|stop|completed|final|last|ende|bis)(?:[/_]|$)/;

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);
const children = (node: Node): Node[] => (Array.isArray(node.children) ? node.children.filter(isNode) : []);
const pathOf = (node: Node, parent: string): string => (parent ? `${parent}/${String(node.id)}` : String(node.id));
const isRequired = (node: Node): boolean => typeof node.min === 'number' && node.min >= 1;
const isLeafType = (rmType: string): boolean => (rmType.startsWith('DV_') && !rmType.startsWith('DV_INTERVAL')) || rmType === 'CODE_PHRASE';
const WRITABLE = new Set(['DV_TEXT', 'DV_PARSABLE', 'DV_CODED_TEXT', 'CODE_PHRASE', 'DV_IDENTIFIER', 'DV_URI', 'DV_EHR_URI', 'DV_DATE_TIME', 'DV_DATE', 'DV_TIME',
  'DV_BOOLEAN', 'DV_COUNT', 'DV_QUANTITY', 'DV_PROPORTION', 'DV_DURATION']);
/** Whether test values can be made up for it. An ordinal needs the template's own list. */
function canWrite(node: Node): boolean {
  const rmType = wtRmType(node) ?? '';
  if (rmType.startsWith('DV_INTERVAL')) return children(node).length > 0 && children(node).every(canWrite);
  if (rmType === 'DV_ORDINAL') return Boolean(wtCodeListInput(node)?.list?.length);
  return !isLeafType(rmType) || WRITABLE.has(rmType);
}

/**
 * Adds what single fields cannot do without: an interval needs both bounds, and
 * EHRbase refuses an observation that has circumstances but no result.
 */
function complete(only: ReadonlySet<string>, fields: ReadonlySet<string>, tree: unknown): ReadonlySet<string> {
  const result = new Set(only);
  const visit = (node: Node, parent: string): Array<{ path: string; isResult: boolean }> => {
    const path = pathOf(node, parent);
    const rmType = wtRmType(node) ?? '';
    if (isLeafType(rmType)) return fields.has(path) ? [{ path, isResult: /\/events\[[^\]]*\]\/data\[/.test(String(node.aqlPath)) }] : [];
    const below = children(node).filter((child) => child.inContext !== true).flatMap((child) => visit(child, path));
    if (rmType.startsWith('DV_INTERVAL') && (result.has(path) || below.some((leaf) => result.has(leaf.path)))) below.forEach((leaf) => result.add(leaf.path));
    if (rmType === 'OBSERVATION' && below.some((leaf) => result.has(leaf.path)) && !below.some((leaf) => leaf.isResult && result.has(leaf.path))) {
      const first = below.find((leaf) => leaf.isResult);
      if (first) result.add(first.path);
    }
    return below;
  };
  if (isNode(tree)) visit(tree, '');
  return result;
}

/** The leaves one document contains: everything wanted, plus what the template demands around it. */
function selectLeaves(request: ProbeRequest, intervals: ProbePlan['intervals'], impossible: string[]): Leaf[] {
  const fields = new Set(request.fields);
  const only = request.only && complete(request.only, fields, request.tree);
  const wanted = (path: string): boolean => fields.has(path) && (!only || only.has(path));
  const holds = new Map<Node, boolean>();
  const mark = (node: Node, parent: string): boolean => {
    const path = pathOf(node, parent);
    const own = isLeafType(wtRmType(node) ?? '') && wanted(path);
    const below = children(node).map((child) => (child.inContext === true ? false : mark(child, path)));
    const result = own || below.some(Boolean);
    holds.set(node, result);
    return result;
  };

  const leaves: Leaf[] = [];
  const add = (node: Node, parent: string, optional: boolean): void => {
    const path = pathOf(node, parent);
    const rmType = wtRmType(node) ?? '';
    if (isLeafType(rmType)) {
      if (fields.has(path)) leaves.push({ flatPath: path, rmType, node, optional });
      return;
    }
    const inside = children(node).filter((child) => child.inContext !== true);
    if (rmType.startsWith('DV_INTERVAL')) {
      if (inside.length) intervals.push({ flatPath: path, bounds: inside.map((child) => pathOf(child, path)) });
      inside.forEach((child) => add(child, path, false));
      return;
    }
    for (const alternatives of byPlace(inside)) {
      const writable = alternatives.filter(canWrite);
      const usable = (writable.length ? writable : alternatives).filter((child) => holds.get(child));
      const candidates = usable.length ? usable : (writable.length ? writable : alternatives).filter(isRequired);
      if (writable.length) alternatives.filter((child) => !canWrite(child) && holds.get(child)).forEach((child) => impossible.push(pathOf(child, path)));
      const chosen = candidates.find((child) => prefers(request.prefer, pathOf(child, path)))
        // Two nodes for one place outside an ELEMENT are a quirk of the WebTemplate: EHRbase only takes the coded one.
        ?? (rmType === 'ELEMENT' ? undefined : candidates.find((child) => wtRmType(child) === 'DV_CODED_TEXT'))
        ?? candidates.find((child) => fields.has(pathOf(child, path))) ?? candidates[0];
      // Every alternative counts as required, but only as long as the entry itself is there.
      if (chosen) add(chosen, path, rmType === 'ELEMENT' ? !isRequired(node) : !isRequired(chosen));
    }
  };
  if (isNode(request.tree)) { mark(request.tree, ''); add(request.tree, '', false); }
  return leaves;
}

/** Every field of the template with its node, whatever a document may hold at the same time. */
export function leavesByPath(tree: unknown, fields: ReadonlySet<string>): Map<string, Leaf> {
  const leaves = new Map<string, Leaf>();
  const visit = (node: Node, parent: string): void => {
    const flatPath = pathOf(node, parent);
    const rmType = wtRmType(node) ?? '';
    if (!isLeafType(rmType)) children(node).filter((child) => child.inContext !== true).forEach((child) => visit(child, flatPath));
    else if (fields.has(flatPath)) leaves.set(flatPath, { flatPath, rmType, node, optional: !isRequired(node) });
  };
  if (isNode(tree)) visit(tree, '');
  return leaves;
}

/** Alternatives share one place in the document: "a quantity or a text". Only one of them can be there. */
function byPlace(nodes: Node[]): Node[][] {
  const places = new Map<unknown, Node[]>();
  for (const node of nodes) {
    const place = (wtRmType(node) ?? '').startsWith('DV_') && typeof node.aqlPath === 'string' ? node.aqlPath : node;
    places.set(place, [...(places.get(place) ?? []), node]);
  }
  return [...places.values()];
}

/** An interval is preferred by its own path or by one of its bounds. */
function prefers(prefer: ReadonlySet<string> | undefined, path: string): boolean {
  return Boolean(prefer && (prefer.has(path) || prefer.has(`${path}/lower`) || prefer.has(`${path}/upper`)));
}

/** Always the same sequence, so a run can be repeated and tested. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * All two-way splits of the documents that a selection can cause, whichever of
 * its options are translated to the same value. A split and its opposite are
 * the same thing, so the side with the first document is never the one stored.
 */
export function splitsOf(choice: number[], documents: number[] = choice.map((_, index) => index)): Map<number, number[]> {
  const classes = new Map<number, number>();
  documents.forEach((document, bit) => {
    const option = choice[document] ?? -1;
    classes.set(option, (classes.get(option) ?? 0) | (1 << bit));
  });
  const others = [...classes].filter(([, mask]) => (mask & 1) === 0);
  const splits = new Map<number, number[]>();
  for (let pick = 1; pick < 1 << others.length; pick += 1) {
    let mask = 0; const options: number[] = [];
    others.forEach(([option, part], index) => { if (pick & (1 << index)) { mask |= part; options.push(option); } });
    splits.set(mask, options);
  }
  return splits;
}

/** Gives every selection a rhythm no other one shares, or says that this many documents do not suffice. */
function assignRhythms(sizes: number[], documents: number, seed: number): number[][] | undefined {
  const next = random(seed);
  const used = new Set<number>();
  const result: number[][] = [];
  const order = sizes.map((_, index) => index).sort((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0));
  for (const field of order) {
    const size = sizes[field] ?? 0;
    // One option has to repeat, or the value could be anything that is new every time, like an id.
    if (documents <= size) return undefined;
    let found = false;
    for (let attempt = 0; attempt < 400 && !found; attempt += 1) {
      const choice = Array.from({ length: documents }, (_, index) => index % size);
      for (let index = documents - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [choice[index], choice[other]] = [choice[other] ?? 0, choice[index] ?? 0];
      }
      const splits = [...splitsOf(choice).keys()];
      if (splits.some((split) => used.has(split))) continue;
      splits.forEach((split) => used.add(split));
      result[field] = choice;
      found = true;
    }
    if (!found) return undefined;
  }
  return result;
}

/**
 * Needs as few documents as possible, and rather tests fewer options per field
 * than write more than allowed. Where even that does not suffice, the last
 * fields go without a rhythm and are left for another part of the run.
 */
function planRhythms(sizes: number[], maxDocuments: number, seed: number): { documents: number; rhythms: number[][] } {
  for (let limit = MAX_OPTIONS; sizes.length && limit >= 2; limit -= 1) {
    const capped = sizes.map((size) => Math.min(size, limit));
    // Three quarters of all possible splits stay free, so what two fields cause together is not mistaken for a third.
    const needed = capped.reduce((sum, size) => sum + 2 ** (size - 1) - 1, 0) * 4;
    const least = Math.max(3, Math.max(...capped) + 1, Math.ceil(Math.log2(needed + 1)) + 1);
    for (let documents = Math.min(least, maxDocuments); documents <= maxDocuments; documents += 1) {
      const rhythms = assignRhythms(capped, documents, seed);
      if (rhythms) return { documents, rhythms };
    }
  }
  if (sizes.length && maxDocuments >= 3) return planRhythms(sizes.slice(0, Math.floor(sizes.length * 0.8)), maxDocuments, seed);
  return { documents: Math.min(2, maxDocuments), rhythms: [] };
}

export interface Selection { leaf: Leaf; options: ProbeOption[]; write: (out: Record<string, unknown>, option: number) => void }

export function codedOptions(leaf: Leaf): Selection | undefined {
  const input = wtCodeListInput(leaf.node);
  const list = (input?.list ?? []).filter(isNode).filter((entry) => typeof entry.value === 'string' && entry.value);
  if (!list.length) return undefined;
  const german = (entry: Node): unknown => (isNode(entry.localizedLabels) ? entry.localizedLabels.de : undefined);
  return {
    leaf,
    options: list.map((entry) => ({ code: String(entry.value), text: String(german(entry) || entry.label || entry.value) })),
    write: (out, option) => {
      const entry = list[option];
      if (!entry) return;
      out[`${leaf.flatPath}|code`] = entry.value;
      // EHRbase looks up number and text of an ordinal itself, and rejects them when they are sent along.
      if (leaf.rmType === 'DV_ORDINAL') return;
      // Compared with the template's original language, whatever the form shows.
      out[`${leaf.flatPath}|value`] = entry.label || entry.value;
      out[`${leaf.flatPath}|terminology`] = input?.terminology || 'local';
    },
  };
}

interface NumberRange { low: number; steps: number; step: number }

function rangeOf(constraint: WtNumericConstraint, wholeOnly: boolean, fallback = 1): NumberRange {
  const step = wholeOnly ? 1 : 10 ** -(constraint.precision ?? fallback);
  const low = constraint.min === undefined ? 100 : constraint.min + (constraint.minexclusive ? step : 0);
  const high = constraint.max === undefined ? low + 5000 * step : constraint.max - (constraint.maxexclusive ? step : 0);
  return { low, step, steps: Math.max(1, Math.floor((high - low) / step + 1e-9) + 1) };
}

const round = (value: number): number => Number(value.toFixed(6));

/** Numbers no other field or document uses, spread over the permitted range. */
function numberSource(seed: number) {
  const used = new Set<number>();
  let turn = seed;
  return ({ low, step, steps }: NumberRange): number => {
    for (let attempt = 0; attempt < steps; attempt += 1) {
      turn += 1;
      const value = round(low + ((turn * 7919 + attempt) % steps) * step);
      // 0 and 1 stand in every other resource for reasons of their own.
      if (value > 1 && !used.has(value)) { used.add(value); return value; }
      if (value > 0 && value < 1 && !used.has(value)) { used.add(value); return value; }
    }
    return round(low + (turn % steps) * step);
  };
}

/** What stands before and after the number of a duration, by its unit. */
export const DURATION_PARTS: Record<string, [string, string]> = { minute: ['PT', 'M'], second: ['PT', 'S'], hour: ['PT', 'H'], day: ['P', 'D'], week: ['P', 'W'], month: ['P', 'M'], year: ['P', 'Y'] };

interface NumberLeaf { range: NumberRange; write: (out: Record<string, unknown>, value: number) => number[] }

/** The lower bound of an interval stays in the lower half of what is permitted, so it never exceeds the upper one. */
function numeric(leaf: Leaf): NumberLeaf | undefined {
  const number = numberLeaf(leaf);
  const bound = /interval<[^>]+>[^/]*\/(lower|upper)$/.exec(leaf.flatPath)?.[1];
  if (!number || !bound || number.range.steps < 2) return number;
  const { low, step, steps } = number.range;
  const half = Math.floor(steps / 2);
  return { ...number, range: bound === 'lower' ? { low, step, steps: half } : { low: round(low + half * step), step, steps: steps - half } };
}

/** How a number-like leaf is written, and which values it allows. */
export function numberLeaf(leaf: Leaf): NumberLeaf | undefined {
  const { node, rmType, flatPath } = leaf;
  const inputs = wtInputs(node);
  if (rmType === 'DV_COUNT') {
    return { range: rangeOf(wtNumericConstraint(inputs[0]?.validation), true), write: (out, value) => { out[flatPath] = value; return [value]; } };
  }
  if (rmType === 'DV_QUANTITY') {
    const unit = wtUnitOptions(wtUnitInput(node)?.list)[0];
    const magnitude = inputs.find((input) => input.suffix === 'magnitude');
    const constraint = { ...wtNumericConstraint(magnitude?.validation), ...unit };
    return {
      range: rangeOf(constraint, constraint.precision === 0),
      write: (out, value) => { out[`${flatPath}|magnitude`] = value; out[`${flatPath}|unit`] = unit?.unit ?? 'mm'; return [value]; },
    };
  }
  if (rmType === 'DV_PROPORTION') {
    const kinds = wtProportionKinds(node);
    const kind: ProportionKind = kinds.includes('percent') ? 'percent' : kinds.includes('unitary') ? 'unitary' : kinds[0] ?? 'ratio';
    const whole = kind === 'fraction' || kind === 'integer_fraction';
    const constraint = wtNumericConstraint(inputs.find((input) => input.suffix === 'numerator')?.validation);
    const denominator = kind === 'unitary' ? 1 : kind === 'percent' ? 100 : wtNumericConstraint(inputs.find((input) => input.suffix === 'denominator')?.validation).max ?? 100;
    return {
      range: rangeOf({ ...(kind === 'unitary' ? { min: 0, max: 1 } : kind === 'percent' ? { min: 0, max: 100 } : {}), ...constraint }, whole, kind === 'unitary' ? 3 : 1),
      write: (out, value) => {
        const parts = proportionParts({ numerator: value, denominator }, flatPath, kind, kinds);
        out[`${flatPath}|numerator`] = parts.numerator;
        out[`${flatPath}|denominator`] = parts.denominator;
        out[`${flatPath}|type`] = parts.type;
        return [value, round(value / parts.denominator)];
      },
    };
  }
  if (rmType === 'DV_DURATION') {
    const units = inputs.map((input) => ({ unit: String(input.suffix ?? ''), ...wtNumericConstraint(input.validation) })).filter(({ unit }) => DURATION_PARTS[unit]);
    // A limit on one unit limits the whole duration: 24 hours at most rules out 1500 minutes, too.
    const chosen = units.find(({ max }) => max !== undefined) ?? units.find(({ unit }) => unit === 'minute' || unit === 'second') ?? units[0];
    const [prefix, suffix] = DURATION_PARTS[chosen?.unit ?? 'minute'] ?? ['PT', 'M'];
    return {
      range: rangeOf(chosen ?? {}, true),
      write: (out, value) => { out[flatPath] = `${prefix}${value}${suffix}`; return [value]; },
    };
  }
  return undefined;
}

function selection(leaf: Leaf): Selection | undefined {
  if (['DV_CODED_TEXT', 'CODE_PHRASE', 'DV_ORDINAL'].includes(leaf.rmType)) return codedOptions(leaf);
  if (leaf.rmType === 'DV_BOOLEAN') {
    const list = (wtInputs(leaf.node)[0]?.list ?? []).filter(isNode).map((entry) => String(entry.value));
    const values = list.length ? list : ['true', 'false'];
    return {
      leaf,
      options: values.map((code) => ({ code, text: code === 'true' ? translate('Ja') : translate('Nein') })),
      write: (out, option) => { out[leaf.flatPath] = values[option] === 'true'; },
    };
  }
  const number = numeric(leaf);
  if (number && number.range.steps < FEW_VALUES) {
    const { low, step, steps } = number.range;
    const count = Math.min(4, steps);
    const values = Array.from({ length: count }, (_, index) => round(low + Math.round((index * (steps - 1)) / Math.max(1, count - 1)) * step));
    return {
      leaf,
      options: values.map((value) => ({ code: String(value), text: String(value) })),
      write: (out, option) => { const value = values[option]; if (value !== undefined) number.write(out, value); },
    };
  }
  return undefined;
}

export function buildProbe(request: ProbeRequest): ProbePlan {
  const intervals: ProbePlan['intervals'] = [];
  const impossible: string[] = [];
  const leaves = selectLeaves(request, intervals, impossible);
  const selections = leaves.map(selection).filter((entry): entry is Selection => entry !== undefined);
  const selected = new Set(selections.map(({ leaf }) => leaf));

  // A single permitted value still shows whether it matters: once written, once left out.
  const varying = selections.filter(({ options, leaf }) => options.length > 1 || leaf.optional);
  const states = varying.map(({ options }) => (options.length > 1 ? options.length : 2));
  const rhythms = planRhythms(states, request.maxDocuments, 4711 + request.round);
  const documents: Array<Record<string, unknown>> = Array.from({ length: rhythms.documents }, () => ({
    'ctx/language': request.language ?? 'de',
    'ctx/territory': 'DE',
  }));
  const fields: PlannedField[] = impossible.map((flatPath) => ({ flatPath, kind: 'none', reason: 'unsupported' }));

  selections.forEach((entry) => {
    const { leaf, options, write } = entry;
    const index = varying.indexOf(entry);
    const rhythm = index >= 0 ? rhythms.rhythms[index] : undefined;
    if (!rhythm) {
      documents.forEach((document) => write(document, 0));
      fields.push({ flatPath: leaf.flatPath, kind: 'none', reason: index >= 0 ? 'no-room' : 'one-value' });
      return;
    }
    const choice = rhythm.map((state) => (options.length > 1 ? state : state === 0 ? 0 : -1));
    documents.forEach((document, number) => { const option = choice[number] ?? -1; if (option >= 0) write(document, option); });
    fields.push({ flatPath: leaf.flatPath, kind: 'choice', options, choice });
  });

  const free = leaves.filter((leaf) => !selected.has(leaf));
  const dated = free.filter(({ rmType }) => rmType === 'DV_DATE_TIME' || rmType === 'DV_DATE');
  const dayRank = new Map([
    ...dated.filter(({ flatPath }) => !LATE.test(flatPath)),
    ...dated.filter(({ flatPath }) => LATE.test(flatPath)),
  ].map((leaf, rank) => [leaf.flatPath, rank]));
  const day = (rank: number, document: number): number =>
    FIRST_DAY + ((request.round - 1) * DAYS_PER_ROUND + rank * (request.maxDocuments + 1) + document) * DAY;
  const nextNumber = numberSource(request.round * 1000);
  const token = (field: number, document: number): string => `T${request.round}${String(document + 1).padStart(2, '0')}${String(field).padStart(3, '0')}`;

  free.forEach((leaf, position) => {
    const { flatPath, rmType } = leaf;
    const number = numeric(leaf);
    const values = documents.map((document, index): ProbeValue | undefined => {
      const mark = token(position + 1, index);
      if (number) return { numbers: number.write(document, nextNumber(number.range)) };
      switch (rmType) {
        case 'DV_TEXT':
        case 'DV_PARSABLE':
          document[flatPath] = `Testwert ${mark}`;
          if (rmType === 'DV_PARSABLE') document[`${flatPath}|formalism`] = 'text/plain';
          if (request.coded?.has(flatPath)) {
            document[`${flatPath}/_mapping:0|match`] = '=';
            document[`${flatPath}/_mapping:0/target|code`] = mark;
            document[`${flatPath}/_mapping:0/target|terminology`] = PROBE_CODE_SYSTEM;
          }
          return { token: mark };
        case 'DV_CODED_TEXT':
        case 'CODE_PHRASE':
          document[`${flatPath}|code`] = mark;
          document[`${flatPath}|value`] = `Testwert ${mark}`;
          document[`${flatPath}|terminology`] = PROBE_CODE_SYSTEM;
          return { token: mark };
        case 'DV_IDENTIFIER':
          document[`${flatPath}|id`] = mark;
          return { token: mark };
        case 'DV_URI':
          document[flatPath] = `https://onehr.example/${mark}`;
          return { token: mark };
        case 'DV_EHR_URI':
          document[flatPath] = `ehr:/${mark}`;
          return { token: mark };
        case 'DV_DATE_TIME':
        case 'DV_DATE': {
          const moment = day(dayRank.get(flatPath) ?? 0, index);
          const iso = new Date(moment).toISOString();
          document[flatPath] = rmType === 'DV_DATE' ? iso.slice(0, 10) : `${iso.slice(0, 19)}Z`;
          return { day: moment };
        }
        case 'DV_TIME': {
          // The end of a period lies in the evening, everything else before.
          const second = 28_800 + (request.round * 3000 + position * 13 + index) % 21_000 + (LATE.test(flatPath) ? 21_600 : 0);
          const time = new Date(second * 1000).toISOString().slice(11, 19);
          document[flatPath] = time;
          return { exact: time };
        }
        default:
          return undefined;
      }
    });
    fields.push(values.every((value): value is ProbeValue => value !== undefined)
      ? { flatPath, kind: 'value', values }
      : { flatPath, kind: 'none', reason: 'unsupported' });
  });

  // The document itself is written after everything it reports.
  const written = documents.map((document, index) => {
    const moment = day(dated.length, index);
    document[DOCUMENT_TIME] = `${new Date(moment).toISOString().slice(0, 19)}Z`;
    document[DOCUMENT_AUTHOR] = `${request.author ?? 'Testwert'} ${token(0, index)}`;
    return moment;
  });
  fields.push({ flatPath: DOCUMENT_TIME, kind: 'value', values: written.map((moment) => ({ day: moment })) });
  fields.push({ flatPath: DOCUMENT_AUTHOR, kind: 'value', values: documents.map((_, index) => ({ token: token(0, index) })) });

  return { documents, fields, intervals };
}
