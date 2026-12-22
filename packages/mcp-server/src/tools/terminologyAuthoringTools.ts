import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FormbuilderApiClient } from '../apiClient.js';
import { toResult } from '../toolResult.js';

/**
 * Authoring the project's OWN value lists on the connected terminology server
 * (the same backend routes as the admin UI's terminology page): create a draft
 * with its codes, change it, publish it. Every list gets its own code system,
 * so this can never stand in for ICD-10, SNOMED CT or LOINC.
 *
 * Deliberately narrower than the API, both confirmed against HAPI 8.8.0:
 * - No removing codes and no second version: HAPI's search index is shared by
 *   all versions, so a removed code stays selectable and fields bound to
 *   version 1 are offered version 2's codes. A changed list gets a new id.
 * - No "urn:" lists: HAPI does not find a value set by urn AND version, which
 *   is exactly what a bound field asks for - every search and check fails.
 */

type Provider = { id: string; capabilities: string[] };
type Summary = { terminologyId: string; bindingId: string; bindingVersion?: string; label: string; namespace?: string; status: string; conceptCount: number; revision: string };
type Concept = { code: string; display?: string; definition?: string };

const conceptSchema = z.object({
  code: z.string().trim().min(1).describe('Stable code, stored in the clinical record.'),
  display: z.string().trim().min(1).describe('German text shown to the user.'),
  definition: z.string().optional(),
});

/** Same normalisation as the terminology plugin, so the prefix check sees the id that is really stored. */
const slugify = (id: string) => id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Refuses ids outside the agent's own prefix ("ai-test" allows "ai-test" and "ai-test-..."). */
export function assertTerminologyPrefix(id: string, prefix: string | undefined): void {
  if (!prefix) return;
  const allowed = slugify(prefix);
  const slug = slugify(id);
  if (slug !== allowed && !slug.startsWith(`${allowed}-`)) {
    throw new Error(`Nothing was saved: this agent may only create, change or publish terminologies whose id starts with "${allowed}-", not "${id}".`);
  }
}

function assertUniqueCodes(concepts: Concept[]): void {
  const seen = new Set<string>();
  for (const { code } of concepts) {
    if (seen.has(code)) throw new Error(`Code "${code}" is listed twice. Nothing was saved.`);
    seen.add(code);
  }
}

