import { Router, type RequestHandler } from 'express';
import prisma from '../db/prisma';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import {
  exportCambio,
  exportFormMappings,
  exportFullForm,
  importFullForm,
} from '../services/formTransferService';
import { BundleImportBlockedError, exportFormBundle, importFormBundle, planFormBundleImport, publishImportedForms } from '../services/formBundleService';
import { hasPermission } from '../services/authorizationService';
import { requireNonEmptyString } from '../validation/formValidation';
import { currentLanguage, formName, getCompositionDefinition, migrateCanonicalFormToV1, t } from 'core';
import { listFhirArrivals, verifyFhirForSubmission } from '../services/fhirVerificationService';
import { compileFormScript } from '../scripting/formScriptCompiler';
import { compileCompositionScript } from '../scripting/compositionScriptCompiler';
import { prepareConnectors } from '../services/formDefinitionPreparation';
import {
  applyTemplateToDraft,
  createEmptyForm,
  generateFormFromTemplate,
  saveDraft,
} from '../services/formDraftService';
import {
  createDraftFromVersion,
  getLatestPublishedVersion,
  listLineageVersions,
  publishFormVersion,
  restoreVersionAsDraft,
  setFormVersionStatus,
} from '../services/formLifecycleService';
import { deriveAuthMode, requirePermission } from '../middleware/auth';
import { getLiveFormOverview, getUnpublishedParts } from '../services/liveFormOverviewService';
import { buildSessionRuntimeContext, clinicalQueryParameters, executeStoredAqlFunctionRecord } from '../services/aqlFunctionService';
import { executeDataWidget } from '../services/dataWidgetService';
import { resolveWidgetPatient } from '../services/patientService';
import { diffRowsSince } from '../services/compositionDataDiff';
import {
  FormScriptAiError,
  formScriptAiRateLimiter,
  generateFormScriptCandidate,
} from '../scripting/formScriptAiService';
import { getRemoteWebTemplate } from '../services/ehrbaseService';
import { auditFormBindings } from 'openehr-engine';

const router = Router();
/** Reading a form and the data shown in it is for everybody who fills in forms, everything else for designers. Checked before a large body is read, too (app.ts). */
export const requireFormPermission: RequestHandler = (req, res, next) => requirePermission(req.method === 'GET' || /\/composition-data$/.test(req.path) ? 'form.execute' : 'form.design')(req, res, next);
router.use(requireFormPermission);

/**
 * Draft autosave concurrency token: the canonical definition's `revision`,
 * wrapped as a single quoted ETag (`"rev-3"`). GET/PUT hand it back to the
 * browser; PUT only accepts exactly that one token in `If-Match` - never a
 * list or a wildcard - so "which revision is this save based on" is
 * unambiguous.
 */
const FORM_REVISION_ETAG_PATTERN = /^"rev-(0|[1-9]\d*)"$/;

function formRevisionEtag(revision: number): string {
  return `"rev-${revision}"`;
}

function ifMatchRevision(ifMatch: string | undefined): number | undefined {
  if (ifMatch === undefined) return undefined;
  const value = ifMatch.trim();
  if (!FORM_REVISION_ETAG_PATTERN.test(value)) {
    throw new HttpError(400, 'If-Match must be a single form revision ETag ("rev-<revision>")', {
      code: 'FORM_IF_MATCH_INVALID',
    });
  }
  return Number(value.slice(5, -1));
}

/** Start page "Live-Formulare": published forms with dependencies and usage. Read-only. */
router.get('/live-overview', asyncHandler(async (_req, res) => {
  res.json(await getLiveFormOverview());
}));

