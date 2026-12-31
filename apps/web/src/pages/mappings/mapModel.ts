import { currentLocale, t } from 'core';
import {
  fhirMappingOf, fhirResourceLabel, otherVersionOf, readableConditionPath,
  type ConnectionMapping, type MappingOverview, type MappingOverviewTemplate,
} from 'core';
import { spread } from './spread';
import { segmentTitle, templateTitle, templateWords } from './titles';

export type MapFilter = 'all' | 'forms' | 'losses' | 'unchecked' | 'no-target';

export interface MapTemplate extends MappingOverviewTemplate {
  title: string;
  /** What decides how the template looks in FHIR. */
  mapping?: ConnectionMapping;
  /** Set when the search found the template by something its row does not show. */
  foundBy?: string;
  /** For a template without a mapping: a version of it that has one. */
  mappedVersion?: string;
}

/** Where data comes from: a form in onEHR or a segment of an incoming HL7v2 message. */
export interface MapSource {
  id: string;
  kind: 'form' | 'message';
  title: string;
  detail: string;
  templateIds: string[];
  /** Forms only: how many of its fields arrive. Missing while nothing has been tested. */
  arrives?: { count: number; of: number };
  draft?: boolean;
  /** Set while at least one of its templates becomes something in FHIR. */
  hasTarget?: boolean;
}

export interface MapGroup {
  resourceType: string | null;
  title: string;
  templates: MapTemplate[];
}

export interface MapModel {
  groups: MapGroup[];
  sources: MapSource[];
  counts: Record<MapFilter, number>;
  /** Conversions that go past openEHR, so no template belongs to them. */
  others: ConnectionMapping[];
}

/** Master data exists once per patient, so no test run may write it. */
export const isTestable = ({ mapping }: Pick<MapTemplate, 'mapping'>): boolean => Boolean(mapping && !mapping.target.type.startsWith('persistent'));

const FILTERS: Record<MapFilter, (template: MapTemplate) => boolean> = {
  all: () => true,
  forms: ({ forms }) => forms.length > 0,
  losses: ({ run, forms }) => Boolean(run && forms.some(({ fields, arrives }) => arrives < fields)),
  unchecked: (template) => isTestable(template) && (!template.run || template.run.outdated),
  'no-target': ({ resourceType }) => resourceType === null,
};

/** Why a template fits all words of the search: `''` when its row shows it, `undefined` when it does not fit. */
function findBy(template: MappingOverviewTemplate, mappings: readonly ConnectionMapping[], words: readonly string[]): string | undefined {
  const shown = `${templateWords(template.templateId)} ${template.resourceType ?? ''} ${template.resourceType ? fhirResourceLabel(template.resourceType) : ''}`.toLowerCase();
  const hidden = [
    ...template.forms.map(({ name }) => ({ text: name, reason: t('Formular „{name}“', { name }) })),
    ...mappings.filter(({ source }) => source.protocol !== 'FHIR').map(({ source }) => ({ text: `${source.protocol} ${source.type} ${segmentTitle(source.type)}`, reason: `${source.protocol} ${source.type}` })),
    ...mappings.flatMap(({ conditions }) => conditions.map(({ path, values }) => {
      const condition = `${readableConditionPath(path)}${values.length ? ` = ${values.join(', ')}` : ''}`;
      return { text: condition, reason: t('Bedingung {condition}', { condition }) };
    })),
  ];
  let reason = '';
  for (const word of words) {
    if (shown.includes(word)) continue;
    const found = hidden.find(({ text }) => text.toLowerCase().includes(word));
    if (!found) return undefined;
    reason ||= found.reason;
  }
  return reason;
}

