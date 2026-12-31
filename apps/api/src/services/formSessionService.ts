import { t } from 'core';
import { withTransactionLock } from '../db/transactionLock';
import { errorOrigin } from '../middleware/diagnostics';
import { randomUUID } from 'node:crypto';
import prisma from '../db/prisma';
import type { Prisma } from '@prisma/client';
import {
  COMPOSITION_EXTENSION_KEY,
  isFormRuntimeMode,
  isFormSessionStatus,
  isFormSessionChangeType,
  validateRuntimeValues,
  type CanonicalForm,
  type FormDataProviderContext,
  type FormDefinitionV1,
  type FormRuntimeMode,
  type FormSession,
  type FormSessionChangeType,
  type FormSessionLifecycleState,
  type FormSessionMessage,
  type FormSessionPatchInput,
  type FormSessionValues,
  type RuntimeValues,
  type SessionValidationIssue,
  type WidgetActions,
  type WidgetTake,
  applyWidgetTake,
  type DocumentSelection,
  isBlockingIssue,
  sectionBehavior,
} from 'core';
import { HttpError } from '../middleware/errorHandler';
import {
  assertOwner,
  assertSessionIsEditable,
  assertWithdrawable,
  assertWritableMode,
  writeReference,
  persistedMode,
  persistedStatus,
  submitChangeType,
  transitionStatus,
} from './formSessionLifecycle';
import { isObject, publicSession, sameJson, sessionValues, type FormSessionRow } from './formSessionRecord';
import type { SessionActor } from './formSessionLifecycle';
import type { ResolvedSessionPatient } from './formSessionRecord';

import { migrateCanonicalFormToV1 } from 'core';
import { getOpenEhrFormOptions } from 'openehr-engine';
import { checkCodes } from './codeCheckService';
import { getDataProvider } from './dataProviderRegistry';
import { commitSubmission, mapProviderError, pushDraftToProvider, withdrawComposition } from './formSessionCdrWriter';
import { hasPinnedSections, compositionUidFromReference } from './formIdentity';
import { assertDocumentNotOpen, assertNotTakenOver, assertWidgetAction, compositionBlock, formDefinition, resolveWidgetTake } from './widgetActionService';
import { recordCompositionVersionEvent, recordCompositionVersionEventInTransaction } from './compositionVersionEvents';
import { getConfig, resolveSessionAlwaysNew } from './configService';
import { pluginRegistry } from '../plugins/pluginRegistry';
import type { JsonObject, PluginHookName, PluginHookResult } from 'plugin-api';
import { isAmbiguousPatient, resolvePatientReference } from './patientService';
import { recordPostCommitSteps, startPostCommitSteps } from './postCommitSteps';
import { buildSessionRuntimeContext } from './aqlFunctionService';

export type { SessionActor } from './formSessionLifecycle';
export type { ResolvedSessionPatient } from './formSessionRecord';

export interface CreateSessionInput {
  formId: string;
  patientId: string;
  patientNamespace?: string;
  values?: FormSessionValues;
  mode?: FormRuntimeMode;
  providerId?: string;
  providerReference?: string;
  /** Skips the resumable-session reuse below and always creates a fresh one -
   * only meaningful for edit/prefill (create/view never reuse regardless). */
  forceNew?: boolean;
  /** Required when formId names a bare Form Section - see
   * assertFormSectionLaunchAllowed below. */
  compositionContext?: {
    compositionSessionId: string;
    blockId: string;
  };
  /** The document a widget's take-over action starts from. Its values are
   * read here, never accepted from the caller. */
  takeFrom?: string;
  encounterId?: string;
}
type SessionHookInput = {
  name: PluginHookName;
  formId: string;
  // A form definition (FormDefinitionV1/CanonicalForm) is a closed interface
  // with no index signature, so it doesn't structurally satisfy
  // Record<string, unknown> despite being safe to pass through opaquely -
  // `object` is the honest type for "passed through to the plugin hook
  // boundary, never read directly here" (grep confirms `input.form` is
  // never destructured in this file, only forwarded).
  form: object;
  data: Record<string, unknown>;
  patientId: string;
  sessionId?: string;
  actor: SessionActor;
  metadata?: Record<string, unknown>;
};

async function runSessionHook(input: SessionHookInput) {
  return pluginRegistry.runHook(input.name, {
    formId: input.formId,
    patientId: input.patientId,
    sessionId: input.sessionId,
    userId: input.actor.userId,
    // PluginHookContext.form/data/metadata are the generic plugin-facing
    // JsonObject contract - genuinely JSON-safe at runtime (no functions/
    // Dates), but not something TS can verify structurally from
    // Record<string, unknown>, hence the explicit unknown-bridged cast
    // rather than a bare `any` that would silently swallow real mistakes.
    form: input.form as unknown as JsonObject,
    data: input.data as unknown as JsonObject,
    // No plugin's own settings are injected here - every hook handler
    // already has its own `context` (from `activate(context)`) in closure
    // scope, and `context.getSettings()` reads that exact plugin's own
    // persisted settings directly, generically, for any plugin, not just
    // one hardcoded by id. See `[[hardcoded-example-plugin-settings-fix]]`.
    metadata: {
      ...(input.metadata || {}),
      authMode: input.actor.authMode,
    } as unknown as JsonObject,
  });
}

function messagesFromHook(result: PluginHookResult): FormSessionMessage[] {
  const messages = result.notices || [
    ...(result.warnings || []),
    ...(result.errors || []).map((error) => ({ severity: 'error' as const, path: error.path, message: error.message })),
  ];
  const normalized: FormSessionMessage[] = messages.map((message) => ({ severity: message.severity, message: message.message, ...(('code' in message && message.code) ? { code: message.code } : {}), ...(message.path ? { path: message.path } : {}) }));
  if (result.stop && !normalized.some((message) => message.severity === 'error')) normalized.push({ severity: 'error', code: 'PLUGIN_STOPPED', message: result.stopMessage || t('Plugin hat den Vorgang angehalten.') });
  return normalized;
}

function messagesFromProvider(result: unknown): FormSessionMessage[] {
  if (!isObject(result)) return [];
  const metadata = isObject(result.metadata) ? result.metadata : undefined;
  const response = metadata && isObject(metadata.response) ? metadata.response : undefined;
  if (!response) return [];
  const raw = Array.isArray(response.notices) ? response.notices : [];
  return raw.filter(isObject).map((item) => {
    const severity = item.severity === 'error' || item.severity === 'warning' ? item.severity : 'info';
    return { severity, message: typeof item.message === 'string' ? item.message : t('n8n Workflow beendet.'), ...(typeof item.code === 'string' ? { code: item.code } : {}), ...(typeof item.path === 'string' ? { path: item.path } : {}) };
  });
}

function dataFromProvider(result: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  if (!isObject(result)) return fallback;
  const metadata = isObject(result.metadata) ? result.metadata : undefined;
  const response = metadata && isObject(metadata.response) ? metadata.response : undefined;
  return response && isObject(response.data) ? response.data : fallback;
}
function throwHookErrors(name: PluginHookName, result: PluginHookResult): void {
  const messages = messagesFromHook(result);
  const errors = messages.filter((message) => message.severity === 'error');

  if (result.stop || errors.length > 0) {
    const reason = result.stopMessage || errors.map((error) => error.message).join('; ') || t('Plugin hat den Vorgang angehalten.');
    throw new HttpError(422, `Plugin ${name}: ${reason}`, { messages });
  }
}