router.get('/', asyncHandler(async (req, res) => {
  // Both optional and additive - an unfiltered, non-summary call behaves
  // exactly as before for existing callers (the Designer's own form list
  // relies on the full shape). `status` and `summary` exist specifically so
  // "what published forms exist" doesn't have to transfer every draft/
  // archived/deleted version's full compiled formScript/sourcemaps just to
  // answer that - a project with real history otherwise blows well past
  // typical response-size limits for what should be a routine listing.
  const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
  const statuses = statusParam ? statusParam.split(',').map((value) => value.trim()).filter(Boolean) : undefined;
  const summary = req.query.summary === 'true';
  const forms = await prisma.form.findMany({
    where: statuses && statuses.length > 0 ? { status: { in: statuses } } : undefined,
    orderBy: { createdAt: 'desc' },
  });
  if (!summary) { res.json(forms); return; }
  res.json(forms.map((form) => {
    const canonical = form.canonical_json as { extensions?: Record<string, unknown> } | null;
    const origin = canonical?.extensions?.['onehr.bundleOrigin'] as Record<string, unknown> | undefined;
    return {
      ...(origin && { bundleOrigin: { lineage: origin.sourceLineageId, version: origin.sourceVersion, checksum: origin.checksum } }),
      id: form.id,
      parent_id: form.parent_id,
      name: formName(form, currentLanguage()),
      version: form.version,
      status: form.status,
      kind: canonical?.extensions?.['watehr.composition'] ? 'composition' : 'form',
      createdAt: form.createdAt,
      updatedAt: form.updatedAt,
    };
  }));
}));

router.post('/', asyncHandler(async (req, res) => {
  const name = req.body?.name === undefined ? 'New Form' : requireNonEmptyString(req.body.name, 'name');
  const form = await createEmptyForm({ name, composition: req.body?.kind === 'composition' });
  res.status(201).json({ message: 'Empty form created', form });
}));

router.post('/:id/apply-template', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const templateId = requireNonEmptyString(req.body?.templateId, 'templateId');
  const form = await applyTemplateToDraft(formId, templateId, ifMatchRevision(req.get('If-Match')));
  res.json({ message: 'Template applied', form });
}));

router.post('/generate-from-template', asyncHandler(async (req, res) => {
  const templateId = requireNonEmptyString(req.body?.templateId, 'templateId');
  const formName = req.body?.formName === undefined ? undefined : requireNonEmptyString(req.body.formName, 'formName');
  const form = await generateFormFromTemplate(templateId, formName);
  res.status(201).json({ message: 'Form generated', form });
}));

/**
 * Executes only AQL functions explicitly referenced by a published Composition.
 * The browser never receives raw AQL nor EHRbase credentials.
 *
 * `since` (optional, epoch ms) supports the frontend's local cache: when
 * given and the block has a timeColumn, the full result is still fetched
 * from EHRbase/the AQL function here (this doesn't skip that query - AQL is
 * arbitrary, author-written text, not something this endpoint can safely
 * rewrite a WHERE clause into), but only rows newer than `since` are sent
 * back, alongside `cachedThrough` (the newest timestamp across the FULL
 * result, not just what's returned) for the client to advance its cursor
 * to. Saves the response payload size and the frontend's own re-render
 * work on every subsequent load of an already-cached widget; it does not
 * reduce EHRbase query load itself.
 */
router.post('/:id/composition-data', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const blockId = requireNonEmptyString(req.body?.blockId, 'blockId');
  const patientId = requireNonEmptyString(req.body?.patient?.id, 'patient.id');
  const since = typeof req.body?.since === 'number' && Number.isFinite(req.body.since) ? req.body.since : undefined;
  const record = await prisma.form.findUnique({ where: { id: formId } });
  if (!record) throw new HttpError(404, 'Composition not found');
  if (record.status !== 'published') throw new HttpError(409, 'Only published compositions can query clinical data');
  const definition = migrateCanonicalFormToV1({ ...(record.canonical_json as any), id: record.id }, record.id);
  const composition = getCompositionDefinition(definition.extensions);
  if (!composition) throw new HttpError(422, 'Form is not a Composition');
  const block = composition.pages.flatMap((page) => page.blocks).find((candidate) => candidate.id === blockId && candidate.type === 'data');
  if (!block || block.type !== 'data') throw new HttpError(404, 'Composition data block not found');
  const patient = {
    ...await resolveWidgetPatient(patientId, req.body?.patient?.namespace),
    ...(typeof req.body?.encounterId === 'string' ? { encounterId: req.body.encounterId } : {}),
  };
  // Narrows a freshly-fetched full row set down to only what's newer than
  // `since`, when the block has a timeColumn to compare by - shared by
  // both the widgetId and aqlFunctionId paths below.
  const diffed = (rows: Record<string, unknown>[]) => diffRowsSince(rows, block.timeColumn, since);
  if (block.widgetId) {
    const result = await executeDataWidget(block.widgetId, patient);
    res.json({ blockId, widget: result.widget, ...(result.actions ? { actions: result.actions } : {}), ...diffed(result.rows) });
    return;
  }
  const aqlFunction = await prisma.aqlFunction.findFirst({ where: { id: block.aqlFunctionId, enabled: true } });
  if (!aqlFunction) throw new HttpError(422, 'The selected AQL function is unavailable');
  const rows = await executeStoredAqlFunctionRecord(aqlFunction, clinicalQueryParameters(aqlFunction.parameters, patient));
  const { rows: newRows, cachedThrough } = diffed(Array.isArray(rows) ? rows : []);
  res.json({ blockId, rows: newRows.slice(0, block.limit || 100), cachedThrough });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, 'Form not found');
  const canonicalForm = migrateCanonicalFormToV1({ ...(form.canonical_json as any), id: form.id }, form.id);
  res.set('ETag', formRevisionEtag(canonicalForm.revision));
  res.json({ ...form, canonical_json: canonicalForm });
}));

