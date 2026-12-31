import express, { Router, type Request, type Response } from 'express';
import { isTerminologyManageError, type TerminologyConcept, type TerminologySource, t } from 'core';
import { translated } from '../services/languageService';
import { requirePermission } from '../middleware/auth';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { pluginRegistry } from '../plugins/pluginRegistry';
import { terminologyProviderRegistry } from '../services/terminologyProviderRegistry';
import { writeAuditEvent } from '../services/auditService';
import { listTerminologyReferences, terminologyImportFrom } from '../services/terminologyReferenceService';

const router = Router();

/**
 * Thin, provider-agnostic dispatcher - this file must never import or know
 * about a concrete backend (HAPI/FHIR or otherwise). It only resolves a
 * `provider` query param through `terminologyProviderRegistry` and calls the
 * neutral `TerminologyProvider` methods (packages/core/terminology). See the
 * "Terminologie-Server-Integration" plan, section E.
 */
function resolveProvider(req: Request, capability: 'search' | 'lookup' | 'validate' | 'discover' | 'manage' | 'import') {
  const id = typeof req.query.provider === 'string' ? req.query.provider : '';
  if (!id) throw new HttpError(400, 'Query parameter "provider" is required');
  const provider = terminologyProviderRegistry.get(id);
  if (!provider) throw new HttpError(404, `Unknown or unavailable terminology provider: ${id}`, { code: 'unknown-provider' });
  if (!provider.capabilities.includes(capability)) throw new HttpError(404, `Terminology provider ${id} does not support "${capability}"`, { code: 'capability-not-supported' });
  return provider;
}

/**
 * Every provider call that can fail goes through this - mirrors
 * `formSessionService.ts`'s own `mapProviderError`/`isFormDataProviderError`
 * pattern for `FormDataProvider`. Found live (2026-09-05): without it, a
 * `manage.*` error (e.g. a genuine, well-messaged optimistic-locking
 * conflict between two concurrent admin sessions, confirmed live) fell
 * through as an unrecognized exception - `errorHandler.ts`'s deliberate
 * "only an HttpError's message is client-facing" safety net then flattened
 * it into a useless "Unexpected server error" (500), discarding a message
 * that was already good enough to show the admin directly.
 */
async function callManage<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (isTerminologyManageError(error)) {
      const status = typeof error.status === 'number' && error.status >= 400 && error.status < 600 ? error.status : 502;
      throw new HttpError(status, error.message, { code: error.code });
    }
    throw error;
  }
}

function stringParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === 'string' && value ? value : undefined;
}

function numberParam(req: Request, key: string): number | undefined {
  const value = stringParam(req, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function boolParam(req: Request, key: string): boolean | undefined {
  const value = stringParam(req, key);
  if (value === undefined) return undefined;
  return value !== 'false';
}

router.get('/providers', requirePermission('terminology.read'), (_req: Request, res: Response) => {
  res.json(terminologyProviderRegistry.list());
});

/** Shared with guestRoutes, which allows it for the lists of one form only. */
export async function searchConcepts(req: Request, maxLimit = Infinity) {
  const provider = resolveProvider(req, 'search');
  // An empty query lists what there is: a short list of codes can be read instead of guessed.
  const query = req.query.query === '' ? '' : stringParam(req, 'query');
  if (query === undefined) throw new HttpError(400, 'Query parameter "query" is required');
  const limit = numberParam(req, 'limit');
  return callManage(provider.search({
    bindingId: stringParam(req, 'bindingId'),
    bindingVersion: stringParam(req, 'bindingVersion'),
    namespace: stringParam(req, 'namespace'),
    namespaceVersion: stringParam(req, 'namespaceVersion'),
    query,
    limit: maxLimit === Infinity ? limit : Math.min(limit && limit > 0 ? limit : maxLimit, maxLimit),
    activeOnly: boolParam(req, 'activeOnly'),
  }));
}

router.get('/search', requirePermission('terminology.read'), asyncHandler(async (req, res) => { res.json(await searchConcepts(req)); }));

router.get('/lookup', requirePermission('terminology.read'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'lookup');
  const namespace = stringParam(req, 'namespace');
  const code = stringParam(req, 'code');
  if (!namespace || !code) throw new HttpError(400, 'Query parameters "namespace" and "code" are required');
  const concept = await callManage(provider.lookup({ namespace, namespaceVersion: stringParam(req, 'namespaceVersion'), code }));
  res.json(concept || null);
}));

