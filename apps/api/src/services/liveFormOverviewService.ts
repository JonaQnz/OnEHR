import { currentLanguage, formName, t } from 'core';
import prisma from '../db/prisma';
import { currentStatuses } from './compositionSessionService';

/**
 * Read model for the "Live-Formulare" start page: which forms are
 * published right now, what each one is built from (Form Sections,
 * openEHR templates, data widgets and their stored queries) and how much
 * it is used. Everything is derived from the stored canonical definitions
 * and the session tables - nothing here is written.
 */

type FormRow = { id: string; parent_id: string | null; name: string; version: string; status: string; canonical_json: unknown; createdAt: Date; updatedAt: Date };
type WidgetRow = { id: string; name: string; aqlFunctionId: string; enabled: boolean; configuration?: unknown };
type AqlRow = { id: string; packageName: string; name: string };
type SessionUsageRow = { formId: string; status: string; patientId: string; updatedAt: Date };

export type LiveFormUsage = { sessions: number; submitted: number; inProgress: number; patients: number; lastUsedAt: string | null };
export type LiveFormTemplate = { templateId: string; version?: string };
export type LiveFormSummary = {
  id: string;
  parentId: string;
  name: string;
  version: string;
  kind: 'composition' | 'section';
  publishedAt: string;
  sections: Array<{ id: string; name: string; version: string; status: string; kind: 'composition' | 'section' }>;
  templates: LiveFormTemplate[];
  widgets: Array<{ id: string; name: string; enabled: boolean; aql?: string }>;
  usedBy: Array<{ id: string; name: string; version: string }>;
  usage: LiveFormUsage;
};
export type LiveFormOverview = {
  forms: LiveFormSummary[];
  totals: { liveForms: number; liveSections: number; sessions: number; submitted: number; patients: number; templates: number };
};

const record = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {});

function compositionBlocks(canonical: unknown): Array<Record<string, any>> {
  const composition = record(record(record(canonical).extensions)['watehr.composition']);
  const pages = Array.isArray(composition.pages) ? composition.pages : [];
  return pages.flatMap((page: unknown) => (Array.isArray(record(page).blocks) ? record(page).blocks : []));
}

const isComposition = (canonical: unknown) => Boolean(record(record(canonical).extensions)['watehr.composition']);

/** Forms opened by a widget's actions belong to the form just like embedded ones. */
function openedForms(blocks: Array<Record<string, any>>, widgetsById: Map<string, Pick<WidgetRow, 'configuration'>>): string[] {
  return blocks.flatMap((block) => {
    const actions = block.type === 'data' ? (widgetsById.get(block.widgetId)?.configuration as any)?.actions : undefined;
    return [actions?.formId, actions?.take?.formId].filter((id): id is string => typeof id === 'string');
  });
}

type PartRow = Pick<FormRow, 'id' | 'name' | 'status' | 'canonical_json'>;
/** The drafts a form is made of, all the way down and in the order they have to be published. */
export function unpublishedParts(formId: string, forms: PartRow[], widgets: Pick<WidgetRow, 'id' | 'configuration'>[]): Array<{ id: string; name: string }> {
  const formsById = new Map(forms.map((form) => [form.id, form]));
  const widgetsById = new Map(widgets.map((widget) => [widget.id, widget]));
  const found: Array<{ id: string; name: string }> = [];
  const visited = new Set<string>();
  const visit = (id: string) => {
    const form = formsById.get(id);
    if (!form || visited.has(id)) return;
    visited.add(id);
    const blocks = compositionBlocks(form.canonical_json);
    for (const part of [...blocks.filter((block) => block.type === 'form').map((block) => block.formId), ...openedForms(blocks, widgetsById)]) visit(part);
    if (id !== formId && form.status === 'draft') found.push({ id, name: form.name });
  };
  visit(formId);
  return found;
}

