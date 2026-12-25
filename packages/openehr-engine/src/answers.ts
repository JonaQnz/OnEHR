/**
 * Finds the place in the template for everything a form was answered with.
 *
 * A form keeps the rows of a repeatable group as a list of its own, the
 * template repeats a node: a measurement, an order, a cluster. Which node
 * stands for a row is decided here for every answer, by the rule the FLAT codec
 * writes and reads by. So the builder only has to walk the template and hand
 * each node its answers, and an answer without a place is known, not forgotten.
 */
import type { CanonicalForm, FormElementLayout, RuntimeFieldDescriptor, RuntimeValues } from 'core';
import { collectRuntimeFields } from 'core';
import type { WebTemplateTreeNode } from './canonicalComposition';
import { fieldBinding, indexFlatPaths } from './webTemplate/binding';
import { buildOpenEhrPathMap } from './webTemplate/pathIndex';

export interface Answer {
  field: RuntimeFieldDescriptor;
  /** Where the field is bound to: the path of a template node. */
  path: string;
  /** Undefined for a blank field of a row, see `blanks` below. */
  value: unknown;
  /** The row in every enclosing group, outermost first, then the entry of a
   * repeatable field. Counted from 0, empty for a single field. */
  position: number[];
  /** Which occurrence of a repeating node the answer belongs to, by the path of
   * the node. Of every node not named here it is the first. */
  occurrence: Map<string, number>;
  /** A further row or entry where the template allows only one. */
  surplus: boolean;
}

export interface Answers {
  list: Answer[];
  /** Paths of the nodes that stand for the rows of a group. */
  rows: Set<string>;
}

interface Group {
  id: string;
  parent: string | undefined;
  path: string | undefined;
}
type Binding = { path?: string; flatPath?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRepeating = (node: WebTemplateTreeNode | undefined): boolean => node?.max !== undefined && node.max !== 1;

/** What a widget fills in before anyone has answered. */
const PRESELECTED = new Set(['unit', 'denominator', 'terminologyId', 'terminology', 'match']);

/** Whether someone answered. A unit without a number is no answer. */
export function isAnswered(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isAnswered);
  if (isRecord(value)) return Object.entries(value).some(([key, part]) => !PRESELECTED.has(key) && isAnswered(part));
  return value !== undefined && value !== null && value !== '';
}

/** Whether a path leads to a node or to something below it. */
export function isWithin(path: string, node: string): boolean {
  return path === node || path.startsWith(`${node}/`) || path.startsWith(`${node}[`);
}

/** The template nodes on the way to a path, outermost first. */
function nodesTo(path: string, nodes: WebTemplateTreeNode[] = []): WebTemplateTreeNode[] {
  for (const node of nodes) {
    if (node.aqlPath && !isWithin(path, node.aqlPath)) continue;
    const below = nodesTo(path, node.children);
    if (node.aqlPath || below.length) return [node, ...below];
  }
  return [];
}

/** The repeatable groups of a form, each before the ones nested in it. */
function groupsIn(node: FormElementLayout, pathOf: (container: FormElementLayout) => string | undefined, parent?: string): Group[] {
  const id = node.type === 'container' && node.repeatable === true ? node.id || node.name : undefined;
  return [
    ...(id ? [{ id, parent, path: pathOf(node) }] : []),
    ...(node.children ?? []).flatMap((child) => groupsIn(child, pathOf, id ?? parent)),
  ];
}

/**
 * All answers of a form with their place in the template. With `blanks`, the
 * blank fields of a row count as well, so a row that was cleared can be told
 * from one that was removed.
 */
