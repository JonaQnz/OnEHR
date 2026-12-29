import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FormbuilderApiClient } from '../apiClient.js';
import { toResult } from '../toolResult.js';
import { codableFields, describeCodableField } from './terminologyTools.js';

/**
 * High-level authoring tools for small, cheap models. The generic tools make
 * an agent hand-edit and PUT back the complete canonical_json of a
 * Composition - fine for a frontier model, error-prone for a "flash" model.
 * These tools take a small, flat description (pages -> blocks by id) and
 * build the exact block/layout structure the Composition Builder writes.
 */

type Json = Record<string, any>;
type FormRow = { id: string; parent_id?: string | null; name: string; version: string; status: string; kind?: string };
type PackageWidget = { id: string; widgetId?: string; title: string; available?: boolean; aqlFunctionId?: string; columns?: { value?: string; label?: string; time?: string }; chart?: { type?: string } };
type WidgetPackage = { id: string; label: string; widgets: PackageWidget[] };

export const blockInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('form'), formId: z.string().describe('Id of a PUBLISHED form section or composition (see author_overview).'), title: z.string().optional() }),
  z.object({ type: z.literal('widget'), widgetId: z.string().describe('Id of a data widget (see author_overview).'), title: z.string().optional() }),
  z.object({ type: z.literal('text'), title: z.string().optional(), content: z.string().describe('Plain hint text shown to the user.') }),
]);
export const pageInput = z.object({ title: z.string().describe('Page title, e.g. "Anamnese".'), blocks: z.array(blockInput).min(1) });
export type BlockInput = z.infer<typeof blockInput>;
export type PageInput = z.infer<typeof pageInput>;

const newId = (prefix: string) => `${prefix}-${randomUUID()}`;

/** Same mapping the Composition Builder toolbox uses for a widget card. */
export function widgetBlock(pkg: WidgetPackage, widget: PackageWidget, title?: string): Json {
  const chart = widget.chart?.type || 'table';
  const display = chart === 'metric' ? 'metric' : chart === 'text' ? 'text' : chart === 'table' ? 'list' : chart === 'matrix' ? 'matrix' : chart === 'timeline' ? 'timeline' : 'trend';
  return {
    id: newId('data'), type: 'data', title: title || widget.title, widgetPackageId: pkg.id,
    ...(widget.widgetId ? { widgetId: widget.widgetId } : { aqlFunctionId: widget.aqlFunctionId || '' }),
    display, ...(chart === 'line' || chart === 'area' || chart === 'bar' ? { chartType: chart } : {}),
    valueColumn: widget.columns?.value,
    ...(widget.columns?.label ? { labelColumn: widget.columns.label } : {}),
    ...(widget.columns?.time ? { timeColumn: widget.columns.time } : {}),
    limit: 100,
  };
}

export function findWidget(packages: WidgetPackage[], widgetId: string): { pkg: WidgetPackage; widget: PackageWidget } | undefined {
  for (const pkg of packages) for (const widget of pkg.widgets || []) if (widget.widgetId === widgetId || widget.id === widgetId) return { pkg, widget };
  return undefined;
}

/** Turns the flat page description into Composition pages with blocks + layout. Throws a readable error on unknown ids. */
export function buildPages(pages: PageInput[], forms: FormRow[], packages: WidgetPackage[]): Json[] {
  const problems: string[] = [];
  const result = pages.map((page) => {
    const blocks: Json[] = [];
    for (const input of page.blocks) {
      if (input.type === 'form') {
        const form = forms.find((row) => row.id === input.formId);
        if (!form) { problems.push(`formId ${input.formId} does not exist`); continue; }
        if (form.status !== 'published') { problems.push(`form "${form.name}" (${form.id}) is ${form.status} - only published forms can be embedded; publish_form it first`); continue; }
        blocks.push({ id: newId('form'), type: 'form', title: input.title || form.name, formId: form.id });
      } else if (input.type === 'widget') {
        const match = findWidget(packages, input.widgetId);
        if (!match) { problems.push(`widgetId ${input.widgetId} is not an enabled widget`); continue; }
        if (match.widget.available === false) { problems.push(`widget "${match.widget.title}" is not available (its AQL function is missing or disabled)`); continue; }
        blocks.push(widgetBlock(match.pkg, match.widget, input.title));
      } else {
        blocks.push({ id: newId('text'), type: 'text', title: input.title || 'Hinweis', content: input.content });
      }
    }
    const pageId = newId('page');
    return {
      id: pageId, title: page.title, blocks,
      layout: blocks.map((block) => ({ id: `layout/${pageId}/${block.id}`, label: block.title, blockId: block.id, content: block.title, element: 'block' })),
    };
  });
  if (problems.length) throw new Error(`Nothing was saved:\n- ${problems.join('\n- ')}`);
  return result;
}