export async function getUnpublishedParts(formId: string) {
  const [forms, widgets] = await Promise.all([
    prisma.form.findMany({ where: { status: { not: 'deleted' } }, select: { id: true, name: true, status: true, canonical_json: true } }),
    prisma.dataWidget.findMany({ select: { id: true, configuration: true } }),
  ]);
  return unpublishedParts(formId, forms, widgets);
}

function sourceTemplates(canonical: unknown): LiveFormTemplate[] {
  const list = record(canonical).sourceTemplates;
  if (!Array.isArray(list)) return [];
  return list.map(record).filter((entry) => typeof entry.id === 'string').map((entry) => ({ templateId: entry.id, ...(typeof entry.version === 'string' ? { version: entry.version } : {}) }));
}

function usageOf(rows: SessionUsageRow[], submittedStatus = 'submitted'): LiveFormUsage {
  const lastUsed = rows.reduce<Date | null>((latest, row) => (!latest || row.updatedAt > latest ? row.updatedAt : latest), null);
  return {
    sessions: rows.length,
    submitted: rows.filter((row) => row.status === submittedStatus).length,
    inProgress: rows.filter((row) => ['draft', 'in_progress', 'ready'].includes(row.status)).length,
    patients: new Set(rows.map((row) => row.patientId)).size,
    lastUsedAt: lastUsed ? lastUsed.toISOString() : null,
  };
}

/** Pure part of the overview - kept free of Prisma so it can be tested directly. */
export function buildLiveFormOverview(input: { forms: FormRow[]; widgets: WidgetRow[]; aqlFunctions: AqlRow[]; formSessions: SessionUsageRow[]; compositionSessions: SessionUsageRow[] }): LiveFormOverview {
  const formsById = new Map(input.forms.map((form) => [form.id, form]));
  const widgetsById = new Map(input.widgets.map((widget) => [widget.id, widget]));
  const aqlById = new Map(input.aqlFunctions.map((aql) => [aql.id, aql]));
  const sessionsByForm = (rows: SessionUsageRow[]) => rows.reduce((map, row) => map.set(row.formId, [...(map.get(row.formId) || []), row]), new Map<string, SessionUsageRow[]>());
  const formSessions = sessionsByForm(input.formSessions);
  const compositionSessions = sessionsByForm(input.compositionSessions);

  // The live version of a form line is its newest published version.
  const live = new Map<string, FormRow>();
  for (const form of input.forms) {
    if (form.status !== 'published') continue;
    const line = form.parent_id || form.id;
    const current = live.get(line);
    if (!current || form.createdAt > current.createdAt) live.set(line, form);
  }

  const summaries: LiveFormSummary[] = [...live.entries()].map(([line, form]) => {
    const composition = isComposition(form.canonical_json);
    const blocks = composition ? compositionBlocks(form.canonical_json) : [];
    const opened = openedForms(blocks, widgetsById).map((formId): Record<string, any> => ({ type: 'form', formId }));
    const sections = [...blocks, ...opened].filter((block) => block.type === 'form' && typeof block.formId === 'string').map((block) => {
      const section = formsById.get(block.formId);
      return { id: block.formId as string, name: (section && formName(section, currentLanguage())) || (typeof block.title === 'string' ? block.title : t('Unbekannte Section')), version: section?.version || '?', status: section?.status || 'missing', kind: (section && isComposition(section.canonical_json) ? 'composition' : 'section') as 'composition' | 'section' };
    });
    const uniqueSections = [...new Map(sections.map((section) => [section.id, section])).values()];
    // Compositions can embed other compositions: follow form blocks all the way down to the templates.
    const templates = new Map<string, LiveFormTemplate>();
    const visited = new Set<string>();
    const collect = (canonical: unknown, id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      for (const template of sourceTemplates(canonical)) templates.set(template.templateId, template);
      for (const block of compositionBlocks(canonical)) {
        if (block.type === 'form' && typeof block.formId === 'string') collect(formsById.get(block.formId)?.canonical_json, block.formId);
      }
    };
    collect(form.canonical_json, form.id);
    const widgets = blocks.filter((block) => block.type === 'data' && typeof block.widgetId === 'string').map((block) => {
      const widget = widgetsById.get(block.widgetId);
      const aql = widget ? aqlById.get(widget.aqlFunctionId) : undefined;
      return { id: block.widgetId as string, name: widget?.name || (typeof block.title === 'string' ? block.title : t('Unbekanntes Widget')), enabled: widget?.enabled ?? false, ...(aql ? { aql: `${aql.packageName}::${aql.name}` } : {}) };
    });
    return {
      id: form.id,
      parentId: line,
      name: formName(form, currentLanguage()),
      version: form.version,
      kind: composition ? 'composition' : 'section',
      publishedAt: form.updatedAt.toISOString(),
      sections: uniqueSections,
      templates: [...templates.values()],
      widgets: [...new Map(widgets.map((widget) => [widget.id, widget])).values()],
      usedBy: [],
      usage: usageOf((composition ? compositionSessions : formSessions).get(form.id) || []),
    };
  });

  // A form is "used by" every live composition that embeds one of its versions.
  for (const summary of summaries) {
    summary.usedBy = summaries.filter((other) => other.id !== summary.id && other.sections.some((section) => (formsById.get(section.id)?.parent_id || section.id) === summary.parentId))
      .map((other) => ({ id: other.id, name: other.name, version: other.version }));
  }

  summaries.sort((a, b) => (b.usage.lastUsedAt || '').localeCompare(a.usage.lastUsedAt || '') || a.name.localeCompare(b.name));
  const compositions = summaries.filter((summary) => summary.kind === 'composition');
  const liveIds = new Set(summaries.map((summary) => summary.id));
  const liveSessions = [...input.compositionSessions, ...input.formSessions].filter((row) => liveIds.has(row.formId));
  return {
    forms: summaries,
    totals: {
      liveForms: compositions.length,
      liveSections: summaries.length - compositions.length,
      sessions: compositions.reduce((sum, form) => sum + form.usage.sessions, 0),
      submitted: compositions.reduce((sum, form) => sum + form.usage.submitted, 0),
      patients: new Set(liveSessions.map((row) => row.patientId)).size,
      templates: new Set(summaries.flatMap((summary) => summary.templates.map((template) => template.templateId))).size,
    },
  };
}