async function runRequiredHook(input: SessionHookInput): Promise<{ data: Record<string, unknown>; messages: FormSessionMessage[] }> {
  const result = await runSessionHook(input);
  throwHookErrors(input.name, result);
  return { data: isObject(result.data) ? result.data : input.data, messages: messagesFromHook(result) };
}

async function runBestEffortHook(input: SessionHookInput): Promise<{ data: Record<string, unknown>; messages: FormSessionMessage[] }> {
  const result = await runSessionHook(input);
  const messages = messagesFromHook(result);
  if (messages.some((message) => message.severity === 'error')) console.warn('[PLUGIN] Lifecycle hook completed with errors');
  return { data: isObject(result.data) ? result.data : input.data, messages };
}

async function formForSession(record: Pick<FormSessionRow, 'formId'>): Promise<FormDefinitionV1> {
  const form = await prisma.form.findUnique({ where: { id: record.formId } });
  if (!form) throw new HttpError(404, 'Form definition not found');
  return migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id);
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new HttpError(400, `${field} is required`);
  return value.trim();
}

async function resolveSessionPatient(
  patientId: string,
  patientNamespace?: string | null,
): Promise<ResolvedSessionPatient> {
  const patient = await resolvePatientReference(patientId, patientNamespace || undefined);
  if (!patient) {
    return {
      patientId,
      ...(patientNamespace ? { patientNamespace } : {}),
    };
  }
  return {
    patientId: patient.patientId,
    patientNamespace: patient.patientNamespace,
    ehrId: patient.ehrId,
    id: patient.id,
    origin: patient.origin,
  };
}

/**
 * The same for showing or keeping a draft. A draft without a namespace whose number
 * several patients have stays readable, but is linked to none of them; reading from
 * and writing to the clinical data store go through resolveSessionPatient and stop.
 */
async function patientForDisplay(record: Pick<FormSessionRow, 'patientId' | 'patientNamespace'>): Promise<ResolvedSessionPatient> {
  try { return await resolveSessionPatient(record.patientId, record.patientNamespace); }
  catch (error) {
    if (!isAmbiguousPatient(error)) throw error;
    return { patientId: record.patientId };
  }
}

function providerContext(
  patient: ResolvedSessionPatient,
  sessionId: string | undefined,
  actor: SessionActor,
  mode: FormRuntimeMode,
): FormDataProviderContext {
  return {
    mode,
    patientId: patient.patientId,
    ...(patient.patientNamespace ? { patientNamespace: patient.patientNamespace } : {}),
    ...(patient.ehrId ? { ehrId: patient.ehrId } : {}),
    ...(sessionId ? { sessionId } : {}),
    userId: actor.userId,
    authMode: actor.authMode,
  };
}

/**
 * A bare Form Section (kind "form" - no `watehr.composition` extension) can
 * never be launched standalone for a patient; real-world clinical workflows
 * launch a document (a Form/Composition), not a bare building block, and a
 * standalone Form Section session also has nowhere to hang shared/general
 * data or widgets the way a Composition's own wrapper does. It must instead
 * be attached as a block of an already-started Composition session.
 *
 * `compositionContext` is never trusted at face value - a client claiming
 * it doesn't make it true. It's independently re-verified here against the
 * referenced CompositionSession (must exist, must belong to this actor) and
 * its Composition's own block list (the named block must exist and must
 * itself reference this exact formId), so this can't be bypassed by simply
 * inventing plausible-looking ids.
 */
/** True when two form ids refer to the same Form Section/Composition
 * lineage - either literally the same row, or one/both are older/newer
 * siblings sharing the same parent_id. create_form_draft + publish_form
 * archives the currently-published row and mints a brand-new row id under
 * the same parent_id on every republish - so anywhere a Composition's own
 * stored block config (a formId snapshot from whenever the block was
 * authored) needs checking against a form/session that's since been
 * resolved to ITS current published sibling, a raw `===` comparison
 * rejects every such launch the moment the Form Section republishes.
 * Confirmed live (2026-09-02) against "Patientenstammdaten"/"Person
 * (Basis)": launchForm's latest-published resolution alone wasn't enough -
 * this same exact-id assumption also lived here and in
 * compositionSessionService's attachCompositionChild. */
export async function formsShareLineage(formIdA: string, formIdB: string): Promise<boolean> {
  if (formIdA === formIdB) return true;
  const [formA, formB] = await Promise.all([
    prisma.form.findUnique({ where: { id: formIdA } }),
    prisma.form.findUnique({ where: { id: formIdB } }),
  ]);
  const parentA = formA?.parent_id || formIdA;
  const parentB = formB?.parent_id || formIdB;
  return parentA === parentB;
}

/** The section of a form that saved this document there, in whichever version. */
export async function savedSection(
  parent: { childSessions: unknown; childSessionGroups?: unknown }, blockId: string | null | undefined, reference: string | null | undefined,
): Promise<FormSessionRow | undefined> {
  const uid = compositionUidFromReference(reference || undefined);
  if (!uid || !blockId) return undefined;
  const single = isObject(parent.childSessions) ? parent.childSessions[blockId] : undefined;
  const several = isObject(parent.childSessionGroups) ? parent.childSessionGroups[blockId] : undefined;
  const ids = [single, ...(Array.isArray(several) ? several : [])].filter((id): id is string => typeof id === 'string');
  const rows = ids.length ? await prisma.formSession.findMany({ where: { id: { in: ids }, status: 'submitted' } }) : [];
  return rows.find((row) => compositionUidFromReference(row.providerReference || undefined) === uid);
}

/** What was saved with one version of a section is only changed with that version. */
export const otherSectionVersion = () => new HttpError(409, t('Dieser Formularteil wurde mit einer anderen Version gespeichert und lässt sich nur mit dieser ändern. Bitte in der Patientenakte am Formularteil „Bearbeiten“ wählen.'), { code: 'FORM_VERSION_MISMATCH' });

async function assertFormSectionLaunchAllowed(
  form: { id: string; parent_id: string | null; canonical_json: unknown; status: string },
  compositionContext: CreateSessionInput['compositionContext'],
  mode: FormRuntimeMode,
  actor: SessionActor,
  patient: { patientId: string; patientNamespace?: string | null; ehrId?: string | null },
  providerReference?: string,
  takeFrom?: string,
): Promise<WidgetActions | undefined> {
  const isComposition = Boolean(
    (form.canonical_json as { extensions?: Record<string, unknown> } | null)?.extensions?.['watehr.composition'],
  );
  if (isComposition) {
    if (form.status !== 'published') throw new HttpError(409, 'Only published forms can be launched');
    return;
  }
  if (!compositionContext?.compositionSessionId || !compositionContext?.blockId) {
    throw new HttpError(
      409,
      'This is a Form Section, not a Form. Form Sections cannot be launched directly for a patient - launch or resume the Form (Composition) that wraps it instead.',
    );
  }
  const parent = await prisma.compositionSession.findUnique({ where: { id: compositionContext.compositionSessionId } });
  if (!parent) throw new HttpError(404, 'Referenced composition session not found');
  if (parent.userId !== actor.userId) {
    throw new HttpError(403, 'You do not have access to this composition session');
  }
  if ((parent.patientId && parent.patientId !== patient.patientId)
    || (parent.patientNamespace && parent.patientNamespace !== patient.patientNamespace)
    || (parent.ehrId && patient.ehrId && parent.ehrId !== patient.ehrId)) {
    throw new HttpError(422, 'Patient does not match the composition session');
  }
  const parentForm = await prisma.form.findUnique({ where: { id: parent.compositionFormId } });
  if (!parentForm) throw new HttpError(404, 'Composition not found');
  const block = compositionBlock(parentForm, compositionContext.blockId);
  const saved = mode === 'edit' ? await savedSection(parent, compositionContext.blockId, providerReference) : undefined;
  if (saved && saved.formId !== form.id) throw otherSectionVersion();
  if (block?.type === 'data') {
    if (form.status !== 'published' && !saved) throw new HttpError(409, 'Only released sections can be launched');
    const actions = await assertWidgetAction(block, form, mode, parent.mode, providerReference, takeFrom);
    if (mode === 'edit') await assertDocumentNotOpen(parent, providerReference);
    if (takeFrom) await assertNotTakenOver(parent, takeFrom);
    return actions;
  }
  const modeMatches = block?.type === 'form' && block.mode ? mode === sectionBehavior(block, parent.mode).mode : (parent.mode === 'view') === (mode === 'view');
  if (!modeMatches) throw new HttpError(403, 'Session mode does not match the composition');
  const pinned = hasPinnedSections(parentForm);
  if (form.status !== 'published' && !((pinned || saved) && form.status === 'archived')) {
    throw new HttpError(409, 'Only released sections can be launched');
  }
  if (!block || block.type !== 'form' || (pinned ? block.formId !== form.id : !(await formsShareLineage(block.formId, form.id)))) {
    throw new HttpError(422, 'This Form Section is not a block of the referenced composition session');
  }
}