export async function validateCode(req: Request) {
  const provider = resolveProvider(req, 'validate');
  const code = stringParam(req, 'code');
  if (!code) throw new HttpError(400, 'Query parameter "code" is required');
  // Passed through structurally, never reduced to a boolean - see
  // TerminologyValidationOutcome's own doc comment for why "invalid" and
  // "unreachable" must stay distinguishable all the way to the runtime.
  return provider.validate({
    namespace: stringParam(req, 'namespace'),
    namespaceVersion: stringParam(req, 'namespaceVersion'),
    bindingId: stringParam(req, 'bindingId'),
    bindingVersion: stringParam(req, 'bindingVersion'),
    code,
  });
}

router.get('/validate', requirePermission('terminology.read'), asyncHandler(async (req, res) => { res.json(await validateCode(req)); }));

router.get('/bindings', requirePermission('terminology.read'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'discover');
  const query = stringParam(req, 'query') || '';
  const bindings = await callManage(provider.discover!.searchBindings(query));
  res.json(bindings);
}));

router.get('/bindings/:bindingId', requirePermission('terminology.read'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'discover');
  const binding = await callManage(provider.discover!.getBinding(req.params.bindingId, stringParam(req, 'bindingVersion')));
  res.json(binding || null);
}));

/** External terminologies the forms refer to, and whether their content is there. */
router.get('/references', requirePermission('terminology.manage'), asyncHandler(async (_req, res) => {
  res.json(await listTerminologyReferences());
}));

router.post('/import', requirePermission('terminology.manage'), requirePermission('terminology.publish'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'import');
  const input = terminologyImportFrom(req.body);
  const result = await callManage(provider.import!(input));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.imported', resourceType: 'terminology', resourceId: input.bindingId || input.namespace, metadata: { provider: provider.id, version: input.version, conceptCount: result.conceptCount } });
  res.status(201).json({ ...result, version: input.version });
}));

// Catalogues from plugins (ICD-10-GM, ...). Without such a plugin the list is empty.
router.get('/sources', requirePermission('terminology.manage'), (_req, res) => {
  res.json({
    sources: pluginRegistry.listTerminologySources().map(({ id, label, description, terms, manual, uploadOnly }) => translated({ id, label, description, terms, manual, ...(uploadOnly ? { uploadOnly } : {}) })),
    providers: terminologyProviderRegistry.list().filter((provider) => provider.capabilities.includes('import')),
  });
});

function resolveSource(req: Request): TerminologySource {
  const source = pluginRegistry.getTerminologySource(String(req.params.id));
  if (!source) throw new HttpError(404, t('Dieser Katalog ist nicht verfügbar. Ist das Plugin eingeschaltet?'), { code: 'unknown-source' });
  return source;
}

/** A source explains itself (publisher unreachable, wrong file, ...); that text is for the person. */
async function callSource<T>(status: number, promise: Promise<T>): Promise<T> {
  try { return await promise; } catch (error) { throw new HttpError(status, error instanceof Error ? error.message : t('Der Katalog konnte nicht gelesen werden.'), { code: 'source-failed' }); }
}

router.get('/sources/:id/versions', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const source = resolveSource(req);
  const provider = resolveProvider(req, 'import');
  const versions = await callSource(502, source.listVersions());
  res.json(await Promise.all(versions.map(async (entry) => ({
    ...entry,
    stored: Boolean(source.bindingId && await provider.discover?.getBinding(source.bindingId, entry.version).catch(() => undefined)),
  }))));
}));

