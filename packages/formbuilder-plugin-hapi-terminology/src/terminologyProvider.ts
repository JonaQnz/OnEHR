/**
 * search/lookup/validate/discover against a HAPI FHIR JPA terminology
 * server - the FHIR operations ($expand, $lookup, ValueSet/CodeSystem
 * $validate-code) and their differing parameter/version semantics are
 * entirely contained here, per the "Terminologie-Server-Integration" plan's
 * section F. `manage.ts` (custom-terminology CRUD/lifecycle) is a sibling
 * module, wired together in `index.ts`.
 */
import { t } from 'plugin-api';
import type {
  TerminologyBindingSummary,
  TerminologyConcept,
  TerminologyLookupInput,
  TerminologySearchInput,
  TerminologyValidateInput,
  TerminologyValidationOutcome,
} from 'core';
import {
  FhirClient,
  HapiResponseError,
  HapiUnreachableError,
  paramBoolean,
  paramString,
  type FhirBundle,
  type FhirParameters,
  type FhirResource,
} from './fhirClient';

interface ExpansionContains {
  system: string;
  version?: string;
  code: string;
  display?: string;
  inactive?: boolean;
}
interface ValueSetExpansionResource extends FhirResource {
  expansion?: { total?: number; contains?: ExpansionContains[] };
}