/**
 * The values of a new document taken over from a stored one, and the exact
 * version they came from. The provider checks that the document belongs to
 * this patient and to the form the mapping was made for.
 */
async function takeOver(actions: WidgetActions & { take: WidgetTake }, reference: string, patient: ResolvedSessionPatient, actor: SessionActor, encounterId?: string): Promise<{ values: FormSessionValues; reference: string }> {
  const caseId = typeof encounterId === 'string' ? encounterId.trim() || undefined : undefined;
  const { source, unavailable } = await resolveWidgetTake(actions, caseId);
  if (!source) throw new HttpError(422, unavailable || t('Übernehmen ist nicht möglich.'));
  const definition = formDefinition(source);
  const providerId = definition.settings?.submission?.providerId || 'ehrbase';
  // Read like an edit: that resolves to the document's current version and
  // refuses a withdrawn one.
  const { result, values } = await readFromProvider({
    session: { patientId: patient.patientId, values: {} },
    context: providerContext(patient, undefined, actor, 'edit'),
    provider: getDataProvider(providerId),
    form: { id: source.id, version: source.version, definition },
  }, actor, providerId, { reference });
  if (!result.reference) throw new HttpError(502, t('Das Dokument konnte nicht gelesen werden.'));
  // The user decided on what the list showed, not on a newer version.
  if (reference.includes('::') && result.reference !== reference) {
    throw new HttpError(409, t('Das Dokument wurde inzwischen geändert. Die Liste wird aktualisiert, bitte prüfen und erneut übernehmen.'), { code: 'SOURCE_OUTDATED' });
  }
  const taken = applyWidgetTake(actions.take, values as RuntimeValues, caseId);
  if (!actions.take.fields.some((field) => field.from && taken[field.to] !== undefined)) throw new HttpError(422, t('Das Dokument enthält keine Angaben, die übernommen werden können.'));
  return { values: taken as FormSessionValues, reference: result.reference };
}

export async function createFormSession(input: CreateSessionInput, actor: SessionActor): Promise<FormSession> {
  const formId = requiredText(input.formId, 'formId');
  const requestedPatientId = requiredText(input.patientId, 'patientId');
  const patient = await resolveSessionPatient(
    requestedPatientId,
    typeof input.patientNamespace === 'string' ? input.patientNamespace.trim() || undefined : undefined,
  );
  // Adding a form to a patient is the "this patient is really being used in
  // Forms now" moment - an imported-from-EHRbase stub graduates to native
  // here and stays native from then on (syncPatientsFromEhrbase never
  // downgrades it back).
  if (patient.id && patient.origin === 'imported') {
    await prisma.patient.update({ where: { id: patient.id }, data: { origin: 'native' } });
  }
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form) throw new HttpError(404, 'Form not found');
  const mode = input.mode === undefined ? 'create' : input.mode;
  if (!isFormRuntimeMode(mode)) throw new HttpError(400, 'mode must be create, edit, view, or prefill');

  const takeFrom = input.takeFrom === undefined ? undefined : requiredText(input.takeFrom, 'takeFrom');
  const actions = await assertFormSectionLaunchAllowed(form, input.compositionContext, mode, actor, patient, input.providerReference, takeFrom);
  if (takeFrom && !actions?.take) throw new HttpError(422, 'Only a widget with this action can take a document over');
  const taken = takeFrom && actions?.take ? await takeOver({ ...actions, take: actions.take }, takeFrom, patient, actor, input.encounterId) : undefined;
  const startValues = taken?.values ?? input.values ?? {};

  // Editing (or resuming a prefill of) something that already exists should
  // never spawn a second, disconnected editing attempt at the same
  // composition just because the user opened it again - unlike `create`,
  // where every launch is deliberately a brand-new clinical event and must
  // keep creating fresh sessions. Reuse is scoped to this user's own,
  // still-open (non-terminal) sessions for the same form+patient+mode; when
  // a specific composition is targeted (providerReference), it's matched by
  // base composition uid, not the full versioned reference (which changes
  // on every save) or object identity/string format.
  // A form authored with storageStrategy 'always_new' opts out of this
  // reuse entirely (e.g. a vitals check filled several times a day, where
  // every launch is its own clinical moment even in edit mode) - the same
  // per-launch override forceNew already provides, just as the form's own
  // default instead of something every caller has to remember to pass.
  // Unset defers to the connection-wide sessionReuseDefault (see
  // resolveSessionAlwaysNew), itself defaulting to 'reuse' - unchanged
  // behavior for every form that sets nothing.
  const alwaysNew = resolveSessionAlwaysNew(getOpenEhrFormOptions(form.canonical_json as unknown as CanonicalForm).storageStrategy, getConfig().sessionReuseDefault);
  let findReusable: ((db: Prisma.TransactionClient) => Promise<FormSessionRow | undefined>) | undefined;
  if ((mode === 'edit' || mode === 'prefill') && !input.forceNew && !alwaysNew) {
    if (input.compositionContext?.compositionSessionId && input.compositionContext?.blockId) {
      // A Form-Section-as-block launch (compositionContext present) must
      // scope reuse to THIS block's own already-attached session, never the
      // broader patient+formId+mode search below - a Composition can wire
      // the very same Form Section into two different blocks (e.g.
      // Anamnese's "Diagnose 1"/"Diagnose 2" both on "Kodierte Diagnose",
      // one instance per diagnosis), and those are separate clinical
      // entries that must never collapse into one shared session. Confirmed
      // live: without this, block-diagnosis-2's prefill launch reused
      // block-diagnosis-1's freshly-created session (broad search matched
      // on formId+patientId+userId+mode alone, with no block awareness),
      // silently overwriting Diagnose 1's value with Diagnose 2's, and the
      // resulting duplicate operation against one FormSession then failed
      // save-time as a real EHRbase version conflict (both "blocks"
      // committing the same composition with the same stale
      // preceding_version_uid).
      const parent = await prisma.compositionSession.findUnique({ where: { id: input.compositionContext.compositionSessionId } });
      const childSessions = parent?.childSessions as Record<string, unknown> | null | undefined;
      const attachedId = childSessions && typeof childSessions === 'object' ? childSessions[input.compositionContext.blockId] : undefined;
      if (typeof attachedId === 'string') {
        const attached = await prisma.formSession.findUnique({ where: { id: attachedId } });
        if (attached && attached.formId === formId && attached.mode === mode && attached.status !== 'submitted' && attached.status !== 'cancelled') {
          return publicSession(attached, undefined, patient);
        }
      }
      // No (valid) session attached to this exact block yet - fall through
      // to create a brand-new one below. Never fall back to the broad
      // search: that would risk grabbing a different block's or a
      // different composition's session for the same Form Section.
    } else {
      const targetCompositionUid = compositionUidFromReference(input.providerReference);
      findReusable = async db => {
        const candidates = await db.formSession.findMany({
          where: {
            formId,
            patientId: patient.patientId,
            patientNamespace: patient.patientNamespace || null,
            userId: actor.userId,
            mode,
            status: { notIn: ['submitted', 'cancelled'] },
          },
          orderBy: { updatedAt: 'desc' },
        });
        return targetCompositionUid
          ? candidates.find((candidate) => {
            const candidateUid = compositionUidFromReference(candidate.providerReference) || compositionUidFromReference(candidate.draftReference);
            return candidateUid === targetCompositionUid;
          })
          : candidates[0];
      };
      const reusable = await findReusable(prisma);
      if (reusable) return publicSession(reusable, undefined, patient);
    }
  }

  // Prepare external data outside the transaction. Recheck after acquiring
  // the lock so concurrent launches only see a fully initialized session.
  const id = randomUUID();
  const definition = migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id);
  const context = providerContext(patient, id, actor, mode);
  const loadedContext = await buildSessionRuntimeContext(
    { id: form.id, version: form.version, definition },
    context,
  );
  // Only for a section has the composed form around it been checked above.
  const section = COMPOSITION_EXTENSION_KEY in definition.extensions ? undefined : input.compositionContext;
  const create = (db: Prisma.TransactionClient) => db.formSession.create({ data: {
    id,
    formId,
    formVersion: form.version,
    mode,
    patientId: patient.patientId,
    patientNamespace: patient.patientNamespace || null,
    userId: actor.userId,
    authMode: actor.authMode,
    compositionSessionId: section?.compositionSessionId || null,
    blockId: section?.blockId || null,
    status: 'draft',
    values: startValues as unknown as Prisma.InputJsonValue,
    // Every other mode only knows its starting point after loading.
    ...(mode === 'create' ? { baseValues: startValues as unknown as Prisma.InputJsonValue } : {}),
    ...(taken ? { sourceReference: taken.reference } : {}),
    validation: [] as unknown as Prisma.InputJsonValue,
    runtimeContext: loadedContext as unknown as Prisma.InputJsonValue,
    revision: 0,
    providerId: input.providerId || null,
    providerReference: input.providerReference || null,
  } });
  const lookup = findReusable;
  const record = lookup
    ? await withTransactionLock(JSON.stringify(['session', formId, patient.patientId, patient.patientNamespace || null, actor.userId, mode]),
        async tx => (await lookup(tx)) ?? create(tx))
    : await create(prisma);
  return publicSession(record, undefined, patient);
}