async function loadContext(api: FormbuilderApiClient) {
  const [forms, packageResult] = await Promise.all([
    api.get('/api/forms?summary=true') as Promise<FormRow[]>,
    (api.get('/api/plugins/widget-packages') as Promise<{ packages: WidgetPackage[] }>).catch(() => ({ packages: [] as WidgetPackage[] })),
  ]);
  return { forms, packages: packageResult.packages || [] };
}

async function saveComposition(api: FormbuilderApiClient, id: string, mutate: (composition: Json) => void) {
  const form = await api.get(`/api/forms/${encodeURIComponent(id)}`) as Json;
  const canonical = form.canonical_json as Json;
  if (!canonical?.extensions?.['watehr.composition']) throw new Error(`${id} is not a composition`);
  if (form.status !== 'draft') throw new Error(`${form.name} is ${form.status}; create_form_draft first and edit the draft`);
  const composition = canonical.extensions['watehr.composition'];
  mutate(composition);
  return api.put(`/api/forms/${encodeURIComponent(id)}`, canonical) as Promise<Json>;
}

function describe(form: Json, forms: FormRow[]) {
  const composition = form.canonical_json?.extensions?.['watehr.composition'];
  const name = (formId: string) => forms.find((row) => row.id === formId)?.name || formId;
  return {
    id: form.id, name: form.name, version: form.version, status: form.status,
    kind: composition ? 'composition' : 'section',
    templates: (form.canonical_json?.sourceTemplates || []).map((template: Json) => template.id),
    ...(composition ? {
      pages: (composition.pages || []).map((page: Json) => ({
        title: page.title,
        blocks: (page.blocks || []).map((block: Json) => block.type === 'form' ? `form: ${name(block.formId)} (${block.formId})`
          : block.type === 'data' ? `widget: ${block.title} (${block.widgetId || block.aqlFunctionId})` : `text: ${block.title}`),
      })),
    } : { fieldCount: Array.isArray(form.canonical_json?.bindings) ? form.canonical_json.bindings.length : Object.keys(form.canonical_json?.bindings || {}).length, codableFields: codableFields(form.canonical_json).map(describeCodableField) }),
  };
}