export function registerTerminologyAuthoringTools(server: McpServer, api: FormbuilderApiClient, idPrefix = process.env.FORMBUILDER_MCP_TERMINOLOGY_PREFIX?.trim() || undefined): void {
  const resolveProvider = async (id?: string): Promise<string> => {
    const providers = await api.get<Provider[]>('/api/terminology/providers');
    const provider = providers.find((entry) => entry.capabilities.includes('manage') && (!id || entry.id === id));
    if (!provider) throw new Error(id ? `Terminology provider "${id}" is unknown or read-only.` : 'No terminology server that accepts own terminologies is connected to onEHR.');
    return provider.id;
  };
  const path = (provider: string, id?: string, action?: string) =>
    `/api/terminology/manage/terminologies${id ? `/${encodeURIComponent(id)}` : ''}${action ? `/${action}` : ''}?${new URLSearchParams({ provider })}`;
  const find = async (provider: string, id: string): Promise<Summary> => {
    const found = (await api.get<Summary[]>(path(provider))).find((entry) => entry.terminologyId === slugify(id));
    if (!found) throw new Error(`Own terminology "${id}" does not exist. Use create_terminology first.`);
    return found;
  };

  const assertUsable = ({ terminologyId, bindingId }: Summary): void => {
    if (bindingId.startsWith('urn:')) throw new Error(`"${terminologyId}" cannot be used in forms: the terminology server has no web address for own terminologies yet, so bound fields would find no codes. Do not retry. An administrator must first set "Canonical-Base für eigene Terminologien" (an https:// address) in onEHR's plugin settings; then use a new id.`);
  };

  /** One request per code (that is all the API offers), chaining the revision; says what was stored if it breaks off. */
  const addConcepts = async (provider: string, start: Summary, concepts: Concept[]) => {
    let { revision } = start;
    let done = 0;
    try {
      for (const concept of concepts) {
        ({ revision } = await api.put<{ revision: string }>(path(provider, start.terminologyId, 'concepts'), { concept, expectedRevision: revision }));
        done += 1;
      }
    } catch (error) {
      throw new Error(`Only ${done} of ${concepts.length} codes were saved in "${start.terminologyId}" (still a draft): ${error instanceof Error ? error.message : String(error)}. Continue with update_terminology.`);
    }
    return describe(provider, start.terminologyId);
  };
  const describe = async (provider: string, id: string) => {
    const { revision: _revision, ...summary } = await find(provider, id);
    const concepts = await api.get<Concept[]>(path(provider, summary.terminologyId, 'concepts'));
    return { ...summary, concepts: concepts.map(({ code, display }) => ({ code, display })) };
  };

  server.registerTool('create_terminology', {
    title: 'Create an own value list (draft)',
    description: 'Creates a project-specific value list as a DRAFT on the terminology server. It gets its OWN code system: never use it to copy ICD-10, SNOMED CT, LOINC or another standard, and not for a field whose template requires a certain code system - EHRbase would reject or misread those codes. Codes and texts must come from the user or a source the user named; otherwise propose the list and ask first. Codes cannot be removed later, so check them first. Next: publish_terminology, then bind_terminology_to_field.',
    inputSchema: {
      id: z.string().min(1).describe('Permanent technical id, e.g. "ai-test-aufnahmegrund".'),
      label: z.string().min(1).describe('German name shown to users.'),
      concepts: z.array(conceptSchema).min(1).max(200),
      provider: z.string().optional().describe('Default: the first server that accepts own terminologies.'),
    },
  }, ({ id, label, concepts, provider: providerId }) => toResult(async () => {
    assertTerminologyPrefix(id, idPrefix);
    assertUniqueCodes(concepts);
    const provider = await resolveProvider(providerId);
    const created = await api.post<Summary>(path(provider), { id, label });
    assertUsable(created);
    return addConcepts(provider, created, concepts);
  }));

  server.registerTool('update_terminology', {
    title: 'Add or correct codes in a draft value list',
    description: 'Adds codes to an own value list that is still a DRAFT, or corrects their text (matched by code). Codes cannot be removed and published lists cannot be changed: create a new list with a new id instead and bind that.',
    inputSchema: {
      id: z.string().min(1),
      concepts: z.array(conceptSchema).min(1).max(200),
      provider: z.string().optional(),
    },
  }, ({ id, concepts, provider: providerId }) => toResult(async () => {
    assertTerminologyPrefix(id, idPrefix);
    assertUniqueCodes(concepts);
    const provider = await resolveProvider(providerId);
    const current = await find(provider, id);
    if (current.status !== 'draft') throw new Error(`"${id}" is ${current.status} and stays as it is. Create a new list with a new id. Nothing was changed.`);
    return addConcepts(provider, current, concepts);
  }));

  server.registerTool('publish_terminology', {
    title: 'Publish an own value list',
    description: 'Publishes the draft of an own value list so that it can be bound to fields. A published version cannot be changed or deleted. Only when the user asked for it or confirmed the codes.',
    inputSchema: { id: z.string().min(1), provider: z.string().optional() },
  }, ({ id, provider: providerId }) => toResult(async () => {
    assertTerminologyPrefix(id, idPrefix);
    const provider = await resolveProvider(providerId);
    const current = await find(provider, id);
    if (current.status !== 'draft') throw new Error(`"${id}" has no draft; version ${current.bindingVersion} is ${current.status}.`);
    assertUsable(current);
    if (!current.conceptCount) throw new Error(`"${id}" has no codes yet; nothing was published.`);
    await api.post(path(provider, current.terminologyId, 'publish'));
    return describe(provider, current.terminologyId);
  }));
}