export async function getFormSession(id: string, actor: SessionActor): Promise<FormSession> {
  const sessionId = requiredText(id, 'id');
  const record = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!record) throw new HttpError(404, 'Form session not found');
  assertOwner(record, actor);
  const patient = await patientForDisplay(record);
  return publicSession(record, undefined, patient);
}

export async function listFormSessions(actor: SessionActor, patientId?: string, formId?: string, parentFormId?: string, patientNamespace?: string): Promise<FormSession[]> {
  // parentFormId matches every published version of one Form Section
  // (formId only ever matches the exact version a session was attached
  // under). "Aus vorheriger Dokumentation übernehmen" (LiveForm.tsx) needs
  // this: a Form Section gets republished routinely, which mints a new
  // Form.id every time - without resolving across the whole parent_id
  // lineage, a prior entry submitted under an older version silently
  // stops showing up as "previous documentation" the moment a newer
  // version is published, even though it's the same clinical concept.
  const versionIds = parentFormId
    ? (await prisma.form.findMany({ where: { parent_id: parentFormId }, select: { id: true } })).map((row) => row.id)
    : undefined;
  const formFilter = versionIds ? { formId: { in: versionIds } } : formId ? { formId } : {};
  // A caller may reasonably pass the internal registry id, the ehrId, or
  // the external MRN here - every other patient-identifying parameter in
  // this API (launch_form, start_composition_session, ...) already accepts
  // any of the three via resolvePatientReference(); FormSession.patientId
  // itself is only ever stored as the external MRN, so resolve whatever was
  // passed down to that same canonical value before filtering, instead of
  // silently returning an empty list for two of the three valid forms.
  const selected = patientId ? await resolvePatientReference(patientId, patientNamespace) : undefined;
  const resolvedPatientId = selected?.patientId || patientId;
  const records = await prisma.formSession.findMany({
    where: {
      userId: actor.userId,
      ...(resolvedPatientId ? { patientId: resolvedPatientId } : {}),
      ...(patientNamespace ? { patientNamespace } : {}),
      ...formFilter,
    },
    orderBy: { updatedAt: 'desc' },
  });
  // Share each lookup only within this request, including in-flight queries.
  const patients = new Map<string, Promise<ResolvedSessionPatient>>();
  return Promise.all(records.map(async record => {
    if (selected && selected.patientId === record.patientId && selected.patientNamespace === record.patientNamespace) {
      return publicSession(record, undefined, selected);
    }
    const key = JSON.stringify([record.patientNamespace, record.patientId]);
    let patient = patients.get(key);
    if (!patient) {
      patient = patientForDisplay(record);
      patients.set(key, patient);
    }
    return publicSession(record, undefined, await patient);
  }));
}

function sessionConflict() {
  return new HttpError(409, t('Der Entwurf wurde inzwischen geändert.'), { code: 'SESSION_REVISION_CONFLICT' });
}

function handleWriteConflict(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') throw sessionConflict();
  throw error;
}