/** Body: `{ version, acceptTerms: true }` to download it, or the file itself. */
router.post('/sources/:id/import', requirePermission('terminology.manage'), requirePermission('terminology.publish'),
  // The full LOINC table file is close to 100 MB.
  express.raw({ type: 'application/octet-stream', limit: '250mb' }), asyncHandler(async (req, res) => {
    const source = resolveSource(req);
    const provider = resolveProvider(req, 'import');
    const uploaded = Buffer.isBuffer(req.body);
    const version = typeof req.body?.version === 'string' ? req.body.version : '';
    if (!uploaded && !version) throw new HttpError(400, t('Bitte eine Version auswählen.'));
    if (!uploaded && req.body.acceptTerms !== true) throw new HttpError(400, t('Bitte zuerst zustimmen: {label}.', { label: t(source.terms.label) }), { code: 'terms-not-accepted' });
    const content = await (uploaded ? callSource(400, source.read(req.body)) : callSource(502, source.download(version)));
    const input = terminologyImportFrom({ ...content, namespace: source.namespace, bindingId: source.bindingId, label: source.label });
    const result = await callManage(provider.import!(input));
    await writeAuditEvent({
      actorUserId: req.principal?.userId, action: 'terminology.imported', resourceType: 'terminology', resourceId: input.bindingId || input.namespace,
      metadata: { provider: provider.id, source: source.id, version: input.version, conceptCount: result.conceptCount, ...(uploaded ? { uploaded } : { acceptedTerms: source.terms.url }) },
    });
    res.status(201).json({ ...result, version: input.version, notes: content.notes });
  }));

router.get('/manage/terminologies', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  res.json(await callManage(provider.manage!.listTerminologies()));
}));

router.post('/manage/terminologies', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  const { id, label } = req.body || {};
  if (typeof id !== 'string' || !id || typeof label !== 'string' || !label) throw new HttpError(400, 'Body must include "id" and "label"');
  const summary = await callManage(provider.manage!.createTerminology({ id, label }));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.created', resourceType: 'terminology', resourceId: summary.bindingId, metadata: { provider: provider.id, label } });
  res.status(201).json(summary);
}));

router.get('/manage/terminologies/:id/concepts', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  res.json(await callManage(provider.manage!.listConcepts(req.params.id)));
}));

router.put('/manage/terminologies/:id/concepts', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  const { concept, expectedRevision } = (req.body || {}) as { concept?: TerminologyConcept; expectedRevision?: string };
  if (!concept || typeof concept.code !== 'string' || !concept.code) throw new HttpError(400, 'Body must include a "concept" with a "code"');
  if (typeof expectedRevision !== 'string' || !expectedRevision) throw new HttpError(400, 'Body must include "expectedRevision" (optimistic locking)');
  const result = await callManage(provider.manage!.upsertConcept(req.params.id, concept, expectedRevision));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.concept.upsert', resourceType: 'terminology', resourceId: req.params.id, metadata: { provider: provider.id, code: concept.code } });
  res.json(result);
}));

router.delete('/manage/terminologies/:id/concepts/:code', requirePermission('terminology.manage'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  const expectedRevision = stringParam(req, 'expectedRevision');
  if (!expectedRevision) throw new HttpError(400, 'Query parameter "expectedRevision" is required (optimistic locking)');
  const result = await callManage(provider.manage!.removeConcept(req.params.id, req.params.code, expectedRevision));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.concept.remove', resourceType: 'terminology', resourceId: req.params.id, metadata: { provider: provider.id, code: req.params.code } });
  res.json(result);
}));

router.post('/manage/terminologies/:id/publish', requirePermission('terminology.publish'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  const summary = await callManage(provider.manage!.publishVersion(req.params.id));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.version.published', resourceType: 'terminology', resourceId: req.params.id, metadata: { provider: provider.id, version: summary.bindingVersion } });
  res.json(summary);
}));

router.post('/manage/terminologies/:id/retire', requirePermission('terminology.publish'), asyncHandler(async (req, res) => {
  const provider = resolveProvider(req, 'manage');
  const { version } = (req.body || {}) as { version?: string };
  if (typeof version !== 'string' || !version) throw new HttpError(400, 'Body must include "version"');
  const summary = await callManage(provider.manage!.retireVersion(req.params.id, version));
  await writeAuditEvent({ actorUserId: req.principal?.userId, action: 'terminology.version.retired', resourceType: 'terminology', resourceId: req.params.id, metadata: { provider: provider.id, version } });
  res.json(summary);
}));

export default router;