export function registerAuthorTools(server: McpServer, api: FormbuilderApiClient): void {
  server.registerTool('author_overview', {
    title: 'Start here: what exists',
    description: 'One compact call to orient yourself: every form (id, name, kind section/composition, status, version), every imported openEHR template, and every embeddable data widget. Call this first, and again after creating things.',
    inputSchema: {},
  }, () => toResult(async () => {
    const [{ forms, packages }, templates] = await Promise.all([loadContext(api), api.get('/api/templates') as Promise<Json[]>]);
    const latest = new Map<string, FormRow>();
    for (const form of forms) {
      if (form.status === 'deleted') continue;
      const line = form.parent_id || form.id;
      const current = latest.get(line);
      if (!current || form.status === 'draft' || (current.status !== 'draft' && form.version > current.version)) latest.set(line, form);
    }
    return {
      forms: [...latest.values()].map(({ id, name, kind, status, version }) => ({ id, name, kind: kind === 'composition' ? 'composition' : 'section', status, version })),
      publishedForEmbedding: forms.filter((form) => form.status === 'published').map(({ id, name, version }) => ({ id, name, version })),
      templates: templates.map((template) => ({ templateId: template.template_id, version: template.version })),
      widgets: packages.flatMap((pkg) => pkg.widgets.filter((widget) => widget.available !== false).map((widget) => ({ widgetId: widget.widgetId || widget.id, title: widget.title, package: pkg.label, display: widget.chart?.type }))),
      hints: [
        'A section is built from one openEHR template: generate_form_from_template.',
        'Only PUBLISHED forms can be embedded into a composition: publish_form the section first.',
        'A composition is built with build_composition (pages -> blocks of form / widget / text).',
        'Codes for a text field (ICD-10, own lists): list_terminologies, then bind_terminology_to_field on the draft section.',
      ],
    };
  }));

  server.registerTool('describe_form', {
    title: 'Short readable summary of one form',
    description: 'Compact summary of a form or composition (pages and blocks, templates, and for a section the text fields a terminology can be bound to) instead of the huge canonical_json. Use this to check your work.',
    inputSchema: { id: z.string() },
  }, ({ id }) => toResult(async () => {
    const [form, { forms }] = await Promise.all([api.get(`/api/forms/${encodeURIComponent(id)}`) as Promise<Json>, loadContext(api)]);
    return describe(form, forms);
  }));

  server.registerTool('build_composition', {
    title: 'Create a composition (form with sub-forms, widgets, text) in one step',
    description: 'Creates a NEW draft composition from a flat description: pages, each with blocks of type "form" (an embedded published form section or composition = sub-form), "widget" (a clinical data card) or "text" (a hint). Ids come from author_overview. Nothing is saved if any id is wrong - the error says which. Returns the summary; publish_form it when done.',
    inputSchema: {
      name: z.string().describe('Display name, e.g. "Aufnahme Kardiologie".'),
      pages: z.array(pageInput).min(1),
    },
  }, ({ name, pages }) => toResult(async () => {
    const { forms, packages } = await loadContext(api);
    const built = buildPages(pages, forms, packages);
    const created = (await api.post('/api/forms', { name, kind: 'composition' }) as Json).form as Json;
    const saved = await saveComposition(api, created.id, (composition) => { composition.pages = built; });
    return describe(saved, forms);
  }));

  server.registerTool('add_to_composition', {
    title: 'Append pages or blocks to a draft composition',
    description: 'Adds blocks to an existing DRAFT composition: to the page with the given title (created at the end if it does not exist). Same block types as build_composition.',
    inputSchema: { compositionId: z.string(), pages: z.array(pageInput).min(1) },
  }, ({ compositionId, pages }) => toResult(async () => {
    const { forms, packages } = await loadContext(api);
    const built = buildPages(pages, forms, packages);
    const saved = await saveComposition(api, compositionId, (composition) => {
      composition.pages = composition.pages || [];
      for (const page of built) {
        const existing = composition.pages.find((candidate: Json) => candidate.title === page.title);
        if (existing) { existing.blocks = [...(existing.blocks || []), ...page.blocks]; existing.layout = [...(existing.layout || []), ...page.layout.map((item: Json) => ({ ...item, id: `layout/${existing.id}/${item.blockId}` }))]; } else composition.pages.push(page);
      }
    });
    return describe(saved, forms);
  }));
}

/** Tools a small model needs for authoring - patients, runtime sessions, FHIR and raw EHRbase admin stay out. */
export const AUTHOR_TOOLS = new Set([
  'author_overview', 'describe_form', 'build_composition', 'add_to_composition',
  'list_templates', 'get_template', 'list_remote_templates', 'import_remote_template', 'get_template_fields',
  'generate_form_from_template', 'apply_template_to_form', 'audit_form_bindings',
  'get_form', 'update_form', 'check_form_script', 'publish_form', 'create_form_draft',
  'list_aql_functions', 'list_data_widgets', 'create_data_widget', 'update_data_widget',
  'list_terminologies', 'search_terminology', 'bind_terminology_to_field',
]);

/** Registers only allow-listed tools. Small models choose much better from ~20 focused tools than from ~60. */
export function onlyTools(server: McpServer, allowed: Set<string>): McpServer {
  return new Proxy(server, {
    get(target, property, receiver) {
      if (property !== 'registerTool') return Reflect.get(target, property, receiver);
      return (name: string, ...rest: unknown[]) => (allowed.has(name) ? (target.registerTool as (...args: unknown[]) => unknown)(name, ...rest) : undefined);
    },
  });
}