/**
 * Checks a Form Section's stored bindings against the CURRENT live state of
 * its source template on EHRbase - not the (possibly stale) local Template
 * row's cached parsed_registry_json, which only refreshes on an explicit
 * re-import. A binding is a snapshot: once EHRbase's own copy of the
 * archetype/template changes (re-versioned, a value set edited), nothing
 * tells an already-built Form Section it's drifted until a real submission
 * fails - or, for the FLAT-composition group-binding class of bug fixed
 * alongside this, doesn't fail loudly at all, it just silently drops data.
 * This is a read-only check; it never modifies the Form Section or the
 * template.
 */
router.get('/:id/audit-bindings', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, 'Form not found');
  const canonicalForm = migrateCanonicalFormToV1({ ...(form.canonical_json as any), id: form.id }, form.id);
  const templateId = canonicalForm.sourceTemplates?.[0]?.id;
  if (!templateId) {
    res.json({ templateId: null, findings: [], message: 'This form has no sourceTemplates entry - nothing to audit against.' });
    return;
  }
  const webTemplate = await getRemoteWebTemplate(templateId);
  const findings = auditFormBindings(canonicalForm, webTemplate?.tree);
  res.json({ templateId, findings });
}));

/**
 * Manual "Jetzt prüfen" action for the FormBuilder "FHIR" tab -
 * searches the FHIR CDR for the resource type the tab shows (without one,
 * for the one saved with the form, FORM_FHIR_MAPPING_EXTENSION_KEY) and
 * returns what's there. Verifies
 * only, never writes - see fhirVerificationService.ts's own doc comment.
 * Callable any time (including against a draft) for on-demand debugging.
 */
router.post('/:id/fhir-verify', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const ehrId = typeof req.body?.ehrId === 'string' ? req.body.ehrId.trim() : '';
  if (!ehrId) throw new HttpError(400, '"ehrId" must be a non-empty string');
  const sessionId = typeof req.body?.sessionId === 'string' && req.body.sessionId.trim() ? req.body.sessionId.trim() : undefined;
  const { resourceType } = req.body ?? {};
  if (resourceType !== undefined && !(typeof resourceType === 'string' && /^[A-Z][A-Za-z]{1,63}$/.test(resourceType))) throw new HttpError(400, t('resourceType muss der Name einer FHIR-Ressource sein, zum Beispiel Observation.'));
  res.json(await verifyFhirForSubmission(formId, ehrId, { sessionId, operation: 'verify-manual', ...(resourceType ? { resourceType } : {}) }));
}));

/** What the automatic check after every submit found out lately. */
router.get('/:id/fhir-arrivals', requirePermission('form.design'), asyncHandler(async (req, res) => {
  res.json(await listFhirArrivals(requireNonEmptyString(req.params.id, 'id')));
}));

/**
 * Same context a real launched Form Session would carry (context.composition,
 * context.aql from the form's imported AqlFunctions) - but computed ad hoc
 * against a designer-supplied patient/EHR, without creating a FormSession
 * row. Powers FormBuilder.tsx's Preview tab ("Test-Patient für
 * AQL-Vorbelegung"), so a designer can see beforeLoad prefill scripts run
 * against real data before ever launching the form for a real patient.
 * See docs/features/aql-prefill.md.
 */