export async function patchFormSession(id: string, input: FormSessionPatchInput, actor: SessionActor): Promise<FormSession> {
  const sessionId = requiredText(id, 'id');
  const record = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!record) throw new HttpError(404, 'Form session not found');
  assertOwner(record, actor);
  assertWritableMode(record.mode);
  const hasChange = input.changeType !== undefined || input.changeDescription !== undefined;
  if (hasChange && (record.mode !== 'edit' || record.lifecycleState !== 'complete')) {
    throw new HttpError(409, 'Change details require a completed document in edit mode');
  }
  if (input.changeType !== undefined && !isFormSessionChangeType(input.changeType)) {
    throw new HttpError(400, 'Invalid change type');
  }
  if (input.changeDescription !== undefined && typeof input.changeDescription !== 'string') {
    throw new HttpError(400, 'Invalid change description');
  }
  const change = {
    ...(input.changeType !== undefined ? { changeType: input.changeType } : {}),
    ...(input.changeDescription !== undefined ? { changeDescription: input.changeDescription.trim() || null } : {}),
  };
  const currentStatus = persistedStatus(record.status);
  if (input.expectedRevision !== undefined && input.expectedRevision !== record.revision) {
    const sameValues = input.values === undefined || sameJson(record.values, input.values);
    const sameStatus = input.status === undefined || input.status === record.status;
    if (sameValues && sameStatus && !hasChange) {
      const patient = await patientForDisplay(record);
      return publicSession(record, undefined, patient);
    }
    throw sessionConflict();
  }
  assertSessionIsEditable(currentStatus, record.lifecycleState);
  if (input.status !== undefined && !isFormSessionStatus(input.status)) {
    throw new HttpError(400, 'status is invalid');
  }
  if (input.status === 'ready' || input.status === 'submitted' || input.status === 'failed') {
    throw new HttpError(400, 'ready, submitted, and failed are managed by validation or provider submission');
  }
  const form = await formForSession(record);
  const beforeSave = await runRequiredHook({ name: 'beforeSave', formId: record.formId, form, data: input.values === undefined ? sessionValues(record.values) : input.values, patientId: record.patientId, sessionId, actor, metadata: { status: input.status || currentStatus } });
  const values = beforeSave.data;
  const requestedStatus = input.status || (input.values || !sameJson(record.values, values) ? 'in_progress' : currentStatus);
  const status = transitionStatus(currentStatus, requestedStatus);
  // Deliberately does not touch `validation` - only validateFormSession/
  // submitFormSession (below) ever write that column. publicSession() below
  // therefore returns whatever validation result was last computed for a
  // PRIOR set of values, not the ones just saved here - a patch is a plain
  // save, not an implicit re-check. Confirmed live (2026-09-02): reading
  // this echoed-back array as if it reflected the just-patched values looks
  // like a persistent validation failure even after the values are already
  // fixed, and can lead to silently discarding valid data trying to
  // "resolve" a stale error that no longer applies. Callers who need a
  // current validation result must call validateFormSession explicitly (or
  // rely on submitFormSessionToProvider's own fresh re-validation).
  const updated = await prisma.formSession.update({ where: { id: sessionId, revision: record.revision }, data: { ...change, values: values as unknown as Prisma.InputJsonValue, status, revision: { increment: 1 } } }).catch(handleWriteConflict);
  const afterSave = await runBestEffortHook({ name: 'afterSave', formId: record.formId, form, data: (updated.values || {}) as Record<string, unknown>, patientId: record.patientId, sessionId, actor, metadata: { status: updated.status } });
  const patient = await patientForDisplay(record);
  return publicSession(updated, [...beforeSave.messages, ...afterSave.messages], patient);
}

/** The stored document this session changes, as far as known. A new document has none. */
const documentValues = (session: Pick<FormSessionRow, 'mode' | 'baseValues'>) => (
  session.mode === 'edit' && isObject(session.baseValues) ? session.baseValues as unknown as RuntimeValues : undefined);

export async function validateFormSession(id: string, actor: SessionActor, expectedRevision?: number): Promise<{ session: FormSession; valid: boolean; issues: SessionValidationIssue[] }> {
  const sessionId = requiredText(id, 'id');
  const record = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!record) throw new HttpError(404, 'Form session not found');
  assertOwner(record, actor);
  assertWritableMode(record.mode);
  if (expectedRevision !== undefined && expectedRevision !== record.revision) throw sessionConflict();
  const currentStatus = persistedStatus(record.status);
  assertSessionIsEditable(currentStatus, record.lifecycleState);
  const form = await formForSession(record);
  const beforeValidate = await runRequiredHook({ name: 'beforeValidate', formId: record.formId, form, data: (record.values || {}) as Record<string, unknown>, patientId: record.patientId, sessionId, actor });
  const result = validateRuntimeValues(form, beforeValidate.data as unknown as RuntimeValues, { mode: 'final' });
  const after = await runSessionHook({ name: 'afterValidate', formId: record.formId, form, data: beforeValidate.data, patientId: record.patientId, sessionId, actor, metadata: { valid: result.valid, issues: result.issues } });
  const afterMessages = messagesFromHook(after);
  const pluginIssues = afterMessages.filter((message) => message.severity === 'error').map((message) => ({ path: message.path || `plugin:${record.formId}`, code: message.code || 'plugin', message: message.message, severity: 'error' as const }));
  const finalValues = isObject(after.data) ? after.data : beforeValidate.data;
  // A plugin can change data in place and return the same object.
  const checked = validateRuntimeValues(form, finalValues as unknown as RuntimeValues, { mode: 'final' });
  const codeIssues = await checkCodes(form, finalValues as unknown as RuntimeValues, documentValues(record));
  const issues = [...(checked.issues as SessionValidationIssue[]), ...(codeIssues as SessionValidationIssue[]), ...pluginIssues];
  const valid = checked.valid && pluginIssues.length === 0 && !codeIssues.some(isBlockingIssue);
  const status = transitionStatus(currentStatus, valid ? 'ready' : 'in_progress');
  const updated = await prisma.formSession.update({ where: { id: sessionId, revision: record.revision }, data: { values: finalValues as unknown as Prisma.InputJsonValue, validation: issues as unknown as Prisma.InputJsonValue, status, revision: { increment: 1 } } }).catch(handleWriteConflict);
  const patient = await patientForDisplay(record);
  return { session: publicSession(updated, [...beforeValidate.messages, ...afterMessages], patient), valid, issues };
}

export async function submitFormSession(_id: string, _actor: SessionActor): Promise<never> {
  throw new HttpError(409, 'Submitting a session requires POST /provider/submit so a data provider confirms the submission');
}

async function providerInput(id: string, providerId: string, actor: SessionActor) {
  const sessionId = requiredText(id, 'id');
  const session = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new HttpError(404, 'Form session not found');
  assertOwner(session, actor);
  assertSessionIsEditable(persistedStatus(session.status), session.lifecycleState);
  const form = await prisma.form.findUnique({ where: { id: session.formId } });
  if (!form) throw new HttpError(404, 'Form definition not found');
  const patient = await resolveSessionPatient(session.patientId, session.patientNamespace);
  return {
    session,
    patient,
    context: providerContext(patient, session.id, actor, persistedMode(session.mode)),
    provider: getDataProvider(requiredText(providerId, 'providerId')),
    form: { id: form.id, version: form.version, definition: migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id) },
  };
}

export { compositionUidFromReference } from './formIdentity';

/**
 * Resolves a session's provider context for read-only history/audit access
 * - deliberately NOT `providerInput()`: history must stay visible on an
 * already-`submitted` or withdrawn (`deleted`) session, which
 * `assertSessionIsEditable` would otherwise reject. Viewing what happened is
 * never itself an edit.
 */
export async function resolveFormSessionHistoryContext(id: string, actor: SessionActor): Promise<{
  session: FormSessionRow;
  patient: ResolvedSessionPatient;
  context: FormDataProviderContext;
  providerId: string;
  compositionUid?: string;
}> {
  const sessionId = requiredText(id, 'id');
  const session = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new HttpError(404, 'Form session not found');
  assertOwner(session, actor);
  const patient = await resolveSessionPatient(session.patientId, session.patientNamespace);
  return {
    session,
    patient,
    context: providerContext(patient, session.id, actor, persistedMode(session.mode)),
    providerId: session.providerId || 'ehrbase',
    compositionUid: compositionUidFromReference(session.providerReference) || compositionUidFromReference(session.draftReference),
  };
}

