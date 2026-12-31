import { isDeepStrictEqual } from 'node:util';
import { checkedTree, documentTree } from './templateBindingService';
import { HttpError } from '../middleware/errorHandler';
import { errorOrigin, safeStatus } from '../middleware/diagnostics';
import axios, { type AxiosInstance } from 'axios';
import type {
  CanonicalForm,
  CompositionVersion,
  DocumentCandidate,
  FormDataProvider,
  FormDataProviderContext,
  FormDataProviderError,
  FormDataProviderForm,
  FormDataProviderLoadInput,
  FormDataProviderLoadResult,
  FormDataProviderSubmitInput,
  FormDataProviderSubmitResult,
  FormSessionValues,
  PartyReference,
  RuntimeValues,
} from 'core';
import { mapChangeType, mapLifecycleState, parseVersionNumber, summarizeRuntimeValues, t } from 'core';
import {
  applyFormChanges,
  buildCanonicalComposition,
  checkCompositionPreservation,
  CompositionMergeError,
  RuntimeValueError,
  fromOpenEhrFlatComposition,
  toOpenEhrFlatComposition,
} from 'openehr-engine';
import { getConfig } from './configService';
import { getEhrbaseRequestConfig } from './ehrbaseConnectionPlugins';
import { getRemoteWebTemplate } from './ehrbaseService';
import { logIntegrationCall } from './integrationCallLogService';

type ProviderHttp = Pick<AxiosInstance, 'get' | 'post' | 'put' | 'delete'>;
type ProviderConfig = ReturnType<typeof getConfig>;
type ProviderResponse = { data: any; headers?: Record<string, any>; status?: number };

export interface LatestCompositionContext {
  ehrId: string;
  templateId: string;
  reference?: string;
  flat: Record<string, unknown>;
  loadedAt: string;
}

/** openEHR `ORIGINAL_VERSION.lifecycle_state` values this app actively sets. */
export type DesiredLifecycleState = 'incomplete' | 'complete';

/** openEHR `AUDIT_DETAILS.change_type` values this app actively sets. */
export type DesiredChangeType = 'creation' | 'modification' | 'amendment';

export interface CommitWithLifecycleInput extends FormDataProviderSubmitInput {
  desiredLifecycleState: DesiredLifecycleState;
  desiredChangeType?: DesiredChangeType;
  changeDescription?: string;
}

export interface CommitWithLifecycleResult extends FormDataProviderSubmitResult {
  lifecycleState: DesiredLifecycleState;
  /** Whether the CDR was verified (by reading the version back) to have
   * actually applied lifecycleState - never assumed from a lack of error. */
  lifecycleConfirmed: boolean;
  changeType?: DesiredChangeType;
  /** Same verification, for changeType. `true` when no changeType was
   * requested (nothing to confirm). */
  changeTypeConfirmed: boolean;
}

export interface WithdrawInput {
  context: FormDataProviderContext;
  reference: string;
  reason?: string;
}

export interface WithdrawResult {
  versionUid: string;
}

/**
 * One Composition to commit as part of a single Contribution - Epic 4. Note
 * `data` is already-built canonical (nested RM JSON) Composition content;
 * this connector is purely the CDR transport, not a second serializer - see
 * `buildCanonicalComposition` (openehr-engine) for how callers build it.
 */
export interface ContributionOperation {
  /** The caller's own index into its operation list - carried through to
   * the result rather than ever assumed from response array order (see
   * commitContribution's correlation logic). */
  operationIndex: number;
  /** Stable transaction-operation UUID, available again during readback. */
  correlationId?: string;
  data: Record<string, unknown>;
  /** UUID the new document is stored under, so that repeating a creation can
   * never store a second one. Ignored for an existing document. */
  documentId?: string;
  /** Full `{uid}::{system}::N` of the version this modifies/amends - absent
   * for a creation. */
  precedingVersionUid?: string;
  desiredChangeType: DesiredChangeType;
  changeDescription?: string;
}

export interface ContributionCommitInput {
  context: FormDataProviderContext;
  operations: ContributionOperation[];
  /** UUID the Contribution is stored under. The CDR accepts it once, and it
   * answers later whether a commit without a response arrived. */
  contributionId?: string;
  /** The overall clinical transaction's own description (e.g. "Stationäre
   * Entlassung"), distinct from each operation's own changeDescription. */
  transactionDescription?: string;
}

export interface ContributionCommitResult {
  contributionUid: string;
  versions: Array<{ operationIndex: number; versionUid: string }>;
}

/** Result of the POST-only step: the Contribution UID the CDR confirmed,
 * plus the EHR it was posted to so the separate readback needs no second
 * patient/EHR resolution. */
export interface ContributionPostResult {
  contributionUid: string;
  ehrId: string;
}

export interface ContributionVersionSummary {
  versionUid: string;
  compositionUid: string;
}

export interface ContributionDetails {
  contributionUid: string;
  committedAt?: string;
  committer?: PartyReference;
  description?: string;
  versions: ContributionVersionSummary[];
}

interface CompositionWrite {
  result: FormDataProviderSubmitResult;
  ehrId: string;
  templateId: string;
  fullVersionUid?: string;
}

export class EhrbaseProviderError extends Error implements FormDataProviderError {
  public readonly status?: number;
  public readonly code: string;

  constructor(message: string, code = 'EHRBASE_REQUEST_FAILED', status?: number, public readonly candidates?: DocumentCandidate[]) {
    super(message);
    this.name = 'EhrbaseProviderError';
    this.code = code;
    this.status = status;
  }
}

function baseUrl(config: ProviderConfig): string {
  if (!config.ehrbaseUrl) throw new EhrbaseProviderError('EHRbase URL is not configured', 'EHRBASE_NOT_CONFIGURED', 503);
  return config.ehrbaseUrl.replace(/\/$/, '');
}

function templateId(form: FormDataProviderForm): string {
  const id = form.definition.sourceTemplates?.[0]?.id;
  if (!id) throw new EhrbaseProviderError(t('Das Formular ist mit keinem openEHR-Template verbunden und lässt sich deshalb nicht als Dokument speichern.'), 'FORM_TEMPLATE_REQUIRED', 422);
  return id;
}

function requiresWebTemplateMapping(definition: CanonicalForm): boolean {
  if (definition.sourceTemplates[0]?.treeFingerprint) return true;
  const needsTemplate = (binding: { path?: string; flatPath?: string; rmType?: string } | undefined): boolean =>
    Boolean(binding?.rmType === 'DV_PROPORTION' || (binding?.path && !binding.flatPath));
  if (Object.values(definition.bindings).some(entry => needsTemplate(entry.openehr))) return true;
  const walk = (node: CanonicalForm['layout']): boolean => {
    const binding = node.binding as (typeof node.binding & { openehr?: NonNullable<typeof node.binding> });
    return needsTemplate(binding?.openehr ?? binding) || Boolean(node.children?.some(walk));
  };
  return walk(definition.layout);
}

function encodeComposition<T>(serialize: () => T): T {
  try {
    return serialize();
  } catch (error) {
    if (error instanceof RuntimeValueError) throw new EhrbaseProviderError(error.message, 'INVALID_OPEN_EHR_VALUE', 422);
    throw error;
  }
}

/**
 * codeMappings.enabled fields (core.CodeMappingConfig - free text tagged
 * with an external terminology code, e.g. an ICD-10-GM-coded diagnosis
 * name) write DV_TEXT/DV_CODED_TEXT.mappings (TERM_MAPPING). Confirmed live
 * against EHRbase (2026-09-01): TERM_MAPPING has no representation in the
 * FLAT format at all - it's a plain RM attribute, not archetype-constrained,
 * so it never appears in EHRbase's own WebTemplate-driven FLAT mapper (its
 * own generated FLAT *example* for a template with such a field omits
 * `mappings` entirely). A FLAT POST/PUT carrying any `path/mappings/N|...`
 * key is rejected wholesale ("Could not consume Parts"), for every field in
 * the composition, not just the mapped one. commitComposition's submit path
 * (not draft/autosave - see its own comment) routes such a form through
 * commitContribution's canonical (nested RM) JSON path instead, which this
 * CDR does accept for `mappings` (confirmed against a real production
 * Composition - see canonicalComposition.ts's buildLeafDvValue). */