export function conceptFromExpansion(entry: ExpansionContains): TerminologyConcept {
  return {
    namespace: entry.system,
    namespaceVersion: entry.version,
    code: entry.code,
    display: entry.display,
    active: entry.inactive === true ? false : undefined,
  };
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

type StoredValueSet = FhirResource & { compose?: { include?: Array<Record<string, unknown> & { system?: string; version?: string; concept?: Array<{ code: string; display?: string }> }>; exclude?: unknown[] } };
interface StoredConcept { code: string; display?: string; property?: Array<{ code: string; valueBoolean?: boolean }>; concept?: StoredConcept[] }
type StoredCodeSystem = FhirResource & { concept?: StoredConcept[] };

/** Value sets the server derives itself; they exist without being stored. */
const isImplicit = (bindingId: string) => /\?fhir_vs|^http:\/\/loinc\.org\/vs/.test(bindingId);

/**
 * The stored version of a ValueSet or CodeSystem: the given one, else the
 * newest published one. HAPI remembers for minutes that a URL was unknown and
 * which version it stood for. Every operation therefore names a version that
 * was looked up before, so that an uploaded terminology works at once.
 */
export async function findStored<T extends FhirResource>(client: FhirClient, type: 'ValueSet' | 'CodeSystem', url: string, version?: string): Promise<T | undefined> {
  const params = new URLSearchParams({ url, ...(version ? { version } : {}), _count: '100' });
  if (type === 'CodeSystem') params.set('_elements', 'url,version,status');
  const response = await client.get<FhirBundle<T>>(`/${type}?${params.toString()}`);
  if (response.status >= 400) throw new HapiResponseError(`${type} lookup failed with status ${response.status}`, response.status, response.body);
  const all = (response.body.entry || []).map((entry) => entry.resource);
  const active = all.filter((resource) => resource.status === 'active');
  return (active.length ? active : all).sort((a, b) => (b.version || '').localeCompare(a.version || '', undefined, { numeric: true }))[0];
}

export class TerminologyMissingError extends Error {
  readonly code = 'terminology-missing';
  readonly status = 404;
  constructor() { super(t('Diese Terminologie ist auf dem Terminologieserver noch nicht vorhanden.')); this.name = 'TerminologyMissingError'; }
}

const loadedCodeSystems = new Map<string, TerminologyConcept[]>();

/** The codes of a code system stored with its concepts. A SNOMED CT loaded
 * with HAPI's own tool has none; it is searched by the server. */
async function conceptsOf(client: FhirClient, namespace: string, version?: string): Promise<TerminologyConcept[]> {
  const stored = await findStored<StoredCodeSystem>(client, 'CodeSystem', namespace, version);
  if (!stored?.id) return [];
  const key = `${client.baseUrl}|${stored.id}|${stored.meta?.versionId}`;
  let concepts = loadedCodeSystems.get(key);
  if (!concepts || !stored.meta?.versionId) {
    const response = await client.get<StoredCodeSystem>(`/CodeSystem/${encode(stored.id)}`);
    if (response.status >= 400) throw new HapiResponseError(`CodeSystem read failed with status ${response.status}`, response.status, response.body);
    concepts = [];
    const visit = (list: StoredConcept[]) => {
      for (const { code, display, property, concept } of list) {
        const inactive = property?.some((entry) => entry.code === 'inactive' && entry.valueBoolean === true);
        concepts!.push({ namespace, namespaceVersion: stored.version, code, display, active: inactive ? false : undefined });
        if (concept) visit(concept);
      }
    };
    visit(response.body.concept || []);
    if (loadedCodeSystems.size >= 5) loadedCodeSystems.delete(loadedCodeSystems.keys().next().value!);
    loadedCodeSystems.set(key, concepts);
  }
  return concepts;
}

/** The codes of a value set that stands for a whole stored code system or lists
 * its codes itself; empty for one that only the server can work out (filters). */
async function conceptsOfValueSet(client: FhirClient, stored: StoredValueSet): Promise<TerminologyConcept[]> {
  const includes = stored.compose?.include || [];
  if (stored.compose?.exclude?.length || !includes.length) return [];
  const only = (include: Record<string, unknown>, ...allowed: string[]) => Object.keys(include).every((key) => allowed.includes(key));
  if (includes.every((include) => include.system && include.concept?.length && only(include, 'system', 'version', 'concept'))) {
    return includes.flatMap((include) => include.concept!.map(({ code, display }) => ({ namespace: include.system!, namespaceVersion: include.version, code, display })));
  }
  const [include] = includes;
  return includes.length === 1 && include!.system && only(include!, 'system', 'version') ? conceptsOf(client, include!.system, include!.version) : [];
}

/** Codes starting with the query first, then texts containing all its words.
 * HAPI's own filter finds neither codes nor words in another order. */
export function matchConcepts(concepts: TerminologyConcept[], query: string, limit: number, activeOnly: boolean): TerminologyConcept[] {
  const plain = (value: string) => value.toLocaleLowerCase('de');
  const words = plain(query).split(/\s+/).filter(Boolean);
  const offered = activeOnly ? concepts.filter((concept) => concept.active !== false) : concepts;
  if (!words.length) return offered.slice(0, limit);
  const byCode = words.length === 1 ? offered.filter((concept) => plain(concept.code).startsWith(words[0]!)) : [];
  const byText = offered.filter((concept) => !byCode.includes(concept) && words.every((word) => plain(concept.display || '').includes(word)));
  return [...byCode, ...byText].slice(0, limit);
}

export async function search(client: FhirClient, input: TerminologySearchInput): Promise<TerminologyConcept[]> {
  const count = input.limit && input.limit > 0 ? Math.min(input.limit, 100) : 20;
  const activeOnly = input.activeOnly !== false;
  let response;
  if (input.bindingId) {
    const params = new URLSearchParams();
    let path = '/ValueSet/$expand';
    if (isImplicit(input.bindingId)) {
      params.set('url', input.bindingId);
      if (input.bindingVersion) params.set('valueSetVersion', input.bindingVersion);
    } else {
      const stored = await findStored<StoredValueSet>(client, 'ValueSet', input.bindingId, input.bindingVersion);
      if (!stored) throw new TerminologyMissingError();
      const concepts = await conceptsOfValueSet(client, stored);
      if (concepts.length) return matchConcepts(concepts, input.query, count, activeOnly);
      path = `/ValueSet/${encode(stored.id!)}/$expand`;
    }
    if (input.query) params.set('filter', input.query);
    params.set('count', String(count));
    params.set('activeOnly', String(activeOnly));
    response = await client.get<ValueSetExpansionResource>(`${path}?${params.toString()}`);
  } else if (input.namespace) {
    const concepts = await conceptsOf(client, input.namespace, input.namespaceVersion);
    if (concepts.length) return matchConcepts(concepts, input.query, count, activeOnly);
    // No curated binding known - build an ad-hoc ValueSet inline (this is
    // the one case FHIR genuinely requires a POST body for: there is no
    // GET-only way to expand "everything in this CodeSystem").
    const body = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'valueSet', resource: { resourceType: 'ValueSet', status: 'active', compose: { include: [{ system: input.namespace, ...(input.namespaceVersion ? { version: input.namespaceVersion } : {}) }] } } },
        { name: 'filter', valueString: input.query },
        { name: 'count', valueInteger: count },
        { name: 'activeOnly', valueBoolean: activeOnly },
      ],
    };
    response = await client.post<ValueSetExpansionResource>('/ValueSet/$expand', body);
  } else {
    return [];
  }
  if (response.status >= 400) throw new HapiResponseError(`$expand failed with status ${response.status}`, response.status, response.body);
  return (response.body.expansion?.contains || []).map(conceptFromExpansion);
}

export async function lookup(client: FhirClient, input: TerminologyLookupInput): Promise<TerminologyConcept | undefined> {
  const params = new URLSearchParams();
  params.set('system', input.namespace);
  params.set('code', input.code);
  if (input.namespaceVersion) params.set('version', input.namespaceVersion);
  const response = await client.get<FhirParameters>(`/CodeSystem/$lookup?${params.toString()}`);
  if (response.status === 404) return undefined;
  if (response.status >= 400) throw new HapiResponseError(`$lookup failed with status ${response.status}`, response.status, response.body);
  const display = paramString(response.body, 'display');
  const definition = paramString(response.body, 'definition') || paramString(response.body, 'designation');
  return { namespace: input.namespace, namespaceVersion: input.namespaceVersion, code: input.code, display, definition };
}