export function buildMap(overview: MappingOverview, { query = '', filter = 'all' }: { query?: string; filter?: MapFilter } = {}): MapModel {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const mapped = overview.templates.filter(({ resourceType }) => resourceType).map(({ templateId }) => templateId);
  const all = overview.templates.map((template): MapTemplate => {
    const mapping = fhirMappingOf(overview.mappings, template.templateId);
    const other = mapping ? undefined : otherVersionOf(template.templateId, mapped);
    return { ...template, title: templateTitle(template.templateId), ...(mapping ? { mapping } : {}), ...(other ? { mappedVersion: other } : {}) };
  });
  const templates = all.filter(FILTERS[filter]).flatMap((template): MapTemplate[] => {
    const foundBy = findBy(template, overview.mappings.filter(({ templateId }) => templateId === template.templateId), words);
    return foundBy === undefined ? [] : [{ ...template, ...(foundBy ? { foundBy } : {}) }];
  });

  const byResource = new Map<string | null, MapTemplate[]>();
  for (const template of templates) byResource.set(template.resourceType, [...(byResource.get(template.resourceType) ?? []), template]);
  // Sizes of the whole list, so that a filter does not reorder what is left.
  const size = (resourceType: string | null): number => overview.templates.filter((template) => template.resourceType === resourceType).length;
  const groups = [...byResource].map(([resourceType, members]): MapGroup => ({
    resourceType,
    title: resourceType === null ? t('Kein Ziel in FHIR') : fhirResourceLabel(resourceType),
    // What is in use comes first: that is what people come to look after.
    templates: members.sort((a, b) => Number(b.forms.length > 0) - Number(a.forms.length > 0) || a.title.localeCompare(b.title, currentLocale())),
  })).sort((a, b) => Number(a.resourceType === null) - Number(b.resourceType === null) || size(b.resourceType) - size(a.resourceType) || a.title.localeCompare(b.title, currentLocale()));

  const sources = new Map<string, MapSource>();
  for (const template of templates) {
    for (const form of template.forms) {
      const id = `form:${form.id}`;
      const source = sources.get(id) ?? { id, kind: 'form', title: form.name, detail: '', templateIds: [], ...(form.status === 'published' ? {} : { draft: true }) };
      source.templateIds.push(template.templateId);
      if (template.resourceType) source.hasTarget = true;
      if (template.run) source.arrives = { count: (source.arrives?.count ?? 0) + form.arrives, of: (source.arrives?.of ?? 0) + form.fields };
      sources.set(id, source);
    }
  }
  for (const mapping of overview.mappings) {
    if (mapping.source.protocol !== 'HL7v2' || !templates.some(({ templateId }) => templateId === mapping.templateId)) continue;
    const id = `message:${mapping.source.type}`;
    const source = sources.get(id) ?? { id, kind: 'message', title: mapping.source.type, detail: segmentTitle(mapping.source.type), templateIds: [] };
    if (mapping.templateId && !source.templateIds.includes(mapping.templateId)) source.templateIds.push(mapping.templateId);
    sources.set(id, source);
  }

  return {
    groups,
    sources: [...sources.values()],
    counts: Object.fromEntries((Object.keys(FILTERS) as MapFilter[]).map((key) => [key, all.filter(FILTERS[key]).length])) as Record<MapFilter, number>,
    others: overview.mappings.filter(({ templateId }) => !templateId),
  };
}

export interface Box {
  y: number;
  height: number;
}

/** A band between two neighbouring lanes, given by its upper and lower edge on both sides. */
export interface MapBand {
  id: string;
  from: string;
  to: string;
  kind: 'form' | 'message' | 'fhir';
  left: [number, number];
  right: [number, number];
}

export interface MapLayout {
  height: number;
  templates: Map<string, Box>;
  sources: Map<string, Box>;
  resources: Map<string | null, Box>;
  bands: MapBand[];
}

const ROW = 52;
const ROW_GAP = 6;
const GROUP_GAP = 22;
const BAND = 9;
/** Height of one template's share in the block of its FHIR resource. */
const SHARE = 20;