router.post('/:id/preview-context', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) throw new HttpError(404, 'Form not found');
  const definition = migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id);
  const patientId = typeof req.body?.patientId === 'string' && req.body.patientId.trim() ? req.body.patientId.trim() : 'preview';
  const patientNamespace = typeof req.body?.patientNamespace === 'string' && req.body.patientNamespace.trim() ? req.body.patientNamespace.trim() : undefined;
  const ehrId = typeof req.body?.ehrId === 'string' && req.body.ehrId.trim() ? req.body.ehrId.trim() : undefined;
  const context = await buildSessionRuntimeContext(
    { id: stored.id, version: stored.version, definition },
    {
      mode: 'prefill',
      patientId,
      ...(patientNamespace ? { patientNamespace } : {}),
      ...(ehrId ? { ehrId } : {}),
      sessionId: 'preview',
      userId: req.principal?.userId || 'anonymous',
      authMode: deriveAuthMode(req.principal?.authSource),
    },
  );
  res.json(context);
}));

router.post('/:id/script/check', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  if (typeof req.body?.source !== 'string') throw new HttpError(400, '"source" must be a string');
  const source = req.body.source;
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) throw new HttpError(404, 'Form not found');
  const allowedOperations = req.body?.allowedOperations === undefined
    ? undefined
    : Array.isArray(req.body.allowedOperations)
      ? req.body.allowedOperations.filter((item: unknown): item is string => typeof item === 'string')
      : (() => { throw new HttpError(400, '"allowedOperations" must be a string array'); })();
  const definition = prepareConnectors(
    migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id),
    allowedOperations,
  );
  const result = compileFormScript(definition, source);
  res.json(result);
}));

router.post('/:id/composition-script/check', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  if (typeof req.body?.source !== 'string') throw new HttpError(400, '"source" must be a string');
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) throw new HttpError(404, 'Form not found');
  const definition = migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id);
  const composition = getCompositionDefinition(definition.extensions);
  if (!composition) throw new HttpError(422, 'Form is not a Composition');
  res.json(compileCompositionScript(composition, req.body.source));
}));

router.post('/:id/script/generate', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  if (typeof req.body?.source !== 'string') throw new HttpError(400, '"source" must be a string');
  if (typeof req.body?.instruction !== 'string') throw new HttpError(400, '"instruction" must be a string');
  const allowedOperations = req.body?.allowedOperations === undefined
    ? undefined
    : Array.isArray(req.body.allowedOperations)
      ? req.body.allowedOperations.filter((item: unknown): item is string => typeof item === 'string')
      : (() => { throw new HttpError(400, '"allowedOperations" must be a string array'); })();
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) throw new HttpError(404, 'Form not found');

  const userId = req.principal?.userId || 'anonymous';
  const definition = prepareConnectors(
    migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id),
    allowedOperations,
  );
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.once('aborted', abort);
  const startedAt = Date.now();
  try {
    formScriptAiRateLimiter.assertAllowed(`${userId}:${formId}`);
    const candidate = await generateFormScriptCandidate(
      definition,
      req.body.source,
      req.body.instruction,
      undefined,
      controller.signal,
    );
    console.info('[FORM SCRIPT AI]', {
      durationMs: Date.now() - startedAt,
      valid: candidate.valid,
      status: 'success',
    });
    res.json(candidate);
  } catch (error) {
    console.warn('[FORM SCRIPT AI]', {
      durationMs: Date.now() - startedAt,
      status: controller.signal.aborted ? 'aborted' : 'error',
    });
    if (error instanceof FormScriptAiError) {
      throw new HttpError(error.status, error.message, {
        code: error.code,
        messages: [{
          severity: 'error',
          code: error.code,
          path: 'formScript.ai',
          message: error.message,
        }],
      });
    }
    throw error;
  } finally {
    req.removeListener('aborted', abort);
  }
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  // Parsed and checked before any hook runs: a save based on a revision that
  // is no longer persisted must not invoke plugin hooks at all.
  const expectedRevision = ifMatchRevision(req.get('If-Match'));
  const form = await saveDraft(formId, req.body, expectedRevision);
  // Derived from the record actually persisted (a third save may already have
  // bumped it again) so the ETag always describes the returned body.
  const persistedRevision = (form.canonical_json as any)?.revision;
  if (typeof persistedRevision === 'number') res.set('ETag', formRevisionEtag(persistedRevision));
  res.json(form);
}));

// QA review finding: 'form.publish' was defined in authorizationService.ts's
// ROLE_PERMISSIONS.ADMIN and included in the dev principal, but never
// actually passed to requirePermission() anywhere - publish/archive/
// delete/restore were gated only by the router-level 'form.design' check
// above, same as ordinary editing. Only harmless today because the
// two-role model (USER/ADMIN) always grants both together; the permission
// model implied finer-grained control that didn't actually exist. Stacked
// on top of (not instead of) the router-level 'form.design' check.
export { nextDraftVersion, nextPublishedVersion } from '../services/formLifecycleService';

