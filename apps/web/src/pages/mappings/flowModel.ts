import { t } from 'core';
import {
  describeFhirPath, fhirElementOf, fhirElements, fhirPathWords, fhirPlaceOf, suggestFhirPlan, withoutIntervals,
  type FhirElement, type MappingField, type MappingFieldResult, type MappingForm, type MappingOutcome, type MappingPlanEntry, type MappingTemplateDetail,
} from 'core';
import { contentAt } from './jsonLines';
import { spread } from './spread';

/** What became of a planned target: not built yet, built as planned, or the value arrives somewhere else. */
export type PlanState = 'open' | 'done' | 'differs';

export interface FlowField extends MappingField {
  outcome: MappingOutcome;
  result?: MappingFieldResult;
  /** Where in the resource its value turns up; for an unclear field, where it might. */
  places: string[];
  forms: MappingForm[];
  plan?: MappingPlanEntry & { state: PlanState };
  /** Compared with the run before: arrives since then, or no longer. */
  change?: 'new' | 'gone';
}

/** What is known of a template's way to FHIR: nothing, that there is none, that there is one, or also what it does with each field. */
export type MappingState = 'unknown' | 'missing' | 'listed' | 'tested';

export function mappingState({ resourceType, run, system }: Pick<MappingTemplateDetail, 'resourceType' | 'run' | 'system'>): MappingState {
  if (run) return 'tested';
  return resourceType ? 'listed' : system.problem ? 'unknown' : 'missing';
}

const BOUND = /\/(?:lower|upper)$/;
const arrives = (result?: MappingFieldResult): boolean => result?.outcome === 'arrives';

/** The fields of a template together with everything known about them. */
export function describeFields({ fields, forms, plan, run, previous, resourceType }: MappingTemplateDetail): FlowField[] {
  const known = new Map(fields.map((field) => [field.flatPath, field]));
  const results = new Map(run?.results.map((result) => [result.flatPath, result]));
  const before = new Map(previous?.results.map((result) => [result.flatPath, result]));
  const planned = new Map(plan.map((entry) => [entry.flatPath, entry]));
  return withoutIntervals(fields).map((field) => {
    const interval = BOUND.test(field.flatPath) ? known.get(field.flatPath.replace(BOUND, '')) : undefined;
    const result = results.get(field.flatPath);
    const places = [...new Set(result?.targets.map(({ path }) => fhirPlaceOf(path)))];
    const entry = planned.get(field.flatPath);
    const state = (target: MappingPlanEntry): PlanState => {
      if (!arrives(result) || !resourceType || target.resourceType !== resourceType) return 'open';
      return places.some((place) => fhirElementOf(resourceType, place)?.path === target.targetPath) ? 'done' : 'differs';
    };
    const earlier = before.get(field.flatPath);
    const change = result && earlier && arrives(result) !== arrives(earlier) ? (arrives(result) ? 'new' : 'gone') : undefined;
    return {
      ...field,
      ...(interval ? { label: interval.label, variant: [interval.variant, field.label].filter(Boolean).join(' · '), section: interval.section } : {}),
      outcome: result?.outcome ?? 'untested',
      ...(result ? { result } : {}),
      places,
      forms: forms.filter((form) => form.fields.includes(field.flatPath) || (interval && form.fields.includes(interval.flatPath))),
      ...(entry ? { plan: { ...entry, state: state(entry) } } : {}),
      ...(change ? { change } : {}),
    };
  });
}

export type FlowFilter = MappingOutcome | 'planned' | 'changed';

export const FLOW_FILTERS: Record<FlowFilter, (field: FlowField) => boolean> = {
  arrives: ({ outcome }) => outcome === 'arrives',
  lost: ({ outcome }) => outcome === 'lost',
  unclear: ({ outcome }) => outcome === 'unclear',
  untested: ({ outcome }) => outcome === 'untested',
  planned: ({ plan }) => plan !== undefined,
  changed: ({ change }) => change !== undefined,
};