/** Reads a document through the provider and the form's load hooks. */
type ProviderReadInput = Pick<Awaited<ReturnType<typeof providerInput>>, 'context' | 'provider' | 'form'> & { session: { id?: string; patientId: string; values: unknown } };
async function readFromProvider(input: ProviderReadInput, actor: SessionActor, providerId: string, target: { reference?: string; mode?: FormRuntimeMode; onMultiple?: DocumentSelection }) {
  const form = input.form.definition;
  const hook = { formId: input.form.id, form, patientId: input.session.patientId, sessionId: input.session.id, actor, metadata: { providerId } };
  const beforeLoad = await runRequiredHook({ ...hook, name: 'beforeLoad', data: (input.session.values || {}) as Record<string, unknown> });
  const result = await input.provider.load({
    context: { ...input.context, ...(target.mode ? { mode: target.mode } : {}) },
    form: input.form,
    ...(target.reference ? { reference: target.reference } : {}),
    ...(target.onMultiple ? { onMultiple: target.onMultiple } : {}),
  }).catch(mapProviderError);
  const afterLoad = await runRequiredHook({ ...hook, name: 'afterLoad', data: (result.values || {}) as Record<string, unknown> });
  return { result, values: afterLoad.data, messages: [...beforeLoad.messages, ...afterLoad.messages] };
}

export async function loadFormSessionFromProvider(id: string, providerId: string, actor: SessionActor, options: { onMultiple?: DocumentSelection } = {}): Promise<{ session: FormSession; provider: unknown }> {
  const input = await providerInput(id, providerId, actor);
  const { result, values, messages } = await readFromProvider(input, actor, providerId, {
    ...(input.session.providerReference ? { reference: input.session.providerReference } : {}), ...options,
  });
  // A reference here means an existing Composition was actually loaded (the
  // data provider never sets one for prefill mode, precisely so a copied
  // source composition is never mistaken for what this session is editing).
  // That loaded Composition is, by this app's own save pipeline, only ever
  // 'complete' - a session's own drafts always clear draftReference on
  // finalize - so this is a safe inference, not a CDR readback; hence
  // lifecycleConfirmed stays false here.
  const loadedExistingComposition = Boolean(result.reference);
  const updated = await prisma.formSession.update({ where: { id: input.session.id, revision: input.session.revision }, data: {
    values: values as unknown as Prisma.InputJsonValue,
    baseValues: values as unknown as Prisma.InputJsonValue,
    validation: [] as unknown as Prisma.InputJsonValue,
    status: transitionStatus(persistedStatus(input.session.status), 'in_progress'),
    providerId: result.providerId,
    providerReference: result.reference || input.session.providerReference || null,
    ...(loadedExistingComposition ? { lifecycleState: 'complete' as const, lifecycleConfirmed: false } : {}),
    revision: { increment: 1 },
  } }).catch(handleWriteConflict);
  return { session: publicSession(updated, messages, input.patient), provider: result };
}

export interface CurrentDocument {
  reference: string;
  values: Record<string, unknown>;
  /** What this session started from. */
  baseValues?: Record<string, unknown>;
  author?: string;
}

async function readCurrentDocument(input: Awaited<ReturnType<typeof providerInput>>, providerId: string, actor: SessionActor) {
  assertWritableMode(input.session.mode);
  const target = writeReference(input.session);
  if (!target) throw new HttpError(409, t('Zu diesem Formular gibt es noch kein gespeichertes Dokument.'));
  // Always as an edit: that is what resolves to the document's current version.
  const { result, values } = await readFromProvider(input, actor, providerId, { reference: target, mode: 'edit' });
  if (!result.reference) throw new HttpError(502, t('Der aktuelle Stand des Dokuments konnte nicht geladen werden.'));
  return { result, values, reference: result.reference };
}

/** The current state of the document a session wants to change; writes nothing. */
export async function getCurrentDocument(id: string, providerId: string, actor: SessionActor): Promise<CurrentDocument> {
  const input = await providerInput(id, providerId, actor);
  const { result, values, reference } = await readCurrentDocument(input, providerId, actor);
  return {
    reference, values,
    ...(isObject(input.session.baseValues) ? { baseValues: input.session.baseValues } : {}),
    ...(typeof result.metadata?.author === 'string' ? { author: result.metadata.author } : {}),
  };
}

/**
 * Continues an edit on top of a version saved elsewhere in the meantime.
 * `values` is what the user decided after seeing `reference`; if yet another
 * version appeared since then, they have to look again.
 */
export async function rebaseFormSession(id: string, providerId: string, actor: SessionActor, decision: { reference: unknown; values: unknown; expectedRevision?: number }): Promise<FormSession> {
  const reference = requiredText(decision.reference, 'reference');
  if (!isObject(decision.values)) throw new HttpError(400, 'values must be an object');
  const input = await providerInput(id, providerId, actor);
  if (decision.expectedRevision !== undefined && decision.expectedRevision !== input.session.revision) throw sessionConflict();
  const current = await readCurrentDocument(input, providerId, actor);
  if (current.reference !== reference) {
    throw new HttpError(409, t('Das Dokument wurde inzwischen erneut geändert. Bitte den neuen Stand prüfen.'), { code: 'COMPOSITION_VERSION_CONFLICT' });
  }
  const hook = { formId: input.form.id, form: input.form.definition, patientId: input.session.patientId, sessionId: input.session.id, actor };
  const beforeSave = await runRequiredHook({ ...hook, name: 'beforeSave', data: decision.values, metadata: { status: 'in_progress' } });
  const updated = await prisma.formSession.update({ where: { id: input.session.id, revision: input.session.revision }, data: {
    values: beforeSave.data as unknown as Prisma.InputJsonValue,
    baseValues: current.values as unknown as Prisma.InputJsonValue,
    validation: [] as unknown as Prisma.InputJsonValue,
    status: transitionStatus(persistedStatus(input.session.status), 'in_progress'),
    ...(input.session.draftReference ? { draftReference: reference } : { providerReference: reference }),
    revision: { increment: 1 },
  } }).catch(handleWriteConflict);
  const afterSave = await runBestEffortHook({ ...hook, name: 'afterSave', data: sessionValues(updated.values), metadata: { status: updated.status } });
  return publicSession(updated, [...beforeSave.messages, ...afterSave.messages], input.patient);
}

/**
 * Whether a plugin that takes drafts gets them: the form's own
 * `settings.runtime.pushDraftsToProvider` wins, else the general setting
 * `pushDraftsToProviderByDefault` (on unless switched off).
 */
function resolvePushDraftsToProvider(definition: { settings?: { runtime?: { pushDraftsToProvider?: boolean } } }): boolean {
  const perForm = definition.settings?.runtime?.pushDraftsToProvider;
  if (perForm !== undefined) return perForm;
  return getConfig().pushDraftsToProviderByDefault ?? true;
}

/**
 * Saves an in-progress, possibly incomplete set of values as the session's
 * draft. It lives in onEHR only: EHRbase gets a document when the user
 * finalizes the form, never before. A plugin's data provider that takes drafts
 * is told about them as well (see pushDraftToProvider), unless
 * `pushDraftsToProvider` says otherwise.
 *
 * A draft may lack required fields, but never hold an invalid typed value (e.g.
 * a DV_QUANTITY that isn't a number) - so this DOES validate, in 'draft' mode,
 * and rejects the whole save when that fails.
 */