/**
 * `$validate-code` returns HTTP 200 with `result: false` for the ordinary
 * "this code doesn't exist" case - that is NOT an HTTP error, and must not
 * be treated as one. Its accompanying `message`/`issues` text is the only
 * signal available to tell an outright-invalid code apart from "the
 * namespace/binding/version itself is unknown" - a best-effort classifier,
 * intentionally conservative (defaults to the common case, `invalid-code`,
 * for any message it doesn't recognize).
 */
export function classifyFailureMessage(message: string | undefined): TerminologyValidationOutcome {
  const text = (message || '').toLowerCase();
  if (/unknown code ?system|code ?system is unknown|unrecognized code ?system|no code ?system/.test(text)) return { status: 'unknown-namespace' };
  if (/unable to find value ?set|unknown (or unusable )?value ?set|no value ?set/.test(text)) return { status: 'unknown-binding' };
  if (/unknown version|no such version|version .* not found/.test(text)) return { status: 'unknown-version' };
  return { status: 'invalid-code' };
}

export async function validate(client: FhirClient, input: TerminologyValidateInput): Promise<TerminologyValidationOutcome> {
  try {
    let response;
    if (input.bindingId) {
      const params = new URLSearchParams();
      let version = input.bindingVersion;
      if (!isImplicit(input.bindingId)) {
        const stored = await findStored(client, 'ValueSet', input.bindingId, input.bindingVersion);
        if (!stored) return { status: 'unknown-binding' };
        // What the search offers is valid. HAPI itself can't be asked for the
        // lists made here: it finds no value set by urn and version together.
        const concepts = await conceptsOfValueSet(client, stored);
        if (concepts.length) {
          const concept = concepts.find((entry) => entry.code === input.code && (!input.namespace || entry.namespace === input.namespace));
          return concept ? { status: 'valid', concept } : { status: 'invalid-code' };
        }
        version = stored.version;
      }
      params.set('url', input.bindingId);
      if (version) params.set('valueSetVersion', version);
      params.set('code', input.code);
      if (input.namespace) params.set('system', input.namespace);
      response = await client.get<FhirParameters>(`/ValueSet/$validate-code?${params.toString()}`);
    } else if (input.namespace) {
      const params = new URLSearchParams();
      const version = (await findStored(client, 'CodeSystem', input.namespace, input.namespaceVersion))?.version;
      // Without a version the server may still know the system by itself (UCUM, HL7).
      if (!version && input.namespaceVersion) return { status: 'unknown-version' };
      params.set('url', input.namespace);
      if (version) params.set('version', version);
      params.set('code', input.code);
      response = await client.get<FhirParameters>(`/CodeSystem/$validate-code?${params.toString()}`);
    } else {
      return { status: 'provider-error', message: 'Neither a namespace nor a binding was configured for this field' };
    }
    if (response.status >= 400) {
      const outcomeMessage = extractOperationOutcomeMessage(response.body) || `HTTP ${response.status}`;
      return classifyFailureMessage(outcomeMessage);
    }
    const result = paramBoolean(response.body, 'result');
    const message = paramString(response.body, 'message');
    if (result === true) {
      const display = paramString(response.body, 'display');
      return { status: 'valid', concept: { namespace: input.namespace || input.bindingId || '', namespaceVersion: input.namespaceVersion, code: input.code, display } };
    }
    return classifyFailureMessage(message);
  } catch (error) {
    if (error instanceof HapiUnreachableError) return { status: 'unreachable', message: error.message };
    if (error instanceof HapiResponseError) return classifyFailureMessage(extractOperationOutcomeMessage(error.body));
    return { status: 'provider-error', message: error instanceof Error ? error.message : String(error) };
  }
}

export function extractOperationOutcomeMessage(body: unknown): string | undefined {
  const outcome = body as { issue?: Array<{ diagnostics?: string; details?: { text?: string } }> } | undefined;
  const issue = outcome?.issue?.[0];
  return issue?.diagnostics || issue?.details?.text;
}

export function bindingSummaryFromValueSet(resource: FhirResource & { title?: string; name?: string }): TerminologyBindingSummary {
  const compose = (resource as { compose?: { include?: Array<{ system?: string }> } }).compose;
  return {
    bindingId: resource.url || resource.id || '',
    label: resource.title || resource.name || resource.id || resource.url || 'Unnamed',
    namespace: compose?.include?.[0]?.system,
    bindingVersion: resource.version,
  };
}

export async function searchBindings(client: FhirClient, query: string): Promise<TerminologyBindingSummary[]> {
  const params = new URLSearchParams();
  if (query) params.set('_content', query);
  params.set('_count', '20');
  const response = await client.get<FhirBundle>(`/ValueSet?${params.toString()}`);
  if (response.status >= 400) throw new HapiResponseError(`ValueSet search failed with status ${response.status}`, response.status, response.body);
  return (response.body.entry || []).map((entry) => bindingSummaryFromValueSet(entry.resource));
}

export async function getBinding(client: FhirClient, bindingId: string, bindingVersion?: string): Promise<TerminologyBindingSummary | undefined> {
  const resource = await findStored(client, 'ValueSet', bindingId, bindingVersion);
  return resource ? bindingSummaryFromValueSet(resource) : undefined;
}

export { encode };
