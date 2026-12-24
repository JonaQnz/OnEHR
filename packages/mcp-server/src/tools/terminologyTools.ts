import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FormbuilderApiClient } from '../apiClient.js';
import { toResult } from '../toolResult.js';

/**
 * Finding terminologies on the connected terminology server(s) and binding
 * them to a form field. Binding writes the same `codeMappings` structure as
 * "Terminologie-Zuordnung" in the Form Builder's inspector: the field stays a
 * text field, the user additionally picks a code from the terminology.
 */

type Json = Record<string, any>;
type Provider = { id: string; displayName: string; capabilities: string[] };
type Binding = { bindingId: string; label: string; namespace?: string; bindingVersion?: string };
type CustomTerminology = Binding & { status: 'draft' | 'published' | 'retired' };
type Concept = { namespace: string; namespaceVersion?: string; code: string; display?: string };

const TEXT_TYPES = new Set(['DV_TEXT', 'DV_CODED_TEXT']);

function walk(node: Json | undefined, visit: (node: Json) => void): void {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

/** Text fields a terminology can be bound to. Fields with a fixed option list
 * from the template are left out: a binding would replace their selection. */
export function codableFields(canonical: Json | undefined): Json[] {
  const fields: Json[] = [];
  walk(canonical?.layout, (node) => { if (TEXT_TYPES.has(node.binding?.rmType) && !node.options?.length) fields.push(node); });
  return fields;
}

export function describeCodableField(node: Json) {
  const terminologies = node.codeMappings?.enabled ? (node.codeMappings.terminologies || []).map((entry: Json) => entry.label || entry.id) : [];
  return { fieldId: node.id, label: node.label || node.name, ...(terminologies.length ? { terminologies } : {}) };
}

/** Finds one bindable field by id, technical name or label; explains itself when it cannot. */
export function findCodableField(canonical: Json, field: string): Json {
  const available = codableFields(canonical);
  const matches = [
    available.filter((node) => node.id === field || node.name === field),
    available.filter((node) => String(node.label || '').toLowerCase() === field.toLowerCase()),
  ].find((list) => list.length > 0) || [];
  if (matches.length === 1) return matches[0]!;
  const list = (nodes: Json[]) => nodes.map((node) => `${node.id} ("${node.label || node.name}")`).join(', ') || 'none';
  if (matches.length > 1) throw new Error(`"${field}" matches several fields, pass the fieldId: ${list(matches)}`);
  let fixed = false;
  walk(canonical.layout, (node) => { if ((node.id === field || node.name === field || node.label === field) && node.options?.length) fixed = true; });
  if (fixed) throw new Error(`Field "${field}" has a fixed option list from its template; a terminology would replace that selection. Nothing was changed.`);
  throw new Error(`No text field "${field}" in this form. Bindable fields: ${list(available)}`);
}

/** Sets or replaces one terminology on a field, keeping others already bound to it. */
export function bindTerminology(node: Json, terminology: Json, requireCode?: boolean): void {
  const current = node.codeMappings?.enabled ? node.codeMappings : undefined;
  const others = (current?.terminologies || []).filter((entry: Json) => entry.id && entry.id !== terminology.id);
  node.codeMappings = {
    allowMultiple: true, ...current, enabled: true, terminologies: [...others, terminology],
    ...(requireCode === undefined ? {} : { requireMapping: requireCode }),
  };
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  return search.toString();
};

export function registerTerminologyTools(server: McpServer, api: FormbuilderApiClient): void {
  const resolveProvider = async (id?: string): Promise<Provider> => {
    const providers = await api.get<Provider[]>('/api/terminology/providers');
    if (!providers.length) throw new Error('No terminology server is connected to onEHR (no terminology plugin is active).');
    const provider = id ? providers.find((candidate) => candidate.id === id) : providers[0];
    if (!provider) throw new Error(`Unknown terminology provider "${id}". Available: ${providers.map((candidate) => candidate.id).join(', ')}`);
    return provider;
  };

  /** Drafts and retired versions of terminologies authored in onEHR; the generic binding search does not tell them apart. */
  const unpublished = async (provider: Provider): Promise<CustomTerminology[]> => {
    if (!provider.capabilities.includes('manage')) return [];
    return (await api.get<CustomTerminology[]>(`/api/terminology/manage/terminologies?${query({ provider: provider.id })}`)).filter((entry) => entry.status !== 'published');
  };
  const same = (left: Binding, right: Binding) => left.bindingId === right.bindingId && left.bindingVersion === right.bindingVersion;
  const searchBindings = (provider: Provider, text?: string) => api.get<Binding[]>(`/api/terminology/bindings?${query({ provider: provider.id, query: text })}`);

  server.registerTool('list_terminologies', {
    title: 'List terminologies that can be bound to fields',
    description: 'Lists published terminologies (value sets) on the connected terminology server: bindingId, bindingVersion, label, namespace. Pass query to filter by name; without it at most 20 per provider are returned. `notPublished` names drafts that cannot be bound yet. An empty list means the server has no terminologies - report that, never invent one.',
    inputSchema: { query: z.string().optional().describe('Part of the name, e.g. "ICD".'), provider: z.string().optional().describe('Provider id. Default: the first connected one.') },
  }, ({ query: text, provider: providerId }) => toResult(async () => {
    const provider = await resolveProvider(providerId);
    const hidden = await unpublished(provider);
    // The server's full-text search only matches whole words, and fails outright where HAPI runs without full-text indexing.
    let found = text ? await searchBindings(provider, text).catch(() => [] as Binding[]) : await searchBindings(provider);
    if (text && !found.length) found = (await searchBindings(provider)).filter((entry) => `${entry.label} ${entry.bindingId}`.toLowerCase().includes(text.toLowerCase()));
    return {
      provider: provider.id,
      terminologies: found.filter((entry) => !hidden.some((other) => same(entry, other))),
      notPublished: hidden.filter((entry) => entry.status === 'draft').map(({ label, bindingVersion }) => ({ label, bindingVersion })),
    };
  }));

  server.registerTool('search_terminology', {
    title: 'Search codes in a terminology',
    description: 'Searches codes by text in one terminology and returns code + display. Use it to check that a terminology really contains what a field needs before binding it. Pass bindingId (from list_terminologies) or namespace.',
    inputSchema: {
      query: z.string().min(1).describe('Search text, e.g. "Hypertonie".'),
      bindingId: z.string().optional(), bindingVersion: z.string().optional(),
      namespace: z.string().optional().describe('Code system URI, only if there is no bindingId.'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 10.'),
      provider: z.string().optional(),
    },
  }, ({ query: text, bindingId, bindingVersion, namespace, limit, provider: providerId }) => toResult(async () => {
    if (!bindingId && !namespace) throw new Error('Pass bindingId (from list_terminologies) or namespace.');
    const provider = await resolveProvider(providerId);
    const concepts = await api.get<Concept[]>(`/api/terminology/search?${query({ provider: provider.id, query: text, bindingId, bindingVersion, namespace, limit: limit ?? 10 })}`);
    return concepts.map(({ code, display, namespace: system, namespaceVersion }) => ({ code, display, namespace: system, version: namespaceVersion }));
  }));

  server.registerTool('bind_terminology_to_field', {
    title: 'Bind a terminology to a text field',
    description: 'Lets users pick a code from a terminology on ONE text field of a DRAFT form section. The field keeps its free text; the code is stored alongside. Other terminologies already on the field are kept. Field ids: describe_form -> codableFields. Terminology ids: list_terminologies.',
    inputSchema: {
      formId: z.string().describe('Id of a draft form section.'),
      field: z.string().describe('fieldId from describe_form (codableFields), or the exact label.'),
      bindingId: z.string().describe('bindingId from list_terminologies.'),
      bindingVersion: z.string().optional().describe('Default: the newest published version.'),
      label: z.string().optional().describe('Name shown to the user. Default: the terminology\'s own name.'),
      validation: z.enum(['required', 'best-effort', 'none']).optional().describe('How typed codes are checked against the server. Default "required".'),
      requireCode: z.boolean().optional().describe('true = text without a code is not accepted. Default false.'),
      provider: z.string().optional(),
    },
  }, ({ formId, field, bindingId, bindingVersion, label, validation, requireCode, provider: providerId }) => toResult(async () => {
    const provider = await resolveProvider(providerId);
    const hidden = await unpublished(provider);
    const wanted = (entry: Binding | null): entry is Binding => Boolean(entry) && entry!.bindingId === bindingId && (!bindingVersion || entry!.bindingVersion === bindingVersion);
    const direct = await api.get<Binding | null>(`/api/terminology/bindings/${encodeURIComponent(bindingId)}?${query({ provider: provider.id, bindingVersion })}`);
    const candidates = [direct, ...await searchBindings(provider)].filter(wanted);
    const published = candidates.filter((entry) => !hidden.some((other) => same(entry, other)))
      .sort((left, right) => String(right.bindingVersion || '').localeCompare(String(left.bindingVersion || ''), undefined, { numeric: true }))[0];
    if (!published) {
      throw new Error(candidates.length
        ? `Terminology "${candidates[0]!.label}" has no published version yet; publish it in onEHR first. Nothing was changed.`
        : `Terminology "${bindingId}"${bindingVersion ? ` version ${bindingVersion}` : ''} does not exist on ${provider.id}. Use list_terminologies. Nothing was changed.`);
    }

    const form = await api.get<Json>(`/api/forms/${encodeURIComponent(formId)}`);
    if (form.status !== 'draft') throw new Error(`${form.name} is ${form.status}; create_form_draft first and edit the draft`);
    const canonical = form.canonical_json as Json;
    const node = findCodableField(canonical, field);
    bindTerminology(node, {
      // Stored as terminology_id of every code picked here, so this must be the code system, not the value set.
      id: published.namespace || published.bindingId, label: label || published.label,
      providerId: provider.id, bindingId: published.bindingId,
      ...(published.bindingVersion ? { bindingVersion: published.bindingVersion } : {}),
      ...(published.namespace ? { namespace: published.namespace } : {}),
      validationPolicy: validation || 'required',
    }, requireCode);
    const saved = await api.put<Json>(`/api/forms/${encodeURIComponent(formId)}`, canonical);
    const persisted = codableFields(saved.canonical_json).find((candidate) => candidate.id === node.id);
    if (!persisted?.codeMappings?.enabled) throw new Error('The form was saved, but the terminology is missing in the saved version.');
    return { form: { id: saved.id, name: saved.name, status: saved.status }, field: describeCodableField(persisted), bound: persisted.codeMappings.terminologies.find((entry: Json) => entry.bindingId === published.bindingId) };
  }));
}