export async function autosaveFormSessionDraft(id: string, providerId: string, actor: SessionActor, values: FormSessionValues, expectedRevision?: number): Promise<FormSession> {
  const input = await providerInput(id, providerId, actor);
  if (persistedMode(input.session.mode) === 'view') throw new HttpError(403, 'Session is in view mode and cannot be autosaved');
  if (expectedRevision !== undefined && expectedRevision !== input.session.revision) throw sessionConflict();
  const pushToProvider = resolvePushDraftsToProvider(input.form.definition);
  const form = input.form.definition;
  const beforeSave = await runRequiredHook({ name: 'beforeSave', formId: input.form.id, form, data: values, patientId: input.session.patientId, sessionId: input.session.id, actor, metadata: { status: 'in_progress', draft: true } });
  const draftValues = beforeSave.data;
  const draftValidation = validateRuntimeValues(form, draftValues as unknown as RuntimeValues, { mode: 'draft' });
  if (!draftValidation.valid) {
    // Preserve each issue's real severity instead of forcing every one to
    // 'error' - draftValidation.issues can legitimately mix a genuine
    // blocker with an unrelated non-blocking warning (e.g. a DV_QUANTITY
    // precision hint), and the warning must stay a warning on the wire too.
    const messages = draftValidation.issues.map((item) => ({ severity: item.severity || ('error' as const), code: item.code, path: item.path, message: item.message }));
    const blockingIssues = draftValidation.issues.filter(isBlockingIssue);
    throw new HttpError(422, t('{count} Formular-Validierungsfehler verhindern das Speichern des Entwurfs', { count: blockingIssues.length }), { messages });
  }
  const status = transitionStatus(persistedStatus(input.session.status), 'in_progress');
  let updated: FormSessionRow = await prisma.formSession.update({ where: { id: input.session.id, revision: input.session.revision }, data: {
    values: draftValues as unknown as Prisma.InputJsonValue,
    status,
    revision: { increment: 1 },
  } }).catch(handleWriteConflict);
  let providerResult: unknown;
  if (pushToProvider) {
    const pushed = await pushDraftToProvider({
      sessionId: input.session.id,
      mode: persistedMode(updated.mode),
      draftReference: updated.draftReference,
      providerReference: updated.providerReference,
      context: input.context,
      form: input.form,
      provider: input.provider,
      values: draftValues,
    });
    if (pushed.updated) updated = pushed.updated;
    providerResult = pushed.providerResult;
  }
  const afterSave = await runBestEffortHook({ name: 'afterSave', formId: input.form.id, form, data: (updated.values || {}) as Record<string, unknown>, patientId: input.session.patientId, sessionId: input.session.id, actor, metadata: { status: updated.status, draft: true } });
  return publicSession(updated, [...beforeSave.messages, ...afterSave.messages, ...(providerResult ? messagesFromProvider(providerResult) : [])], input.patient);
}

export interface ProviderCommitResult {
  providerId: string;
  reference?: string;
  values: Record<string, unknown>;
  lifecycleState?: FormSessionLifecycleState;
  lifecycleConfirmed?: boolean;
  changeType?: FormSessionChangeType;
  changeDescription?: string;
  ehrId?: string;
}

/**
 * The one place that writes a FormSession's state after a successful
 * provider commit - shared by submitFormSessionToProvider's own single-form
 * submit AND clinicalTransactionService's per-operation result mapping
 * after a grouped Contribution commit (Epic 4), so there is exactly one
 * "what does 'saved' mean for a FormSession" implementation, not two. Only
 * covers the DB-state update + version-history event, which is identical in
 * shape either way. Callers handle submit hooks outside the database transaction.
 */
export async function applySuccessfulProviderCommit(
  sessionId: string,
  result: ProviderCommitResult,
  submitReference?: string,
  options: { tx?: Prisma.TransactionClient; requireVersionEvent?: boolean; expectedRevision?: number } = {},
) {
  const db: Prisma.TransactionClient = options.tx ?? prisma;
  const updated = await db.formSession.update({ where: { id: sessionId, revision: options.expectedRevision }, data: {
    status: 'submitted',
    providerId: result.providerId,
    values: result.values as unknown as Prisma.InputJsonValue,
    providerReference: result.reference || submitReference || null,
    draftReference: null, // finalized - providerReference above is now authoritative
    lifecycleState: result.lifecycleState || 'complete',
    lifecycleConfirmed: Boolean(result.lifecycleConfirmed),
    ...(result.changeType ? { changeType: result.changeType } : {}),
    ...(result.changeDescription ? { changeDescription: result.changeDescription } : {}),
    revision: { increment: 1 },
  } });
  if (result.reference && result.ehrId) {
    const event = {
      versionUid: result.reference,
      compositionUid: compositionUidFromReference(result.reference) || result.reference,
      ehrId: result.ehrId,
      formSessionId: sessionId,
      lifecycleState: result.lifecycleState || 'complete',
      changeType: result.changeType,
      changeDescription: result.changeDescription,
    };
    // requireVersionEvent: the caller is reconciling an already-accepted CDR
    // commit, so this event must be confirmed (on its transaction) rather
    // than the usual fire-and-forget best effort.
    if (options.requireVersionEvent) await recordCompositionVersionEventInTransaction(db, event);
    else void recordCompositionVersionEvent(event);
    const steps = async () => {
      // On the caller's transaction: a second connection may never come free while this one is held.
      const form = await db.form.findUnique({ where: { id: updated.formId } });
      // A form deleted meanwhile must not keep an accepted commit unconfirmed.
      if (!form) return console.warn('[formSessionService] Form of a saved document no longer exists; no follow-up steps recorded');
      const definition = migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id: form.id }, form.id);
      await recordPostCommitSteps(db, { versionUid: event.versionUid, ehrId: event.ehrId, formSessionId: sessionId, definition });
    };
    if (options.requireVersionEvent) await steps();
    // The document is already saved: failing now would invite a second submit.
    else await steps().catch((error) => console.error('[formSessionService] Could not record the follow-up steps of a saved document', JSON.stringify(errorOrigin(error))));
  }
  return updated;
}

/** Shared last check for single submissions and staged contributions. */
export async function prepareSubmission(
  session: Pick<FormSessionRow, 'id' | 'formId' | 'patientId' | 'values'>,
  actor: SessionActor, providerId: string, definition?: FormDefinitionV1,
) {
  const form = definition ?? await formForSession(session);
  const result = await runRequiredHook({
    name: 'beforeSubmit', formId: session.formId, form, data: structuredClone(sessionValues(session.values)),
    patientId: session.patientId, sessionId: session.id, actor, metadata: { providerId },
  });
  const checked = validateRuntimeValues(form, result.data as RuntimeValues, { mode: 'final' });
  // The session's own codes were checked before; only a hook can bring in others.
  const issues = [...checked.issues, ...await checkCodes(form, result.data as RuntimeValues, sessionValues(session.values) as unknown as RuntimeValues)];
  if (issues.some(isBlockingIssue)) throw new HttpError(422, t('Die endgültigen Formularwerte sind ungültig.'), {
    code: 'SUBMISSION_VALIDATION_FAILED',
    messages: issues.map(issue => ({ severity: issue.severity || 'error', path: issue.path, code: issue.code, message: issue.message })),
  });
  return result;
}

export async function notifySuccessfulSubmission(
  session: FormSessionRow, actor: SessionActor, providerId: string, reference?: string,
  definition?: FormDefinitionV1, provider?: unknown,
): Promise<FormSessionMessage[]> {
  try {
    const result = await runBestEffortHook({
      name: 'afterSubmit', formId: session.formId, form: definition ?? await formForSession(session),
      data: structuredClone(sessionValues(session.values)), patientId: session.patientId, sessionId: session.id, actor,
      metadata: { providerId, providerReference: reference, status: 'submitted', ...(provider ? { provider } : {}) },
    });
    return result.messages;
  } catch (error) {
    // The durable commit already succeeded. Never retry a write for a notification.
    console.warn('[PLUGIN] Could not notify after submission', JSON.stringify(errorOrigin(error)));
    return [{ severity: 'warning', message: t('Gespeichert. Die Plugin-Benachrichtigung ist fehlgeschlagen.') }];
  }
}