/** Drafts that have to be published together with this form: `[{ id, name }]`, in order. */
router.get('/:id/unpublished-parts', asyncHandler(async (req, res) => {
  res.json(await getUnpublishedParts(requireNonEmptyString(req.params.id, 'id')));
}));

router.post('/:id/publish', requirePermission('form.publish'), asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const form = await publishFormVersion(formId, ifMatchRevision(req.get('If-Match')));
  res.json({ message: 'Form published', form });
}));

router.post('/:id/create-draft', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const draft = await createDraftFromVersion(formId, ifMatchRevision(req.get('If-Match')));
  res.status(201).json({ message: 'Draft created', form: draft });
}));

router.post('/:id/restore', requirePermission('form.publish'), asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const restoredDraft = await restoreVersionAsDraft(formId, ifMatchRevision(req.get('If-Match')));
  res.status(201).json({ message: 'Restored as new draft', form: restoredDraft });
}));

router.post('/:id/archive', requirePermission('form.publish'), asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const archived = await setFormVersionStatus(formId, 'archived', ifMatchRevision(req.get('If-Match')));
  res.json({ message: 'Form archived', form: archived });
}));

router.post('/:id/delete', requirePermission('form.publish'), asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  const deleted = await setFormVersionStatus(formId, 'deleted', ifMatchRevision(req.get('If-Match')));
  res.json({ message: 'Form deleted', form: deleted });
}));

router.get('/parent/:parentId/latest-published', asyncHandler(async (req, res) => {
  const parentId = requireNonEmptyString(req.params.parentId, 'parentId');
  res.json(await getLatestPublishedVersion(parentId));
}));

router.get('/parent/:parentId/versions', asyncHandler(async (req, res) => {
  const parentId = requireNonEmptyString(req.params.parentId, 'parentId');
  res.json(await listLineageVersions(parentId));
}));

router.get('/:id/export/cambio', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  res.json(await exportCambio(formId));
}));

router.get('/:id/export/mappings', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  res.json(await exportFormMappings(formId));
}));

router.get('/:id/export/full', asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  res.json(await exportFullForm(formId));
}));

router.post('/import/full', asyncHandler(async (req, res) => {
  const form = await importFullForm(req.body);
  res.status(201).json({ message: 'Form imported', form });
}));

// Komplett-Paket (bundleVersion 2.0, with earlier versions 2.1) - see services/formBundleService.ts and
// docs/form-bundles.md. The export carries script code, so it needs
// form.design even though it is a GET.
router.get('/:id/export/bundle', requirePermission('form.design'), asyncHandler(async (req, res) => {
  const formId = requireNonEmptyString(req.params.id, 'id');
  res.json(await exportFormBundle(formId, undefined, { earlierVersions: req.query.earlierVersions === 'true' }));
}));

router.post('/import/bundle/plan', asyncHandler(async (req, res) => {
  res.json(await planFormBundleImport(req.body));
}));

router.post('/import/bundle', asyncHandler(async (req, res) => {
  const plan = await planFormBundleImport(req.body);
  const createsTerminology = plan.entries.some((entry) => entry.type === 'terminology' && entry.action === 'create');
  if (createsTerminology && !(req.principal && hasPermission(req.principal, 'terminology.manage') && hasPermission(req.principal, 'terminology.publish'))) {
    throw new HttpError(403, t('Das Paket legt Terminologien an - dafür ist die Berechtigung terminology.manage/terminology.publish nötig.'));
  }
  const publish = req.query.publish === 'true';
  if (publish && !(req.principal && hasPermission(req.principal, 'form.publish'))) throw new HttpError(403, t('Für das direkte Veröffentlichen ist die Berechtigung form.publish nötig.'));
  try {
    const result = await importFormBundle(req.body);
    const publication = publish ? await publishImportedForms(result) : undefined;
    res.status(201).json({ message: 'Bundle imported', ...result, ...(publication ? { publication } : {}) });
  } catch (error) {
    if (error instanceof BundleImportBlockedError) return res.status(error.status).json({ error: error.message, ...(error.details || {}), plan: error.plan });
    throw error;
  }
}));

export default router;