export const ofForm = (fields: readonly FlowField[], formId?: string): FlowField[] =>
  fields.filter(({ forms }) => !formId || forms.some(({ id }) => id === formId));

/** The heading a field stands under, as one text. */
export const sectionOf = ({ section }: Pick<MappingField, 'section'>): string => section.join(' › ') || t('Ohne Überschrift');

function matches(field: FlowField, words: readonly string[], resourceType: string | null): boolean {
  const type = field.plan?.resourceType ?? resourceType ?? '';
  const targets = [...field.places, ...(field.plan ? [field.plan.targetPath] : [])].map((path) => `${path} ${describeFhirPath(type, path)}`);
  const text = [field.label, field.variant, sectionOf(field), field.flatPath, ...targets].join(' ').toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Proposals for the given fields as far as they go nowhere yet. Elements that other fields already fill are left alone. */
export function proposeTargets(fields: readonly FlowField[], all: readonly FlowField[], resourceType: string): Map<string, FhirElement> {
  const used = all.flatMap(({ places, plan }) => [...places.map((place) => fhirElementOf(resourceType, place)?.path ?? place), ...(plan ? [plan.targetPath] : [])]);
  return suggestFhirPlan(fields.filter(({ outcome, plan }) => outcome !== 'arrives' && outcome !== 'unclear' && !plan), resourceType, used);
}

/** A group shows nothing, what matters of it, or everything. */
export type Openness = 'closed' | 'short' | 'full';

export interface FlowGroupRow {
  kind: 'group'; key: string; y: number; height: number; title: string;
  /** The headings above it, unless they stand right before it already. */
  above?: string;
  nested: boolean;
  arrives: number; total: number;
  /** Whether a run has looked at any of its fields. */
  tested: boolean;
  openness: Openness;
}
export interface FlowFieldRow { kind: 'field'; key: string; y: number; height: number; field: FlowField }
export interface FlowRestRow { kind: 'rest'; key: string; y: number; height: number; group: string; count: number; lost: number }
export type FlowRow = FlowGroupRow | FlowFieldRow | FlowRestRow;

/** A place in the FHIR resource that at least one line leads to. */
export interface FlowPlace {
  id: string;
  path: string;
  label: string;
  /** The code system it is written in. */
  system?: string;
  y: number;
  height: number;
  /** `real` once a value arrives there. */
  state: 'real' | 'planned' | 'proposed';
  element?: FhirElement;
  /** Flat paths of the fields that lead here. */
  fields: string[];
  /** What stands there in the document that is shown. */
  values?: string[];
  /** The last test changed it. */
  fresh?: boolean;
}

export type FlowLinkKind = 'arrives' | 'unclear' | 'planned' | 'proposed';
export interface FlowLink { id: string; row: string; place: string; kind: FlowLinkKind; fields: string[]; from: number; to: number }

export interface FlowView {
  formId?: string;
  show?: FlowFilter;
  query?: string;
  open?: Readonly<Record<string, Openness>>;
  /** How far groups were open when someone began to change values. Without it, what a test finds out would open and close them. */
  steady?: Readonly<Record<string, Openness>>;
  proposals?: ReadonlyMap<string, FhirElement>;
  /** The FHIR resource whose values the places show. */
  resource?: unknown;
  /** Paths in it that the last test changed. */
  changed?: ReadonlySet<string>;
  /** Fields someone has given a value. They stay in sight, whatever became of it. */
  edited?: ReadonlySet<string>;
}
export interface FlowLayout { height: number; rows: FlowRow[]; places: FlowPlace[]; links: FlowLink[] }

const GROUP_ROW = 34;
/** With the headings above it in a line of their own. */
const TALL_GROUP_ROW = 44;
const FIELD_ROW = 40;
const REST_ROW = 30;
const ROW_GAP = 4;
const GROUP_GAP = 16;
const PLACE = 52;
/** With the value that stands there in a line of its own. */
const TALL_PLACE = 68;
const PLACE_GAP = 8;
/** A template this small is shown whole when there is nothing to pick out yet. */
const FEW = 40;

/** The fields that pass the form, the filter and the search. */
export function visibleFields(all: readonly FlowField[], { formId, show, query = '' }: FlowView, resourceType: string | null): FlowField[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return ofForm(all, formId).filter((field) => (!show || FLOW_FILTERS[show](field)) && matches(field, words, resourceType));
}

/** How far each group is open at the moment. */
export const opennessOf = ({ rows }: FlowLayout): Record<string, Openness> => Object.fromEntries(rows.flatMap((row) => (row.kind === 'group' ? [[row.key, row.openness]] : [])));

/** Where every row, place and line of the field flow stands. */
export function layoutFlow(all: readonly FlowField[], resourceType: string | null, view: FlowView = {}): FlowLayout {
  const fields = visibleFields(all, view, resourceType);
  const picked = Boolean(view.formId || view.show || view.query?.trim());
  const matters = (field: FlowField): boolean => field.outcome === 'arrives' || field.outcome === 'unclear' || field.result?.reason === 'blocks'
    || Boolean(field.plan || field.change || field.forms.length || view.proposals?.has(field.flatPath));
  const nothingMatters = !fields.some(matters);

  const groups = new Map<string, FlowField[]>();
  for (const field of fields) groups.set(sectionOf(field), [...(groups.get(sectionOf(field)) ?? []), field]);

  const rows: FlowRow[] = [];
  /** The row a field's lines start from: its own, or its heading while the group is closed. */
  const rowOf = new Map<string, FlowRow>();
  let y = 0;
  let parent = '';
  for (const [key, members] of groups) {
    const important = members.filter(matters);
    const kept = members.filter((field) => matters(field) || view.edited?.has(field.flatPath));
    const usual: Openness = picked ? 'full' : view.steady?.[key] ?? (nothingMatters && (fields.length <= FEW || rows.length === 0) ? 'full' : important.length ? 'short' : 'closed');
    const chosen = view.open?.[key] ?? usual;
    const openness = chosen === 'short' && members.length - kept.length <= 2 ? 'full' : chosen;
    const section = members[0].section;
    const above = section.slice(0, -1).join(' › ');
    const nested = above !== '' && above === parent;
    if (!nested) parent = key;
    const height = above && !nested ? TALL_GROUP_ROW : GROUP_ROW;
    const group: FlowGroupRow = {
      kind: 'group', key, y, height, openness, title: section[section.length - 1] ?? key, nested, ...(above && !nested ? { above } : {}),
      arrives: members.filter(FLOW_FILTERS.arrives).length, total: members.length, tested: members.some((field) => !FLOW_FILTERS.untested(field)),
    };
    rows.push(group);
    y += height + ROW_GAP;
    const shown = openness === 'closed' ? [] : openness === 'short' ? kept : members;
    for (const field of shown) {
      const row: FlowFieldRow = { kind: 'field', key: field.flatPath, y, height: FIELD_ROW, field };
      rows.push(row);
      rowOf.set(field.flatPath, row);
      y += FIELD_ROW + ROW_GAP;
    }
    if (openness === 'closed') members.forEach((field) => rowOf.set(field.flatPath, group));
    if (openness === 'short') {
      const rest = members.filter((field) => !kept.includes(field));
      rows.push({ kind: 'rest', key: `${key}…`, y, height: REST_ROW, group: key, count: rest.length, lost: rest.filter(FLOW_FILTERS.lost).length });
      y += REST_ROW + ROW_GAP;
    }
    y += GROUP_GAP;
  }

  const places = new Map<string, FlowPlace>();
  const links = new Map<string, FlowLink>();
  const connect = (field: FlowField, path: string, kind: FlowLinkKind, type: string): void => {
    const row = rowOf.get(field.flatPath);
    if (!row) return;
    const planned = kind === 'planned' || kind === 'proposed';
    const state = planned ? kind : 'real';
    // A planned element may already be there as a real place, e.g. for another field.
    const id = !planned || fields.some(({ places: real }) => real.includes(fhirPlaceOf(path))) ? fhirPlaceOf(path) : `+${path}`;
    const place = places.get(id) ?? { id, path: planned && id.startsWith('+') ? path : id, ...fhirPathWords(type, id.replace(/^\+/, '')), y: 0, height: PLACE, state, fields: [], element: fhirElementOf(type, path) };
    if (state === 'real' || (state === 'planned' && place.state === 'proposed')) place.state = state;
    if (!place.fields.includes(field.flatPath)) place.fields.push(field.flatPath);
    places.set(id, place);
    const linkId = `${row.key}>${id}:${kind}`;
    const link = links.get(linkId) ?? { id: linkId, row: row.key, place: id, kind, fields: [], from: row.y + row.height / 2, to: 0 };
    link.fields.push(field.flatPath);
    links.set(linkId, link);
  };
  for (const field of fields) {
    if (resourceType) field.places.forEach((place) => connect(field, place, field.outcome === 'unclear' ? 'unclear' : 'arrives', resourceType));
    if (field.plan && field.plan.state !== 'done') connect(field, field.plan.targetPath, 'planned', field.plan.resourceType);
    const proposal = view.proposals?.get(field.flatPath);
    if (proposal && !field.plan && resourceType) connect(field, proposal.path, 'proposed', resourceType);
  }

  if (view.resource) {
    for (const place of places.values()) {
      if (place.state !== 'real') continue;
      const targets = new Set(fields.filter(({ flatPath }) => place.fields.includes(flatPath)).flatMap(({ result }) => result?.targets.map(({ path }) => path) ?? []).filter((path) => fhirPlaceOf(path) === place.path));
      const values = contentAt(view.resource, targets);
      if (values.length) { place.values = values; place.height = TALL_PLACE; }
      place.fresh = [...targets].some((path) => view.changed?.has(path));
    }
  }

  // A place stands at the height of what leads to it. Lines that arrive together fan out in the order of their start.
  const list = [...places.values()];
  const arriving = list.map(({ id }) => [...links.values()].filter(({ place }) => place === id).sort((a, b) => a.from - b.from));
  const tops = spread(list.map(({ height }, index) => ({ height, top: arriving[index].reduce((sum, { from }) => sum + from, 0) / arriving[index].length - height / 2 })), PLACE_GAP);
  list.forEach((place, index) => {
    place.y = tops[index];
    const step = Math.min(8, (place.height - 18) / Math.max(1, arriving[index].length - 1));
    arriving[index].forEach((link, position) => { link.to = place.y + place.height / 2 + (position - (arriving[index].length - 1) / 2) * step; });
  });
  list.sort((a, b) => a.y - b.y);
  const bottom = Math.max(0, ...list.map((place) => place.y + place.height));
  return { height: Math.max(0, y - GROUP_GAP - ROW_GAP, bottom), rows, places: list, links: [...links.values()] };
}

/** Elements of the resource that no field reaches, the ones FHIR demands first. */
export function emptyElements(all: readonly FlowField[], resourceType: string): FhirElement[] {
  const filled = new Set(all.flatMap(({ places }) => places.map((place) => fhirElementOf(resourceType, place)?.path)));
  return fhirElements(resourceType).filter(({ path }) => !filled.has(path)).sort((a, b) => Number(b.required) - Number(a.required));
}

/** A line in a 100 units wide drawing. */
export function linkPath(from: number, to: number, end = 100): string {
  const round = (value: number) => Math.round(value * 10) / 10;
  return `M0 ${round(from)}C${round(end / 2)} ${round(from)} ${round(end / 2)} ${round(to)} ${round(end)} ${round(to)}`;
}