export async function getLiveFormOverview(): Promise<LiveFormOverview> {
  const [forms, widgets, aqlFunctions, formSessions, compositionSessions] = await Promise.all([
    prisma.form.findMany({ where: { status: { not: 'deleted' } }, select: { id: true, parent_id: true, name: true, version: true, status: true, canonical_json: true, createdAt: true, updatedAt: true } }),
    prisma.dataWidget.findMany({ select: { id: true, name: true, aqlFunctionId: true, enabled: true, configuration: true } }),
    prisma.aqlFunction.findMany({ select: { id: true, packageName: true, name: true } }),
    prisma.formSession.findMany({ select: { id: true, revision: true, formId: true, status: true, patientId: true, updatedAt: true } }),
    prisma.compositionSession.findMany({ select: { id: true, compositionFormId: true, status: true, mode: true, childSessions: true, childSessionGroups: true, patientId: true, updatedAt: true } }),
  ]);
  const statuses = await currentStatuses(compositionSessions, new Map(forms.map((form) => [form.id, form])), formSessions);
  return buildLiveFormOverview({
    forms,
    widgets,
    aqlFunctions,
    formSessions: formSessions.map((row) => ({ ...row, status: String(row.status) })),
    compositionSessions: compositionSessions.map((row) => ({ formId: row.compositionFormId, status: statuses.get(row.id)!, patientId: row.patientId, updatedAt: row.updatedAt })),
  });
}