/** Where everything stands. Heights are fixed, so nothing has to be measured in the browser. */
export function layoutMap({ groups, sources }: Pick<MapModel, 'groups' | 'sources'>): MapLayout {
  const templates = new Map<string, Box>();
  const resources = new Map<string | null, Box>();
  const bands: MapBand[] = [];
  let y = 0;
  for (const group of groups) {
    const start = y;
    for (const { templateId } of group.templates) { templates.set(templateId, { y, height: ROW }); y += ROW + ROW_GAP; }
    const groupHeight = y - ROW_GAP - start;
    const height = Math.min(groupHeight, Math.max(ROW, group.templates.length * SHARE + 24));
    const box = { y: start + (groupHeight - height) / 2, height };
    resources.set(group.resourceType, box);
    if (group.resourceType !== null) {
      const share = (height - 12) / group.templates.length;
      group.templates.forEach(({ templateId }, index) => {
        const row = templates.get(templateId)!;
        const top = box.y + 6 + index * share;
        bands.push({ id: `${templateId}>${group.resourceType}`, from: templateId, to: group.resourceType!, kind: 'fhir', left: [row.y + 10, row.y + ROW - 10], right: [top + 1, top + share - 1] });
      });
    }
    y += GROUP_GAP;
  }
  const rightHeight = Math.max(0, y - ROW_GAP - GROUP_GAP);

  const middle = (templateId: string): number => { const box = templates.get(templateId)!; return box.y + box.height / 2; };
  const wishes = sources.map(({ templateIds }) => {
    const height = Math.max(44, templateIds.length * BAND + 14);
    return { height, top: templateIds.reduce((sum, id) => sum + middle(id), 0) / templateIds.length - height / 2 };
  });
  const placed = new Map<string, Box>();
  spread(wishes, 8).forEach((top, index) => placed.set(sources[index].id, { y: top, height: wishes[index].height }));

  // Bands leave and enter in the order of the other side, so they cross as little as possible.
  const inOrder = [...sources].sort((a, b) => placed.get(a.id)!.y - placed.get(b.id)!.y);
  const entering = new Map<string, MapBand[]>();
  for (const source of inOrder) {
    const box = placed.get(source.id)!;
    const targets = [...source.templateIds].sort((a, b) => middle(a) - middle(b));
    const top = box.y + (box.height - targets.length * BAND) / 2;
    targets.forEach((templateId, index) => {
      const band: MapBand = { id: `${source.id}>${templateId}`, from: source.id, to: templateId, kind: source.kind, left: [top + index * BAND + 0.5, top + (index + 1) * BAND - 0.5], right: [0, 0] };
      entering.set(templateId, [...(entering.get(templateId) ?? []), band]);
      bands.push(band);
    });
  }
  for (const [templateId, arriving] of entering) {
    const size = Math.min(BAND, (ROW - 12) / arriving.length);
    const top = middle(templateId) - (arriving.length * size) / 2;
    arriving.forEach((band, index) => { band.right = [top + index * size + 0.5, top + (index + 1) * size - 0.5]; });
  }
  const leftHeight = Math.max(0, ...[...placed.values()].map((box) => box.y + box.height));
  return { height: Math.max(rightHeight, leftHeight), templates, sources: placed, resources, bands };
}

/** A band as the outline of a shape in a 100 units wide drawing. */
export function bandPath({ left, right }: Pick<MapBand, 'left' | 'right'>): string {
  const round = (value: number) => Math.round(value * 10) / 10;
  const [a, b, c, d] = [...left, ...right].map(round);
  return `M0 ${a}C50 ${a} 50 ${c} 100 ${c}V${d}C50 ${d} 50 ${b} 0 ${b}Z`;
}

/** Everything one item is connected with, itself included. */
export function connected(id: string, bands: readonly MapBand[]): Set<string> {
  const found = new Set([id]);
  const follow = (start: string, side: 'from' | 'to', other: 'from' | 'to'): void => {
    for (const band of bands) if (band[side] === start) { found.add(band.id); if (!found.has(band[other])) { found.add(band[other]); follow(band[other], side, other); } }
  };
  follow(id, 'from', 'to');
  follow(id, 'to', 'from');
  return found;
}