export function collectAnswers(definition: CanonicalForm, values: RuntimeValues, tree: WebTemplateTreeNode, blanks = false): Answers {
  const nodes = tree.children ?? [];
  const known = buildOpenEhrPathMap(tree);
  const byFlatPath = indexFlatPaths(known);
  // A path the template does not know (any more) gives way to the FLAT path.
  // What neither leads to keeps its path, and finds no place.
  const resolve = (binding: Binding): string | undefined => (
    binding.path && known.has(binding.path) ? binding.path : (binding.flatPath && byFlatPath.get(binding.flatPath)) || binding.path || binding.flatPath
  );

  const layoutFields = collectRuntimeFields(definition);
  const fields = layoutFields.flatMap((field) => {
    const { binding } = fieldBinding(field, definition.bindings);
    const path = binding && resolve(binding);
    return path ? [{ field: { ...field, aqlPath: path, semanticType: binding.rmType || field.semanticType }, path, way: nodesTo(path, nodes) }] : [];
  });
  const groups = groupsIn(definition.layout, (container) => {
    const { binding } = fieldBinding(container, definition.bindings);
    return binding && resolve(binding);
  });

  // A group sits at the node it is bound to, otherwise at the one its members
  // share. Inner groups come first: they are members of the outer ones.
  const places = new Map<string, WebTemplateTreeNode>();
  for (const group of [...groups].reverse()) {
    const inner = groups.flatMap((item) => (item.parent === group.id && places.get(item.id)?.aqlPath) || []);
    const members = [
      ...fields.filter((item) => item.field.repeatableGroupId === group.id),
      ...inner.map((path) => ({ path, way: nodesTo(path, nodes) })),
    ].filter((member) => member.way.length > 0);
    const shared = (members[0]?.way ?? []).filter((node, depth) => members.every((member) => member.way[depth] === node)
      // The place of a lone field is the structure around it, not the field.
      && !members.every((member) => member.path === node.aqlPath));
    const place = shared.find((node) => node.aqlPath === group.path) ?? shared[shared.length - 1];
    if (place) places.set(group.id, place);
  }

  const located = fields.map((item) => {
    const chain: string[] = [];
    for (let id = item.field.repeatableGroupId; id; id = groups.find((group) => group.id === id)?.parent) chain.unshift(id);
    const rows: Array<string | undefined> = [];
    for (const place of chain.map((id) => places.get(id))) {
      // One node cannot stand for the rows of two groups inside each other.
      rows.push(isRepeating(place) && !rows.includes(place!.aqlPath) ? place!.aqlPath : undefined);
    }
    const last = item.way[item.way.length - 1];
    return { ...item, rows, entries: last?.aqlPath === item.path && isRepeating(last) ? item.path : undefined };
  });

  const list: Answer[] = [];
  const add = (item: { field: RuntimeFieldDescriptor; path: string; rows: Array<string | undefined>; entries: string | undefined }, raw: unknown, rows: number[]): void => {
    const given = (Array.isArray(raw) ? raw : [raw]).filter(isAnswered);
    if (!given.length && blanks && rows.length) given.push(undefined);
    given.forEach((value, entry) => {
      const occurrence = new Map<string, number>();
      let surplus = false;
      const place = (node: string | undefined, number: number): void => {
        if (node) occurrence.set(node, number);
        else if (number > 0) surplus = true;
      };
      rows.forEach((row, depth) => place(item.rows[depth], row));
      place(item.entries, entry);
      list.push({ field: item.field, path: item.path, value, position: given.length > 1 ? [...rows, entry] : rows, occurrence, surplus });
    });
  };
  const visit = (scope: Record<string, unknown>, group: string | undefined, rows: number[]): void => {
    for (const item of located) if (item.field.repeatableGroupId === group) add(item, scope[item.field.id], rows);
    for (const { id, parent } of groups) {
      const entries = scope[id];
      if (parent !== group || !Array.isArray(entries)) continue;
      entries.forEach((row, index) => { if (isRecord(row)) visit(row, id, [...rows, index]); });
    }
  };
  visit(values, undefined, []);

  // Older definitions bind an id without a field in the layout. Its value counts
  // unless a field of the form already answers for the same place.
  const inLayout = new Set([...layoutFields.map((field) => field.id), ...groups.map((group) => group.id)]);
  const taken = new Set(fields.filter((item) => !item.field.repeatableGroupId && item.field.id in values).map((item) => item.path));
  for (const [id, value] of Object.entries(values)) {
    const binding = inLayout.has(id) ? undefined : fieldBinding({ id }, definition.bindings).binding;
    const path = binding && resolve(binding);
    if (!path || taken.has(path)) continue;
    taken.add(path);
    const node = nodesTo(path, nodes).pop();
    const field: RuntimeFieldDescriptor = {
      id, name: id, type: 'input-text', label: id, required: false, readOnly: false, alwaysHidden: false, allowFreeText: false,
      options: [], unitOptions: [], repeatable: false, repeatMin: 0, repeatMax: -1, aqlPath: path, semanticType: binding.rmType,
    };
    add({ field, path, rows: [], entries: node?.aqlPath === path && isRepeating(node) ? path : undefined }, value, []);
  }
  return { list, rows: new Set(located.flatMap((item) => item.rows.filter((path): path is string => path !== undefined))) };
}