export interface SubmitOptions { validatedRevision?: number; changeType?: string; changeDescription?: string }

/** Loads a session for its final save and makes sure that its values are valid. */
export async function checkForSubmission(id: string, providerId: string, actor: SessionActor, options: Pick<SubmitOptions, 'validatedRevision'> = {}) {
  const input = await providerInput(id, providerId, actor);
  if (persistedMode(input.session.mode) === 'view') throw new HttpError(403, 'Session is in view mode and cannot be submitted');
  // The caller must finalize exactly the revision it saw, even when it still needs validation.
  if (options.validatedRevision !== undefined && options.validatedRevision !== input.session.revision) {
    throw sessionConflict();
  }
  // A matching revision alone is not proof that validation ran: normal saves
  // also increment it. Reuse a client-side validation only after it placed the
  // persisted session in `ready`; otherwise validate server-side before submit.
  const canReuseValidation = options.validatedRevision !== undefined
    && options.validatedRevision === input.session.revision
    && persistedStatus(input.session.status) === 'ready';
  const reusedIssues = (Array.isArray(input.session.validation) ? input.session.validation : []) as unknown as SessionValidationIssue[];
  const validation = canReuseValidation
    ? { session: publicSession(input.session, undefined, input.patient), valid: !reusedIssues.some(isBlockingIssue), issues: reusedIssues }
    : await validateFormSession(id, actor, input.session.revision);
  if (!validation.valid) {
    // Preserve each issue's real severity - see the identical note on
    // autosaveFormSessionDraft above.
    const messages = (validation.issues || []).map((item) => ({ severity: item.severity || ('error' as const), code: item.code, path: item.path, message: item.message }));
    const blockingIssues = (validation.issues || []).filter(isBlockingIssue);
    throw new HttpError(422, t('{count} Formular-Validierungsfehler verhindern das Absenden', { count: blockingIssues.length }), { messages });
  }
  transitionStatus(validation.session.status, 'submitted');
  return { input, validation };
}

export async function submitFormSessionToProvider(
  id: string,
  providerId: string,
  actor: SessionActor,
  options: SubmitOptions = {},
): Promise<{ session: FormSession; provider: unknown }> {
  const { input, validation } = await checkForSubmission(id, providerId, actor, options);
  const beforeSubmit = await prepareSubmission(validation.session, actor, providerId, input.form.definition);
  const submitValues = beforeSubmit.data;
  // A document this session already has at the provider (a draft handed over
  // earlier, or one found after a lost answer) is finalized rather than
  // providerReference: in create/prefill mode that one is at most a prefill
  // *source*. continuesDraft tells the provider that updating is safe outside
  // edit mode.
  const draftReference = input.session.draftReference || undefined;
  const submitReference = writeReference(input.session);
  // A composition already `complete` (this session loaded and is re-editing
  // an already-finalized document) needs an explicit change_type - a
  // routine update vs. a correction of a documentation error. A first-time
  // finalize of a new/incomplete draft has none: openEHR records that as a
  // plain creation.
  const desiredChangeType: FormSessionChangeType | undefined = submitChangeType(input.session.lifecycleState, options.changeType, input.session.changeType);
  const changeDescription = options.changeDescription ?? (input.session.changeDescription || undefined);
  const result = await commitSubmission({
    providerId,
    context: input.context,
    form: input.form,
    provider: input.provider,
    values: submitValues,
    ...(submitReference ? { submitReference } : {}),
    continuesDraft: Boolean(draftReference),
    ...(input.session.sourceReference ? { sourceReference: input.session.sourceReference } : {}),
    ...(desiredChangeType ? { desiredChangeType } : {}),
    ...(changeDescription ? { changeDescription } : {}),
  });
  const providerValues = dataFromProvider(result, submitValues);
  const updated = await applySuccessfulProviderCommit(input.session.id, {
    providerId: result.providerId,
    reference: result.reference,
    values: providerValues,
    lifecycleState: result.lifecycleState,
    lifecycleConfirmed: result.lifecycleConfirmed,
    changeType: desiredChangeType,
    changeDescription,
    ehrId: result.metadata?.ehrId,
  }, submitReference, { expectedRevision: validation.session.revision }).catch(async (error) => {
    // A second request saved the same form at the same time.
    const current = await prisma.formSession.findUnique({ where: { id: input.session.id } });
    if (current?.status === 'submitted' && result.reference && current.providerReference === result.reference) return undefined;
    return handleWriteConflict(error);
  });
  if (!updated) return { session: await getFormSession(input.session.id, actor), provider: result };
  const notices = await notifySuccessfulSubmission(updated, actor, providerId, result.reference, input.form.definition, result);
  if (result.metadata?.ehrId && result.reference) startPostCommitSteps([{ ehrId: result.metadata.ehrId, formSessionId: updated.id, formId: input.form.id, versionUid: result.reference }]);
  return {
    session: publicSession(
      updated,
      [...(validation.session.messages || []), ...beforeSubmit.messages, ...notices, ...messagesFromProvider(result)],
      input.patient,
    ),
    provider: result,
  };
}

/**
 * Logical withdrawal ("Dokument zurückziehen") of an already-finalized
 * Composition, via the CDR's real DELETE (confirmed logical-delete, not a
 * physical purge - the withdrawn version stays fully retrievable). Only a
 * `complete` document can be withdrawn; a withdrawn one becomes read-only
 * (assertSessionIsEditable rejects further edits on it). This intentionally
 * does NOT go through providerInput()'s status-based edit gate: a session
 * that just finished finalizing is FormSessionStatus 'submitted' - a
 * terminal *editing* status, but the composition it produced is very much
 * still withdrawable.
 */
export async function withdrawFormSessionFromProvider(id: string, providerId: string, actor: SessionActor, reason?: string): Promise<{ session: FormSession; provider: unknown }> {
  const sessionId = requiredText(id, 'id');
  const session = await prisma.formSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new HttpError(404, 'Form session not found');
  assertOwner(session, actor);
  assertWritableMode(session.mode);
  assertWithdrawable(session);
  // assertWithdrawable above already rejected a session without a finalized
  // reference; the cast only restates that guarantee to the type checker,
  // which the moved-out check can no longer narrow inline.
  const providerReference = session.providerReference as string;
  const patient = await resolveSessionPatient(session.patientId, session.patientNamespace);
  const context = providerContext(patient, session.id, actor, persistedMode(session.mode));
  const result = await withdrawComposition({ providerId, context, reference: providerReference, ...(reason ? { reason } : {}) });
  const updated = await prisma.formSession.update({ where: { id: session.id }, data: {
    lifecycleState: 'deleted',
    ...(reason ? { changeDescription: reason } : {}),
    revision: { increment: 1 },
  } });
  // patient.ehrId is what resolveEhrId() itself would have used here (it's
  // only resolved differently, via subject lookup, when context.ehrId is
  // unset) - if it's genuinely unavailable, skip the local event write
  // rather than guess; history for this version then simply falls back to
  // the CDR's own (accurate, for a delete) default.
  if (patient.ehrId) {
    void recordCompositionVersionEvent({
      versionUid: result.versionUid,
      compositionUid: compositionUidFromReference(result.versionUid) || result.versionUid,
      ehrId: patient.ehrId,
      formSessionId: session.id,
      lifecycleState: 'deleted',
      changeDescription: reason,
    });
  }
  return { session: publicSession(updated, undefined, patient), provider: result };
}