export function hasCodeMappings(definition: CanonicalForm): boolean {
  let found = false;
  const walk = (node: CanonicalForm['layout']): void => {
    if ((node as unknown as { codeMappings?: { enabled?: boolean } }).codeMappings?.enabled) found = true;
    node.children?.forEach(walk);
  };
  walk(definition.layout);
  return found;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function extractEhrId(payload: any): string | undefined {
  const direct = text(payload?.ehr_id?.value) || text(payload?.ehr_id) || text(payload?.ehrId);
  if (direct) return direct;
  const first = Array.isArray(payload?.ehrs) ? payload.ehrs[0] : Array.isArray(payload) ? payload[0] : undefined;
  return text(first?.ehr_id?.value) || text(first?.ehr_id) || text(first?.ehrId);
}

/**
 * Extracts a display name/id from an openEHR PARTY_PROXY (PARTY_IDENTIFIED
 * usually has `name`; PARTY_SELF/others may only have an external_ref id).
 * Never throws on an unexpected shape - a missing committer/composer is a
 * normal, displayable "unknown", not an error.
 */
function partyName(party: any): PartyReference | undefined {
  if (!party || typeof party !== 'object') return undefined;
  const name = text(party.name);
  const id = text(party.external_ref?.id?.value) || text(party.externalRef?.id?.value) || text(party.identifiers?.[0]?.id);
  if (!name && !id) return undefined;
  return { ...(name ? { name } : {}), ...(id ? { id } : {}) };
}

function referenceFrom(response: ProviderResponse): string | undefined {
  const headers = response.headers || {};
  // The `etag` header carries the full `{uid}::{system}::{version}` form
  // reliably; `location` only ever contains the base (unversioned)
  // composition uid on this CDR (confirmed live) - preferring etag here
  // means every caller of referenceFrom() gets a directly `If-Match`/GET-able
  // version uid without needing a fallback AQL lookup.
  const etag = text(headers.etag) || text(headers.ETag);
  if (etag) return etag.replace(/^"|"$/g, '');
  return text(headers.location) || text(headers.Location) || text(response.data?.uid?.value) || text(response.data?.uid);
}

/** `{uid}::{system}::N` -> `{uid}::{system}::N+1`. Used only where a CDR's
 * own response can't be trusted to report the version it just created (see
 * withdraw()) - openEHR version numbers are guaranteed sequential per
 * committing system for a given versioned object, so this is safe. */
function incrementVersionUid(versionUid: string): string | undefined {
  const match = versionUid.match(/^(.*::)(\d+)$/);
  if (!match) return undefined;
  return `${match[1]}${Number(match[2]) + 1}`;
}

/** More than this nobody compares; the newest are listed. */
const MAX_CANDIDATES = 20;

function versionUidFromReference(reference: unknown): string | undefined {
  const value = text(reference);
  if (!value) return undefined;
  const match = value.match(/([0-9a-f-]{36}::[^/\s]+::\d+)/i) || value.match(/([^/]+::[^/]+::\d+)$/);
  return match?.[1];
}

// Same best-effort code mapping buildAuditHeaders() already uses (creation
// confirmed against the openEHR Terminology audit change type group;
// amendment/modification inferred) - one mapping, reused here rather than
// re-derived, since Contribution commit_audit needs exactly the same codes.
function changeTypeCode(changeType: DesiredChangeType | 'creation' | 'modification' | 'amendment'): string {
  return changeType === 'amendment' ? '250' : changeType === 'modification' ? '251' : '249';
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** How a CDR says that a version is outdated or an ID already taken. For a
 * taken ID EHRbase 2.30.0 answers 412 and 2.38.0 answers 409; both answer 409
 * when an outdated version is to be withdrawn. */
function isConflictStatus(status: unknown): boolean {
  return status === 409 || status === 412;
}

/** The CDR refused the write: its base version is outdated, or the document
 * already exists. Errors of our own have a 409 too, so the code decides. */
function isStaleWrite(error: unknown): boolean {
  return error instanceof EhrbaseProviderError
    && ((error.code === 'EHRBASE_REQUEST_FAILED' && isConflictStatus(error.status)) || error.code === 'COMPOSITION_VERSION_CONFLICT' || error.code === 'CONTRIBUTION_VERSION_CONFLICT');
}

/** No usable answer: the document may have been stored nevertheless. */
function isUnclearWrite(error: unknown): boolean {
  return error instanceof EhrbaseProviderError
    && (error.status === undefined || error.status === 408 || error.status >= 500 || error.code === 'CONTRIBUTION_READBACK_FAILED');
}

function notPreservable(error: Error): never {
  throw new EhrbaseProviderError(t('{message} Es wurde nichts gespeichert.', { message: error.message }), 'COMPOSITION_NOT_PRESERVABLE', 409);
}

function assertTemplate(document: Record<string, any>, form: FormDataProviderForm): void {
  const found = text(document.archetype_details?.template_id?.value);
  if (found === templateId(form)) return;
  throw new EhrbaseProviderError(t('Dieses Dokument gehört zu einer anderen Vorlage ({found}) als das Formular ({templateId}).', { found: found || t('unbekannt'), templateId: templateId(form) }), 'COMPOSITION_TEMPLATE_MISMATCH', 409);
}

function correlationFailure(): never {
  throw new EhrbaseProviderError('Contribution versions cannot be uniquely assigned to the prepared forms', 'CONTRIBUTION_CORRELATION_FAILED', 502);
}

// The CDR may reorder results. Existing compositions carry a known UID.
// For several new documents, record an opaque operation ID in each version's
// audit description. Never append technical data to the clinical content.
function creationMarker(op: ContributionOperation): string {
  if (!op.correlationId) return correlationFailure();
  return '[OnEHR:' + op.correlationId + ']';
}

async function correlateContributionVersions(
  operations: ContributionOperation[], versions: ContributionVersionSummary[],
  readDescription: (version: ContributionVersionSummary) => Promise<string | undefined>,
): Promise<ContributionCommitResult['versions']> {
  const remaining = new Map(versions.map(version => [version.compositionUid, version]));
  if (remaining.size !== versions.length || versions.length !== operations.length) return correlationFailure();
  const matched: ContributionCommitResult['versions'] = [];
  for (const op of operations) {
    if (!op.precedingVersionUid) continue;
    const uid = op.precedingVersionUid.split('::')[0];
    const version = remaining.get(uid);
    if (!version || version.versionUid === op.precedingVersionUid) return correlationFailure();
    matched.push({ operationIndex: op.operationIndex, versionUid: version.versionUid });
    remaining.delete(uid);
  }
  const creations = operations.filter(op => !op.precedingVersionUid);
  for (const version of remaining.values()) {
    const description = creations.length > 1 ? await readDescription(version) : undefined;
    const candidates = creations.length === 1 ? creations
      : creations.filter(op => description?.endsWith(creationMarker(op)));
    if (candidates.length !== 1 || matched.some(item => item.operationIndex === candidates[0].operationIndex)) return correlationFailure();
    matched.push({ operationIndex: candidates[0].operationIndex, versionUid: version.versionUid });
  }
  return matched.sort((a, b) => a.operationIndex - b.operationIndex);
}

function latestComposition(data: any): Record<string, any> | undefined {
  if (Array.isArray(data)) return data[data.length - 1];
  if (Array.isArray(data?.compositions)) return data.compositions[data.compositions.length - 1];
  if (data?.composition && typeof data.composition === 'object') return data.composition;
  return data && typeof data === 'object' ? data : undefined;
}


// Per-connection (base URL) memory of whether the real openEHR audit/version
// headers (`openEHR-AUDIT_DETAILS`/`openEHR-VERSION`) actually take effect
// on that CDR. Populated by commitWithLifecycle()'s attempt-then-verify
// step, not assumed - a fresh connection is always attempted at least once.
// `false` means "seen to be ignored"; absent means "unknown, attempt it".
const lifecycleHeaderSupport = new Map<string, boolean>();

// The system ID of each connection's CDR; it is part of every version UID.
const systemIds = new Map<string, string>();

/** `canonical`: for writing canonical JSON rather than reading or writing FLAT. */
async function getWebTemplateTree(form: CanonicalForm, canonical = true): Promise<unknown> {
  const tplId = form.sourceTemplates[0].id;
  let wt;
  try {
    wt = await getRemoteWebTemplate(tplId);
  } catch (err: any) {
    if (err instanceof EhrbaseProviderError) throw err;
    console.warn('[EhrbaseDataProvider] WebTemplate request failed', JSON.stringify(errorOrigin(err)));
    const status = err.response?.status || 500;
    throw new EhrbaseProviderError(`Failed to fetch WebTemplate '${tplId}': ${err.message}`, 'TEMPLATE_NOT_FOUND', status);
  }
  try {
    return canonical ? await documentTree(form, wt) : checkedTree(form, wt);
  } catch (error) {
    if (error instanceof HttpError) throw new EhrbaseProviderError(error.message, error.details?.code || 'TEMPLATE_INVALID', error.status);
    throw error;
  }
}

export class EhrbaseDataProvider implements FormDataProvider {
  public readonly id = 'ehrbase';
  public readonly displayName = 'EHRbase';
  public readonly capabilities = ['load', 'submit', 'draft'] as const;

  private readonly http: ProviderHttp;
  private readonly configOverride?: ProviderConfig;

  constructor(options: { http?: ProviderHttp; config?: ProviderConfig } = {}) {
    this.http = options.http || axios;
    this.configOverride = options.config;
  }

  private get config(): ProviderConfig {
    return this.configOverride || getConfig();
  }

  private async connectionRequestConfig(): Promise<{ ehrbaseUrl: string; headers: Record<string, string>; auth?: { username: string; password: string } }> {
    if (!this.configOverride) return getEhrbaseRequestConfig();
    const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (this.configOverride.authMode === 'keycloak') {
      throw new EhrbaseProviderError('Keycloak test configuration requires an explicit connection plugin', 'EHRBASE_NOT_CONFIGURED', 503);
    }
    const auth = this.configOverride.ehrbaseUser && this.configOverride.ehrbasePass
      ? { username: this.configOverride.ehrbaseUser, password: this.configOverride.ehrbasePass } : undefined;
    return { ehrbaseUrl: baseUrl(this.configOverride), headers, ...(auth ? { auth } : {}) };
  }

  private async providerBaseUrl(): Promise<string> {
    return (await this.connectionRequestConfig()).ehrbaseUrl;
  }

  private async requestOptions(): Promise<Record<string, any>> {
    const { headers, auth } = await this.connectionRequestConfig();
    return { headers, ...(auth ? { auth } : {}) };
  }

  /**
   * Resolves a Composition target only when a mode needs existing clinical
   * data. The returned value is a version UID, suitable for both GET and
   * optimistic PUT (`If-Match`).
   */
  private async findLatestCompositionVersion(ehrId: string, templateId: string, ask = false): Promise<string | undefined> {
    // EHRbase requires the ORDER BY expression to be selected as well.
    // `context/start_time` expresses the clinical event time and is the
    // established fallback ordering for forms that have no explicit reference.
    const aql = `SELECT c/uid/value, c/context/start_time/value FROM EHR e [ehr_id/value='${ehrId}'] CONTAINS COMPOSITION c WHERE c/archetype_details/template_id/value='${templateId}' ORDER BY c/context/start_time/value DESC LIMIT 2`;
    const response = await this.http.post(`${await this.providerBaseUrl()}/query/aql`, { q: aql }, await this.requestOptions()) as ProviderResponse;
    const rows: unknown[][] = Array.isArray(response.data?.rows) ? response.data.rows : [];
    // A persistent Composition has no context, hence no start time. Two of
    // them cannot be ranked (EHRbase does not support ordering by commit
    // time either), and picking one would read or overwrite an arbitrary one.
    if (rows.length > 1 && (ask || rows.some((row) => !text(row?.[1])))) {
      throw new EhrbaseProviderError(t('Es gibt mehrere passende Dokumente. Bitte eines auswählen.'), 'COMPOSITION_AMBIGUOUS', 409);
    }
    return text(rows[0]?.[0]);
  }

  /** What a user needs to tell the matching documents apart. */
  private async listCandidates(ehrId: string, form: FormDataProviderForm, wtTree: unknown): Promise<DocumentCandidate[]> {
    const aql = `SELECT c/uid/value, c/context/start_time/value, c/composer/name FROM EHR e [ehr_id/value='${ehrId}'] CONTAINS COMPOSITION c WHERE c/archetype_details/template_id/value='${templateId(form)}' ORDER BY c/context/start_time/value DESC LIMIT ${MAX_CANDIDATES}`;
    const response = await this.http.post(`${await this.providerBaseUrl()}/query/aql`, { q: aql }, await this.requestOptions()) as ProviderResponse;
    const rows: unknown[][] = Array.isArray(response.data?.rows) ? response.data.rows : [];
    return Promise.all(rows.flatMap((row) => {
      const reference = text(row?.[0]);
      if (!reference) return [];
      const [time, author] = [text(row[1]), text(row[2])];
      // Best effort: an unreadable document can still be chosen by its date.
      return this.readComposition(ehrId, reference, 'FLAT').then((flat) => {
        const values = fromOpenEhrFlatComposition(form.definition, flat, wtTree) as RuntimeValues;
        return summarizeRuntimeValues(form.definition, values, form.definition.settings?.reuse?.summaryFieldIds);
      }, () => '').then((summary): DocumentCandidate => ({ reference, ...(summary ? { summary } : {}), ...(time ? { time } : {}), ...(author ? { author } : {}) }));
    }));
  }

  /**
   * Checks a reference that came from outside: the document must belong to
   * this patient's EHR and to the form's template. An edit continues with the
   * document's current version, everything else shows the version asked for.
   */
  private async resolveReference(ehrId: string, form: FormDataProviderForm, reference: string, latest: boolean): Promise<{ versionUid: string; author?: string }> {
    const uid = latest ? reference.split('::')[0]! : reference;
    const { data } = await this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(uid)}`, await this.requestOptions()) as ProviderResponse;
    const document = latestComposition(data);
    if (!document) throw new EhrbaseProviderError(t('Dieses Dokument wurde zurückgezogen.'), 'COMPOSITION_WITHDRAWN', 409);
    assertTemplate(document, form);
    return { versionUid: text(document.uid?.value) || reference, author: text(document.composer?.name) };
  }

  private async readComposition(ehrId: string, versionUid: string, format?: 'FLAT'): Promise<Record<string, any>> {
    try {
      const response = await this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(versionUid)}`, {
        ...(await this.requestOptions()),
        ...(format ? { params: { format } } : {}),
      }) as ProviderResponse;
      const composition = latestComposition(response.data);
      if (composition) return composition;
    } catch (error) {
      if ((error as any)?.response?.status === 404) {
        throw new EhrbaseProviderError(t('Das zu ändernde Dokument wurde im CDR nicht gefunden.'), 'COMPOSITION_NOT_FOUND_FOR_EDIT', 404);
      }
      return this.handleError(error);
    }
    throw new EhrbaseProviderError(t('Das zu ändernde Dokument konnte nicht gelesen werden. Es wurde nichts gespeichert.'), 'COMPOSITION_UNREADABLE', 502);
  }

  /**
   * The next version of an existing document: the complete original with only
   * the form's changes applied, so content the form does not know is kept.
   * Where a change cannot be placed, the document may be rebuilt from the form
   * instead, keeping its time - but only if that provably loses nothing.
   */
  private async applyEdit(ehrId: string, form: FormDataProviderSubmitInput['form'], versionUid: string, values: FormSessionValues, wtTree: unknown, composerName?: string): Promise<{ composition: Record<string, unknown>; original: Record<string, any> } | { rebuild: { time?: string }; problem: CompositionMergeError }> {
    const [flat, original] = await Promise.all([this.readComposition(ehrId, versionUid, 'FLAT'), this.readComposition(ehrId, versionUid)]);
    assertTemplate(original, form);
    try {
      return { composition: encodeComposition(() => applyFormChanges(form.definition, original, flat, values, wtTree, { composerName })), original };
    } catch (error) {
      if (!(error instanceof CompositionMergeError)) throw error;
      const { lostPaths, startTime } = checkCompositionPreservation(form.definition, flat, wtTree);
      if (error.problem === 'hidden' || lostPaths.length > 0) return notPreservable(error);
      return { rebuild: startTime ? { time: startTime } : {}, problem: error };
    }
  }

  /** The same for a caller that commits the Composition itself
   * (clinicalTransactionService's grouped Contribution). */
  public async buildEdit(context: FormDataProviderContext, form: FormDataProviderSubmitInput['form'], versionUid: string, values: FormSessionValues): Promise<Record<string, unknown>> {
    const wtTree = await getWebTemplateTree(form.definition);
    const edit = await this.applyEdit(await this.resolveEhrId(context), form, versionUid, values, wtTree, context.userId);
    if ('composition' in edit) return edit.composition;
    if (edit.problem.problem === 'unsupported') return notPreservable(edit.problem);
    return encodeComposition(() => buildCanonicalComposition(form.definition, values as unknown as RuntimeValues, wtTree, { composerName: context.userId, ...edit.rebuild }));
  }

  /** The version UID a new document gets when stored under this ID. */
  private async firstVersionUid(ehrId: string, documentId: string | undefined): Promise<string | undefined> {
    if (!documentId || !UUID.test(documentId)) return undefined;
    const url = await this.providerBaseUrl();
    let systemId = systemIds.get(url);
    if (!systemId) {
      const response = await this.http.get(`${url}/ehr/${encodeURIComponent(ehrId)}`, await this.requestOptions()).catch((error) => this.handleError(error)) as ProviderResponse;
      systemId = text(response.data?.system_id?.value);
      if (!systemId) return undefined;
      systemIds.set(url, systemId);
    }
    return `${documentId}::${systemId}::1`;
  }

  /** The first version of the document stored under this ID, if there is one. */
  public async findDocument(context: FormDataProviderContext, documentId: string): Promise<string | undefined> {
    const ehrId = await this.resolveEhrId(context);
    const versionUid = await this.firstVersionUid(ehrId, documentId);
    if (!versionUid) return undefined;
    return this.readComposition(ehrId, versionUid).then(() => versionUid, (error) => {
      if (error instanceof EhrbaseProviderError && error.status === 404) return undefined;
      throw error;
    });
  }

  /** The current version of a document and whether it holds exactly these
   * values, entered by this user. */
  private async compareWithStored(ehrId: string, input: FormDataProviderSubmitInput, uid: string): Promise<{ versionUid?: string; same: boolean }> {
    const edit = await this.applyEdit(ehrId, input.form, uid, input.values, await getWebTemplateTree(input.form.definition), input.context.userId);
    if (!('composition' in edit)) return { same: false };
    const { uid: storedUid, composer, ...stored } = edit.original;
    const { composer: author, ...wanted } = edit.composition as Record<string, any>;
    return { versionUid: text(storedUid?.value), same: composer?.name === author?.name && isDeepStrictEqual(stored, wanted) };
  }

  public async readDocument(context: FormDataProviderContext, versionUid: string): Promise<Record<string, unknown>> {
    return this.readComposition(await this.resolveEhrId(context), versionUid);
  }

  private async resolveEhrId(context: FormDataProviderContext): Promise<string> {
    const explicitEhrId = text(context.ehrId);
    if (explicitEhrId) {
      console.info('[EhrbaseDataProvider] Target EHR resolved', {
        source: 'patient-registry',
      });
      return explicitEhrId;
    }

    const rawId = text(context.patientId);
    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (rawId) {
      try {
        const response = await this.http.get(`${await this.providerBaseUrl()}/ehr`, {
          ...(await this.requestOptions()),
          params: {
            subject_id: rawId,
            subject_namespace: context.patientNamespace || this.config.ehrbaseSubjectNamespace || 'default',
          },
        }) as ProviderResponse;
        const ehrId = extractEhrId(response.data);
        if (ehrId) {
          console.info('[EhrbaseDataProvider] Target EHR resolved', {
            source: 'subject-reference',
          });
          return ehrId;
        }
      } catch (error: any) {
        if (error?.response?.status !== 404) throw error;
      }

      // An explicit EHR ID is still supported for standalone sessions, but only
      // after subject lookup did not resolve the value as a patient identifier.
      if (UUID_REGEX.test(rawId)) {
        try {
          await this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(rawId)}`, {
            ...(await this.requestOptions()),
          });
          console.info('[EhrbaseDataProvider] Target EHR resolved', {
            source: 'explicit-ehr-id',
          });
          return rawId;
        } catch (error: any) {
          if (error?.response?.status !== 404) throw error;
        }
      }
    }

    if (!rawId && this.config.defaultEhrId?.trim()) {
      const ehrId = this.config.defaultEhrId.trim();
      console.info('[EhrbaseDataProvider] Target EHR resolved', {
        source: 'default',
      });
      return ehrId;
    }
    throw new EhrbaseProviderError('EHRbase returned no EHR for this patient', 'PATIENT_EHR_NOT_FOUND', 404);
  }

  private handleError(error: unknown): never {
    if (error instanceof EhrbaseProviderError) throw error;
    const response = (error as any)?.response;
    const status = typeof response?.status === 'number' ? response.status : undefined;
    let detail = '';
    if (response?.data) {
      if (typeof response.data === 'string') {
        detail = `: ${response.data.slice(0, 300)}`;
      } else if (typeof response.data === 'object') {
        const msg = response.data.message || response.data.error || response.data.userMessage || (Array.isArray(response.data.errors) ? response.data.errors.join(', ') : undefined);
        detail = msg ? `: ${msg}` : `: ${JSON.stringify(response.data)}`;
      }
    } else if ((error as any)?.message) {
      detail = `: ${(error as any).message}`;
    }
    console.error('[EhrbaseDataProvider] Request failed', safeStatus(status));
    throw new EhrbaseProviderError(`EHRbase request failed${status ? ` (${status})` : ''}${detail}`, 'EHRBASE_REQUEST_FAILED', status || 502);
  }

  public async load(input: FormDataProviderLoadInput): Promise<FormDataProviderLoadResult> {
    let ehrId: string;
    try {
      ehrId = await this.resolveEhrId(input.context);
    } catch (error) {
      if (error instanceof EhrbaseProviderError) throw error;
      return this.handleError(error);
    }
    const id = templateId(input.form);

    const mode = input.context.mode;

    if (mode === 'create') {
      return { providerId: this.id, values: {}, metadata: { ehrId, templateId: id } };
    }

    const wtTree = requiresWebTemplateMapping(input.form.definition) ? await getWebTemplateTree(input.form.definition, false) : undefined;
    let response: ProviderResponse;
    const requested = versionUidFromReference(input.reference);
    let versionUid: string | undefined;
    let author: string | undefined;

    try {
      if (requested) {
        ({ versionUid, author } = await this.resolveReference(ehrId, input.form, requested, mode === 'edit'));
      } else {
        versionUid = await this.findLatestCompositionVersion(ehrId, id, input.onMultiple === 'ask').catch(async (error) => {
          if (!(error instanceof EhrbaseProviderError) || error.code !== 'COMPOSITION_AMBIGUOUS') throw error;
          throw new EhrbaseProviderError(error.message, error.code, error.status, await this.listCandidates(ehrId, input.form, wtTree));
        });
      }

      if (versionUid) {
        response = await this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(versionUid)}`, {
          ...(await this.requestOptions()),
          params: { format: 'FLAT' },
        }) as ProviderResponse;
      } else {
        // The query succeeded and found nothing: the only case that means
        // "no data yet" - a failed or dangling lookup never does.
        return { providerId: this.id, values: {}, metadata: { ehrId, templateId: id, noExistingData: true } };
      }
    } catch (error) {
      if ((error as any)?.response?.status === 404) {
        throw new EhrbaseProviderError(t('Das angeforderte Dokument wurde im CDR nicht gefunden.'), 'COMPOSITION_NOT_FOUND', 404);
      }
      return this.handleError(error);
    }
    const composition = latestComposition(response.data);
    return {
      providerId: this.id,
      values: composition ? fromOpenEhrFlatComposition(input.form.definition, composition, wtTree) : {},
      reference: mode !== 'prefill' && composition ? (versionUid || referenceFrom(response)) : undefined,
      metadata: {
        ehrId, templateId: id, ...(author ? { author } : {}),
        // The document moved on since the reference was handed out.
        ...(requested && versionUid !== requested ? { newerVersion: true } : {}),
      },
    };
  }

  /**
   * Loads the complete latest Flat Composition independently from form value
   * mapping. This is used as read-only script context on session start.
   */
  public async loadLatestCompositionContext(
    input: Pick<FormDataProviderLoadInput, 'context' | 'form'>,
  ): Promise<LatestCompositionContext | undefined> {
    try {
      const ehrId = await this.resolveEhrId(input.context);
      const id = templateId(input.form);
      const versionUid = await this.findLatestCompositionVersion(ehrId, id).catch((error) => {
        // Optional script context: no answer is better than a guessed one.
        if (error instanceof EhrbaseProviderError && error.code === 'COMPOSITION_AMBIGUOUS') return undefined;
        throw error;
      });
      if (!versionUid) return undefined;
      const response = await this.http.get(
        `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(versionUid)}`,
        { ...(await this.requestOptions()), params: { format: 'FLAT' } },
      ) as ProviderResponse;
      const composition = latestComposition(response.data);
      if (!composition) return undefined;
      return {
        ehrId,
        templateId: id,
        reference: versionUid || referenceFrom(response),
        flat: composition,
        loadedAt: new Date().toISOString(),
      };
    } catch (error) {
      if ((error as any)?.response?.status === 404) return undefined;
      return this.handleError(error);
    }
  }

  public async submit(input: FormDataProviderSubmitInput): Promise<FormDataProviderSubmitResult> {
    return (await this.commitComposition(input, 'submit')).result;
  }

  /**
   * Persists the current (possibly incomplete) values as the session's
   * running draft - same create-vs-update targeting as submit(), so a
   * session that already has a draft composition keeps writing new versions
   * of that same composition rather than spawning a new one on every
   * autosave. The eventual submit() reuses that same reference too, once
   * one exists, so "draft, then finalize" lands as one continuous version
   * history, not two disconnected compositions.
   */
  public async draft(input: FormDataProviderSubmitInput): Promise<FormDataProviderSubmitResult> {
    return (await this.commitComposition(input, 'draft')).result;
  }

  /**
   * Commits a composition the same way submit()/draft() do, but additionally
   * *attempts* the real openEHR `lifecycle_state`/`change_type` mechanism via
   * the FLAT endpoint's documented `openEHR-AUDIT_DETAILS`/`openEHR-VERSION`
   * headers, then reads the committed version back to check whether the CDR
   * actually applied them. This CDR (confirmed live) silently ignores those
   * headers, so on it every commit here still lands as a normal FLAT
   * create/update - the save itself never fails or degrades because of this
   * - but the returned `lifecycleConfirmed`/`changeTypeConfirmed` flags tell
   * the caller the truth instead of pretending the request took effect.
   * Once a connection is seen to ignore the headers, subsequent calls skip
   * the pointless attempt+readback round-trip for that connection.
   */
  public async commitWithLifecycle(input: CommitWithLifecycleInput, label: 'submit' | 'draft'): Promise<CommitWithLifecycleResult> {
    const url = await this.providerBaseUrl();
    const attemptHeaders = lifecycleHeaderSupport.get(url) !== false;
    const auditHeaders = attemptHeaders ? this.buildAuditHeaders(input) : undefined;
    const { result, ehrId, fullVersionUid } = await this.commitComposition(input, label, { auditHeaders });

    let lifecycleConfirmed = false;
    let changeTypeConfirmed = !input.desiredChangeType;
    if (attemptHeaders && fullVersionUid) {
      const metadata = await this.readBackVersionMetadata(ehrId, fullVersionUid);
      lifecycleConfirmed = metadata?.lifecycleStateCode === input.desiredLifecycleState;
      if (input.desiredChangeType) changeTypeConfirmed = metadata?.changeTypeCode === input.desiredChangeType;
      // lifecycleState is always requested (unlike changeType, which is
      // optional), so its own confirmation alone is sufficient evidence of
      // whether this connection actually applies the headers at all.
      if (!lifecycleConfirmed) {
        lifecycleHeaderSupport.set(url, false);
        console.warn('[EhrbaseDataProvider] CDR did not apply requested lifecycle/change-type via audit headers; caching as unsupported for this connection');
      }
    }

    return {
      ...result,
      lifecycleState: input.desiredLifecycleState,
      lifecycleConfirmed,
      changeType: input.desiredChangeType,
      changeTypeConfirmed,
    };
  }

  /**
   * Logical withdrawal of a Composition via the CDR's real DELETE endpoint
   * (confirmed live to be genuine spec-correct logical deletion - the
   * withdrawn version stays fully retrievable, only the "current" pointer
   * changes). Never a physical purge.
   */
  public async withdraw(input: WithdrawInput): Promise<WithdrawResult> {
    if (typeof this.http.delete !== 'function') {
      throw new EhrbaseProviderError('The configured EHRbase transport does not support composition withdrawal', 'EHRBASE_DELETE_UNSUPPORTED', 502);
    }
    const ehrId = await this.resolveEhrId(input.context);
    const versionUid = versionUidFromReference(input.reference) || text(input.reference);
    if (!versionUid) {
      throw new EhrbaseProviderError('No composition version reference to withdraw', 'COMPOSITION_NOT_FOUND_FOR_EDIT', 404);
    }
    const options = await this.requestOptions();
    if (input.reason) {
      // Best-effort only, same silently-ignored-header caveat as
      // commitWithLifecycle() - DELETE's own logical-delete semantics are
      // what's proven to work; this header is never relied upon for
      // correctness, only attempted.
      options.headers = { ...options.headers, 'openEHR-AUDIT_DETAILS': JSON.stringify({ description: { value: input.reason } }) };
    }
    try {
      // Despite EHRbase's OpenAPI schema naming this path parameter
      // `preceding_version_uid`, it is the full versioned uid of the version
      // being withdrawn, not a "preceding" version - confirmed live.
      const response = await this.http.delete(
        `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(versionUid)}`,
        options,
      ) as ProviderResponse;
      // Confirmed live: unlike POST/PUT (where etag correctly gives the new
      // version), this CDR's DELETE response headers (etag AND location)
      // echo back the version that was just withdrawn, not the new
      // "deleted" tombstone - verified by reading revision_history right
      // after a real DELETE. openEHR version numbers are guaranteed
      // sequential per committing system for a given versioned object, so
      // the new tombstone is reliably `{uid}::{system}::{N+1}` - never
      // trust referenceFrom(response) here.
      return { versionUid: incrementVersionUid(versionUid) || referenceFrom(response) || versionUid };
    } catch (error: any) {
      if (isConflictStatus(error?.response?.status)) {
        throw new EhrbaseProviderError('The composition changed since it was loaded. Reload the form before withdrawing.', 'COMPOSITION_VERSION_CONFLICT', 409);
      }
      if (error?.response?.status === 404) {
        throw new EhrbaseProviderError('The composition to withdraw no longer exists', 'COMPOSITION_NOT_FOUND_FOR_EDIT', 404);
      }
      return this.handleError(error);
    }
  }

  /**
   * Lightweight version list (Epic 3 §28: metadata only, never full
   * composition content) via the real `revision_history` endpoint. Every
   * field here comes straight from the CDR - existence, order, timestamp,
   * committer, and (confirmed live) an accurate creation-vs-modification
   * `change_type`. `lifecycle_state` isn't present on this endpoint at all
   * (confirmed against the live OpenAPI schema), so it's always reported as
   * `'unknown'`/unconfirmed here - a higher layer may enrich it from a local
   * record; this connector never guesses.
   */
  public async getVersionHistory(context: FormDataProviderContext, compositionUid: string): Promise<CompositionVersion[]> {
    const ehrId = await this.resolveEhrId(context);
    try {
      const response = await this.http.get(
        `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/versioned_composition/${encodeURIComponent(compositionUid)}/revision_history`,
        await this.requestOptions(),
      ) as ProviderResponse;
      const items = Array.isArray(response.data?.items) ? response.data.items : [];
      return items
        .map((item: any) => this.mapRevisionHistoryItem(item, compositionUid))
        .filter((version: CompositionVersion | undefined): version is CompositionVersion => Boolean(version));
    } catch (error: any) {
      if (error?.response?.status === 404) return [];
      return this.handleError(error);
    }
  }

  private mapRevisionHistoryItem(item: any, compositionUid: string): CompositionVersion | undefined {
    const versionUid = text(item?.version_id?.value);
    if (!versionUid) return undefined;
    // A REVISION_HISTORY_ITEM can carry more than one AUDIT_DETAILS (e.g.
    // attestations layer more onto the same version) - out of scope for
    // this epic, so the first (the committing) audit is what's shown.
    const audit = Array.isArray(item?.audits) ? item.audits[0] : undefined;
    const changeType = mapChangeType(audit?.change_type?.value, audit?.change_type?.defining_code?.code_string);
    return {
      compositionUid,
      versionUid,
      versionNumber: parseVersionNumber(versionUid),
      lifecycleState: 'unknown',
      lifecycleConfirmed: false,
      changeType,
      changeTypeConfirmed: changeType !== 'unknown',
      committedAt: text(audit?.time_committed?.value),
      committer: partyName(audit?.committer),
      changeDescription: text(audit?.description?.value),
      raw: item,
    };
  }

  /**
   * Full detail for exactly one version, fetched only on demand (Epic 3
   * §29 - never for a whole list). Two proven-working endpoints, not one:
   * the canonical `versioned_composition/.../version/{uid}` for audit
   * metadata (composer, contribution, preceding version, lifecycle_state -
   * confirmed live to always read back `complete` on this CDR, hence
   * `lifecycleConfirmed: false` here too) and the already-used
   * `composition/{version_uid}?format=FLAT` for content - confirmed live to
   * return that SPECIFIC version's own data, not always the latest, so it's
   * safe to reuse for a historical version exactly as `load()` already does
   * for the current one.
   */
  public async getVersionContent(context: FormDataProviderContext, versionUid: string): Promise<{ version: CompositionVersion; flat: Record<string, unknown> } | undefined> {
    const ehrId = await this.resolveEhrId(context);
    const baseUid = versionUid.split('::')[0];
    const options = await this.requestOptions();
    let canonical: ProviderResponse;
    let flatResponse: ProviderResponse;
    try {
      [canonical, flatResponse] = await Promise.all([
        this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/versioned_composition/${encodeURIComponent(baseUid)}/version/${encodeURIComponent(versionUid)}`, options) as Promise<ProviderResponse>,
        this.http.get(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(versionUid)}`, { ...options, params: { format: 'FLAT' } }) as Promise<ProviderResponse>,
      ]);
    } catch (error: any) {
      if (error?.response?.status === 404) return undefined;
      return this.handleError(error);
    }
    const data = canonical.data || {};
    const lifecycleState = mapLifecycleState(data.lifecycle_state?.value, data.lifecycle_state?.defining_code?.code_string);
    const changeType = mapChangeType(data.commit_audit?.change_type?.value, data.commit_audit?.change_type?.defining_code?.code_string);
    const version: CompositionVersion = {
      compositionUid: baseUid,
      versionUid: text(data.uid?.value) || versionUid,
      versionNumber: parseVersionNumber(versionUid),
      lifecycleState,
      lifecycleConfirmed: false,
      changeType,
      changeTypeConfirmed: changeType !== 'unknown',
      committedAt: text(data.commit_audit?.time_committed?.value),
      committer: partyName(data.commit_audit?.committer),
      composer: partyName(data.data?.composer),
      changeDescription: text(data.commit_audit?.description?.value),
      contributionUid: text(data.contribution?.id?.value),
      precedingVersionUid: text(data.preceding_version_uid?.value),
      raw: data,
    };
    return { version, flat: flatResponse.data || {} };
  }

  /**
   * Step 1 of an atomic multi-Composition commit: the openEHR CONTRIBUTION
   * POST itself (`POST /ehr/{ehr_id}/contribution`) - Epic 4. Confirmed
   * live: this CDR accepts canonical (nested RM) JSON here (no FLAT/
   * STRUCTURED option, per its own OpenAPI schema), applies
   * `preceding_version_uid`/`change_type`/`description`/`committer` all
   * correctly (real improvements over the FLAT endpoint's silently-ignored
   * audit headers), and rejects a stale `preceding_version_uid` with a real
   * 412 - covering multi-composition conflict detection for free, no
   * bespoke concurrency layer needed here. One confirmed limitation:
   * `lifecycle_state: incomplete` is silently forced to `complete` - out of
   * scope for this method's job (grouped finalize of already-valid forms);
   * drafts stay on the existing commitWithLifecycle()/FLAT autosave
   * pipeline, untouched.
   *
   * Deliberately *only* the POST: it never reads back (see
   * readBackContribution), so a caller that gets a UID here knows exactly
   * what the CDR accepted even if a later readback fails.
   *
   * Error semantics are split by what the response actually proves:
   * - 412 and 409 are a definitive conflict (CONTRIBUTION_VERSION_CONFLICT):
   *   an outdated version, or a document that is already stored.
   * - any other 4xx is a definitive rejection - the CDR refused the commit.
   * - 5xx, gateway errors, timeouts and transport errors with no response
   *   can hide a successful commit, so they are CONTRIBUTION_OUTCOME_UNKNOWN;
   *   callers must reconcile via readback before retrying, never assume a
   *   rejection and blind-retry.
   */
  public async postContribution(input: ContributionCommitInput): Promise<ContributionPostResult> {
    if (input.operations.length === 0) {
      throw new EhrbaseProviderError('A Contribution requires at least one operation', 'CONTRIBUTION_EMPTY', 400);
    }
    const ehrId = await this.resolveEhrId(input.context);
    const options = await this.requestOptions();
    const committerName = input.context.userId || 'Form Builder';
    const committer = { _type: 'PARTY_IDENTIFIED', name: committerName };
    const creations = input.operations.filter(op => !op.precedingVersionUid);
    if (creations.length > 1 && new Set(creations.map(creationMarker)).size !== creations.length) return correlationFailure();
    const overallChangeType = input.operations.every((op) => op.desiredChangeType === 'creation') ? 'creation' : 'modification';
    const firstVersions = await Promise.all(input.operations.map(op => (op.precedingVersionUid ? undefined : this.firstVersionUid(ehrId, op.documentId))));
    const body = {
      ...(input.contributionId ? { uid: { _type: 'HIER_OBJECT_ID', value: input.contributionId } } : {}),
      versions: input.operations.map((op, index) => ({
        data: firstVersions[index] ? { ...op.data, uid: { _type: 'OBJECT_VERSION_ID', value: firstVersions[index] } } : op.data,
        ...(op.precedingVersionUid ? { preceding_version_uid: { value: op.precedingVersionUid } } : {}),
        // Contribution's job here is the grouped *finalize* step (Epic 4's
        // own scope decision) - drafts stay on the existing FLAT autosave
        // pipeline (commitWithLifecycle), so every operation committed this
        // way is always 'complete'. Confirmed live: `incomplete` is
        // silently forced to `complete` on this CDR regardless, matching
        // the FLAT-header finding - so this was never a real choice anyway.
        lifecycle_state: { value: 'complete', defining_code: { terminology_id: { value: 'openehr' }, code_string: '532' } },
        commit_audit: {
          system_id: 'form-builder',
          committer,
          change_type: { value: op.desiredChangeType, defining_code: { terminology_id: { value: 'openehr' }, code_string: changeTypeCode(op.desiredChangeType) } },
          ...(creations.length > 1 && !op.precedingVersionUid
            ? { description: { value: [op.changeDescription, creationMarker(op)].filter(Boolean).join(' ') } }
            : op.changeDescription ? { description: { value: op.changeDescription } } : {}),
        },
      })),
      audit: {
        system_id: 'form-builder',
        committer,
        change_type: { value: overallChangeType, defining_code: { terminology_id: { value: 'openehr' }, code_string: changeTypeCode(overallChangeType) } },
        ...(input.transactionDescription ? { description: { value: input.transactionDescription } } : {}),
      },
    };
    let response: ProviderResponse;
    const contributionUrl = `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/contribution`;
    // Best-effort: the composition's own templateId, when the caller is
    // committing exactly one canonical Composition (the common
    // codeMappings-routed submit case) - falls back to "contribution" for
    // any other shape (multi-operation grouped saves) rather than guessing.
    const singleOperationTemplateId = input.operations.length === 1
      ? (input.operations[0].data as any)?.archetype_details?.template_id?.value
      : undefined;
    const logResourceType = typeof singleOperationTemplateId === 'string' ? singleOperationTemplateId : 'contribution';
    try {
      response = await this.http.post(contributionUrl, body, {
        ...options,
        headers: { ...options.headers, Prefer: 'return=representation' },
      }) as ProviderResponse;
      logIntegrationCall({
        protocol: 'openehr', resourceType: logResourceType, operation: 'commit-canonical', method: 'POST', url: contributionUrl,
        requestBody: body, responseBody: response.data, statusCode: response.status, success: true,
        ehrId, patientId: input.context.patientId,
      });
    } catch (error: any) {
      logIntegrationCall({
        protocol: 'openehr', resourceType: logResourceType, operation: 'commit-canonical', method: 'POST', url: contributionUrl,
        requestBody: body, responseBody: error?.response?.data, statusCode: error?.response?.status,
        success: false, errorMessage: error instanceof Error ? error.message : String(error),
        ehrId, patientId: input.context.patientId,
      });
      this.handleContributionPostError(error);
    }
    // Confirmed live: even with Prefer: return=representation, the create
    // response is a bare 204 with no body on this CDR - the Contribution
    // UID only ever comes back via the etag/location header (referenceFrom
    // already prefers etag, same as every other commit path here). A 2xx
    // without a UID means the CDR accepted *something* we cannot identify -
    // reported as such, never guessed and never read back speculatively.
    const contributionUid = referenceFrom(response) || text(response.data?.uid?.value);
    if (!contributionUid) throw new EhrbaseProviderError('EHRbase accepted the Contribution but did not return its UID', 'CONTRIBUTION_UID_MISSING', 502);
    if (input.contributionId && contributionUid !== input.contributionId) console.warn('[EhrbaseDataProvider] CDR did not keep the requested Contribution ID; a commit without a response cannot be traced on this connection');
    return { contributionUid, ehrId };
  }

  /**
   * Step 2: reads an accepted Contribution back and correlates the versions
   * it committed to the caller's operations (never by response array order
   * alone - see correlateContributionVersions). Separate from
   * postContribution so a readback failure is distinguishable from a POST
   * failure: the Contribution UID is kept in the error (readback failures
   * are CONTRIBUTION_READBACK_FAILED), so the commit is known to exist.
   */
  public async readBackContribution(input: ContributionCommitInput, contributionUid: string, ehrIdOverride?: string): Promise<ContributionCommitResult> {
    let details: ContributionDetails;
    try {
      details = await this.getContribution(input.context, contributionUid, ehrIdOverride);
    } catch (error) {
      const status = error instanceof EhrbaseProviderError ? error.status : undefined;
      const detail = error instanceof Error ? error.message : String(error);
      throw new EhrbaseProviderError(
        `Contribution '${contributionUid}' was accepted but its committed versions could not be read back: ${detail}`,
        'CONTRIBUTION_READBACK_FAILED',
        status,
      );
    }
    if (details.contributionUid !== contributionUid) return correlationFailure();
    const versions = await correlateContributionVersions(input.operations, details.versions, async version => {
      const ehrId = ehrIdOverride || await this.resolveEhrId(input.context);
      const url = `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/versioned_composition/${encodeURIComponent(version.compositionUid)}/version/${encodeURIComponent(version.versionUid)}`;
      const { data } = await this.http.get(url, await this.requestOptions());
      if (data?.uid?.value !== version.versionUid || data?.contribution?.id?.value !== contributionUid) return correlationFailure();
      return text(data.commit_audit?.description?.value);
    });
    return { contributionUid, versions };
  }

  /**
   * Existing callers' combined POST + readback. Kept as a thin wrapper so
   * callers that need the whole result in one step (e.g.
   * clinicalTransactionService) keep working unchanged; new callers that
   * must survive an uncertain/readback-failing outcome can use
   * postContribution and readBackContribution separately.
   */
  public async commitContribution(input: ContributionCommitInput): Promise<ContributionCommitResult> {
    const { contributionUid, ehrId } = await this.postContribution(input);
    return this.readBackContribution(input, contributionUid, ehrId);
  }

  /**
   * A 412 or 409 is a proven conflict; other 4xx responses prove the CDR
   * refused the commit. Everything else (5xx, gateway, timeout, no response)
   * leaves the outcome genuinely unknown - it may have been committed, so it
   * must never be reported as a rejection that invites a duplicate retry.
   */
  private handleContributionPostError(error: any): never {
    const status = error?.response?.status;
    if (isConflictStatus(status)) {
      throw new EhrbaseProviderError('One or more compositions changed since they were loaded. Reload before saving.', 'CONTRIBUTION_VERSION_CONFLICT', 409);
    }
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
      return this.handleError(error);
    }
    throw new EhrbaseProviderError(
      t('EHRbase hat nicht geantwortet{value}. Es ist unklar, ob gespeichert wurde. Bitte erneut speichern: Zuerst wird geprüft, was angekommen ist, doppelte Dokumente entstehen nicht.', { value: typeof status === 'number' ? ` (${status})` : '' }),
      'CONTRIBUTION_OUTCOME_UNKNOWN',
      typeof status === 'number' ? status : 502,
    );
  }

  /**
   * Fetches one Contribution's own audit metadata and the full list of
   * Composition versions it committed together - used both right after
   * commitContribution() (to correlate result versions back to operations)
   * and later, on demand, for the Contribution Detail view (Epic 4 §20).
   */
  public async getContribution(context: FormDataProviderContext, contributionUid: string, ehrIdOverride?: string): Promise<ContributionDetails> {
    const ehrId = ehrIdOverride || await this.resolveEhrId(context);
    let response: ProviderResponse;
    try {
      response = await this.http.get(
        `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/contribution/${encodeURIComponent(contributionUid)}`,
        await this.requestOptions(),
      ) as ProviderResponse;
    } catch (error: any) {
      if (error?.response?.status === 404) throw new EhrbaseProviderError('Contribution not found', 'CONTRIBUTION_NOT_FOUND', 404);
      return this.handleError(error);
    }
    const data = response.data || {};
    const versions: ContributionVersionSummary[] = (Array.isArray(data.versions) ? data.versions : [])
      .map((ref: any): ContributionVersionSummary | undefined => {
        const versionUid = text(ref?.id?.value);
        return versionUid ? { versionUid, compositionUid: versionUid.split('::')[0] } : undefined;
      })
      .filter((version: ContributionVersionSummary | undefined): version is ContributionVersionSummary => Boolean(version));
    return {
      contributionUid: text(data.uid?.value) || contributionUid,
      committedAt: text(data.audit?.time_committed?.value),
      committer: partyName(data.audit?.committer),
      description: text(data.audit?.description?.value),
      versions,
    };
  }

  private buildAuditHeaders(input: CommitWithLifecycleInput): Record<string, string> {
    // Code strings below are best-effort: `creation`=249 is confirmed against
    // the openEHR Terminology audit change type group; `amendment`/
    // `modification` codes are not conclusively confirmed against an
    // authoritative enumeration and are inferred. This is safe because the
    // header is never trusted blindly - commitWithLifecycle() always reads
    // the committed version back and verifies what the CDR actually applied.
    const changeTypeCode = input.desiredChangeType === 'amendment' ? '250' : input.desiredChangeType === 'modification' ? '251' : '249';
    const lifecycleCode = input.desiredLifecycleState === 'complete' ? '532' : '553';
    const auditDetails = {
      system_id: 'form-builder',
      time_committed: { value: new Date().toISOString() },
      change_type: {
        value: input.desiredChangeType || 'creation',
        defining_code: { terminology_id: { value: 'openehr' }, code_string: changeTypeCode },
      },
      ...(input.changeDescription ? { description: { value: input.changeDescription } } : {}),
      committer: { name: input.context.userId || 'Form Builder' },
    };
    const version = {
      lifecycle_state: {
        value: input.desiredLifecycleState,
        defining_code: { terminology_id: { value: 'openehr' }, code_string: lifecycleCode },
      },
    };
    return {
      'openEHR-AUDIT_DETAILS': JSON.stringify(auditDetails),
      'openEHR-VERSION': JSON.stringify(version),
    };
  }

  /**
   * Reads a specific committed version back via the canonical (non-FLAT)
   * versioned_composition endpoint to check its actual `lifecycle_state`/
   * `commit_audit.change_type` - the only reliable way to know whether the
   * CDR applied requested metadata, since it accepts the request headers
   * without error either way (confirmed live).
   */
  private async readBackVersionMetadata(ehrId: string, fullVersionUid: string): Promise<{ lifecycleStateCode?: string; changeTypeCode?: string } | undefined> {
    try {
      const baseUid = fullVersionUid.split('::')[0];
      const response = await this.http.get(
        `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/versioned_composition/${encodeURIComponent(baseUid)}/version/${encodeURIComponent(fullVersionUid)}`,
        await this.requestOptions(),
      ) as ProviderResponse;
      return {
        lifecycleStateCode: text(response.data?.lifecycle_state?.value),
        changeTypeCode: text(response.data?.commit_audit?.change_type?.value),
      };
    } catch (error) {
      console.warn('[EhrbaseDataProvider] Could not read back version metadata for lifecycle verification', JSON.stringify(errorOrigin(error)));
      return undefined;
    }
  }

  /**
   * Writes one form as a document of its own. A repeated write never stores a
   * second document: a new one is stored under the ID of its form session, and
   * a refused or unanswered write is first compared with what the CDR holds.
   */
  private async commitComposition(
    input: FormDataProviderSubmitInput,
    label: 'submit' | 'draft',
    extra?: { auditHeaders?: Record<string, string> },
  ): Promise<CompositionWrite> {
    const target: { ehrId?: string; base?: string; created?: string } = {};
    try {
      return await this.writeComposition(input, label, target, extra);
    } catch (error) {
      const uid = target.base ?? target.created;
      const stale = isStaleWrite(error);
      if (!target.ehrId || !uid || !(stale || isUnclearWrite(error))) throw error;
      const stored = await this.compareWithStored(target.ehrId, input, uid.split('::')[0]!).catch(() => undefined);
      if (stored?.same && stored.versionUid && stored.versionUid !== target.base) {
        const id = templateId(input.form);
        return { result: { providerId: this.id, reference: stored.versionUid, metadata: { ehrId: target.ehrId, templateId: id } }, ehrId: target.ehrId, templateId: id, fullVersionUid: stored.versionUid };
      }
      if (!stale) throw error;
      // An earlier attempt of this session arrived without an answer, and the
      // values changed since: they become the next version of that document.
      if (target.created && stored?.versionUid === target.created) {
        return this.commitComposition({ ...input, reference: target.created, continuesDraft: true }, label, extra);
      }
      if (!target.base && !stored) throw error;
      throw new EhrbaseProviderError('The composition changed since it was loaded. Reload the form before saving.', 'COMPOSITION_VERSION_CONFLICT', 409);
    }
  }

  private async writeComposition(
    input: FormDataProviderSubmitInput,
    label: 'submit' | 'draft',
    target: { ehrId?: string; base?: string; created?: string },
    extra?: { auditHeaders?: Record<string, string> },
  ): Promise<CompositionWrite> {
    const mode = input.context.mode;
    if (mode === 'view') {
      throw new EhrbaseProviderError('A composition cannot be submitted from view mode', 'FORM_MODE_READ_ONLY', 403);
    }
    let ehrId: string;
    try {
      ehrId = await this.resolveEhrId(input.context);
    } catch (error) {
      if (error instanceof EhrbaseProviderError) throw error;
      return this.handleError(error);
    }
    const id = templateId(input.form);
    // See hasCodeMappings's own comment: TERM_MAPPING has no FLAT
    // representation on this CDR at all. Only submit (not draft/autosave -
    // commitContribution has no incomplete/draft lifecycle) reroutes to the
    // canonical-JSON Contribution path; an in-progress autosave still goes
    // through FLAT below and simply can't carry the mapping yet, same as
    // it couldn't carry any other WebTemplate-invisible RM data.
    // The same goes for the LINK to a document this one was taken over from.
    const takenFrom = mode !== 'edit' && input.sourceReference ? { ehrId, versionUid: input.sourceReference } : undefined;
    const needsCanonicalComposition = label === 'submit' && (hasCodeMappings(input.form.definition) || Boolean(takenFrom));
    const wtTree = (requiresWebTemplateMapping(input.form.definition) || needsCanonicalComposition)
      ? await getWebTemplateTree(input.form.definition, needsCanonicalComposition || mode === 'edit')
      : undefined;

    // draft() always trusts its given reference as an update target - the
    // caller (formSessionService) only ever hands it a reference it already
    // knows is safe to continue (this session's own prior draft, or, when
    // seeding an edit-mode session's first draft, the composition actually
    // being edited). submit()'s policy is stricter and unchanged in the
    // normal case (only edit mode updates in place) precisely so a
    // prefill's source composition, or any other externally-supplied
    // reference, is never silently overwritten - continuesDraft is the one
    // explicit exception, set only when the reference is this session's own
    // autosaved draft.
    const updatesExistingComposition = label === 'draft' ? Boolean(input.reference) : (mode === 'edit' || Boolean(input.continuesDraft));
    let versionUid = updatesExistingComposition ? versionUidFromReference(input.reference) : undefined;
    if (updatesExistingComposition && !versionUid) {
      try {
        versionUid = await this.findLatestCompositionVersion(ehrId, id);
      } catch (error) {
        return this.handleError(error);
      }
    }
    const documentId = versionUid ? undefined : input.context.sessionId;
    const created = await this.firstVersionUid(ehrId, documentId);
    Object.assign(target, { ehrId, base: versionUid, created });
    // Only edit mode touches a document this session did not create itself.
    const edit = mode === 'edit' && versionUid
      ? await this.applyEdit(ehrId, input.form, versionUid, input.values, wtTree ?? await getWebTemplateTree(input.form.definition), input.context.userId)
      : undefined;
    const edited = edit && 'composition' in edit ? edit.composition : undefined;
    if (needsCanonicalComposition && edit && 'problem' in edit && edit.problem.problem === 'unsupported') notPreservable(edit.problem);
    const encoderContext = { composerName: input.context.userId, ...(takenFrom ? { takenFrom } : {}), ...(edit && 'rebuild' in edit ? edit.rebuild : {}) };

    if (needsCanonicalComposition) {
      const canonical = edited ?? encodeComposition(() => buildCanonicalComposition(
        input.form.definition, input.values as unknown as RuntimeValues, wtTree, encoderContext,
      ));
      console.info('[EhrbaseDataProvider] Submitting composition via Contribution (canonical JSON - FLAT cannot carry its TERM_MAPPING or LINK)', {
        operation: versionUid ? 'update-existing' : 'create-new',
      });
      const contribution = await this.commitContribution({
        context: input.context,
        operations: [{
          operationIndex: 0,
          data: canonical as Record<string, unknown>,
          ...(documentId ? { documentId } : {}),
          ...(versionUid ? { precedingVersionUid: versionUid } : {}),
          desiredChangeType: versionUid ? 'modification' : 'creation',
        }],
      });
      const fullVersionUid = contribution.versions.find((entry) => entry.operationIndex === 0)?.versionUid;
      return {
        result: { providerId: this.id, reference: fullVersionUid, metadata: { ehrId, templateId: id, contributionUid: contribution.contributionUid } },
        ehrId,
        templateId: id,
        fullVersionUid,
      };
    }

    const body: Record<string, unknown> = edited ?? encodeComposition(() => toOpenEhrFlatComposition(
      input.form.definition,
      input.values,
      encoderContext,
      wtTree,
    ));
    const root = created && Object.keys(body).find((key) => !key.startsWith('ctx/'))?.split('/')[0];
    if (root) body[`${root}/_uid`] = created;
    let response: ProviderResponse;
    const options = await this.requestOptions();
    if (extra?.auditHeaders) options.headers = { ...options.headers, ...extra.auditHeaders };

    console.info(`[EhrbaseDataProvider] ${label === 'draft' ? 'Autosaving draft composition' : 'Submitting composition'}`, {
      fieldCount: Object.keys(input.values).length,
      operation: updatesExistingComposition ? 'update-existing' : 'create-new',
    });

    try {
      if (updatesExistingComposition) {
        if (!versionUid) {
          if (label === 'draft') {
            // No composition to update yet (e.g. edit-mode session whose
            // provider data hasn't loaded) - a draft write degrades to a
            // create instead of hard-failing the autosave.
            response = await this.http.post(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition`, body, {
              ...options,
              params: { templateId: id, format: 'FLAT' },
              headers: { ...options.headers, Prefer: 'return=representation' },
            }) as ProviderResponse;
          } else {
            throw new EhrbaseProviderError(`No existing composition found for template '${id}'; edit mode cannot create one`, 'COMPOSITION_NOT_FOUND_FOR_EDIT', 404);
          }
        } else {
          if (typeof this.http.put !== 'function') {
            throw new EhrbaseProviderError('The configured EHRbase transport does not support versioned composition updates', 'EHRBASE_UPDATE_UNSUPPORTED', 502);
          }
          try {
            const baseUid = versionUid.split('::')[0];
            response = await this.http.put(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(baseUid)}`, body, {
              ...options,
              ...(edited ? {} : { params: { templateId: id, format: 'FLAT' } }),
              headers: { ...options.headers, 'If-Match': versionUid, Prefer: 'return=representation' },
            }) as ProviderResponse;
          } catch (putErr: any) {
            if (putErr?.response?.status === 412) {
              throw new EhrbaseProviderError('The composition changed since it was loaded. Reload the form before saving.', 'COMPOSITION_VERSION_CONFLICT', 409);
            }
            if (putErr?.response?.status === 404) {
              throw new EhrbaseProviderError(`The composition selected for template '${id}' no longer exists`, 'COMPOSITION_NOT_FOUND_FOR_EDIT', 404);
            }
            throw putErr;
          }
        }
      } else {
        response = await this.http.post(`${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition`, body, {
          ...options,
          params: { templateId: id, format: 'FLAT' },
          headers: { ...options.headers, Prefer: 'return=representation' },
        }) as ProviderResponse;
      }
    } catch (error: any) {
      logIntegrationCall({
        protocol: 'openehr', resourceType: id, operation: 'commit-flat', method: updatesExistingComposition ? 'PUT' : 'POST',
        url: `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition`,
        requestBody: body, responseBody: error?.response?.data, statusCode: error?.response?.status,
        success: false, errorMessage: error instanceof Error ? error.message : String(error),
        ehrId, patientId: input.context.patientId,
      });
      return this.handleError(error);
    }
    const reference = referenceFrom(response);
    console.info('[EhrbaseDataProvider] Composition accepted', {
      status: safeStatus(response.status),
    });
    logIntegrationCall({
      protocol: 'openehr', resourceType: id, operation: 'commit-flat', method: updatesExistingComposition ? 'PUT' : 'POST',
      url: `${await this.providerBaseUrl()}/ehr/${encodeURIComponent(ehrId)}/composition`,
      requestBody: body, responseBody: response.data, statusCode: response.status, success: true,
      ehrId, patientId: input.context.patientId,
    });
    return {
      result: { providerId: this.id, reference, metadata: { ehrId, templateId: id } },
      ehrId,
      templateId: id,
      fullVersionUid: reference?.includes('::') ? reference : undefined,
    };
  }
}

export const ehrbaseDataProvider = new EhrbaseDataProvider();
