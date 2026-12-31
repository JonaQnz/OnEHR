import prisma from '../db/prisma';
import {
  FORM_LAUNCH_PROTOCOL_VERSION,
  isFormRuntimeMode,
  type FormLaunchRequest,
  type FormLaunchResult,
  type FormSessionValues,
} from 'core';
import { HttpError } from '../middleware/errorHandler';
import { resolvePublishedVersion, hasPinnedSections } from './formIdentity';
import { compositionBlock } from './widgetActionService';
import {
  createFormSession,
  loadFormSessionFromProvider,
  patchFormSession,
  savedSection,
  type SessionActor,
} from './formSessionService';

function nonEmptyText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`);
  return value.trim();
}

function objectValues(value: unknown): FormSessionValues {
  if (!value) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'initialValues must be an object');
  return value as FormSessionValues;
}

/**
 * Creates an authorized, single-session launch. The browser receives only the
 * session id in its URL; patient identity and initial data remain server-side.
 */
export async function launchForm(input: FormLaunchRequest, actor: SessionActor): Promise<FormLaunchResult> {
  if (input.protocolVersion && input.protocolVersion !== FORM_LAUNCH_PROTOCOL_VERSION) {
    throw new HttpError(400, `Unsupported form launch protocol: ${input.protocolVersion}`);
  }
  const formId = nonEmptyText(input.formId, 'formId');
  const patientId = nonEmptyText(input.patient?.id, 'patient.id');
  const mode = input.mode || 'create';
  if (!isFormRuntimeMode(mode)) throw new HttpError(400, 'mode must be create, edit, view, or prefill');
  const load = input.load || 'never';
  if (load !== 'never' && load !== 'provider') throw new HttpError(400, 'load must be never or provider');

  const onMultiple = input.onMultiple || 'latest';
  if (onMultiple !== 'latest' && onMultiple !== 'ask') throw new HttpError(400, 'onMultiple must be latest or ask');

  const requestedForm = await prisma.form.findUnique({ where: { id: formId } });
  if (!requestedForm) throw new HttpError(404, 'Form not found');
  // Archived rows remain executable only as exact dependencies of a
  // pinned composition, or to change what was saved with them.
  // createFormSession checks actor, patient and block.
  let pinned = false;
  let exact: typeof requestedForm | null = null;
  const parent = input.compositionContext?.compositionSessionId && (requestedForm.status === 'archived' || mode === 'edit')
    ? await prisma.compositionSession.findUnique({ where: { id: input.compositionContext.compositionSessionId } }) : null;
  if (parent && input.compositionContext) {
    const saved = mode === 'edit' ? await savedSection(parent, input.compositionContext.blockId, input.providerReference) : undefined;
    if (saved) exact = await prisma.form.findUnique({ where: { id: saved.formId } });
    if (requestedForm.status === 'archived') {
      const host = await prisma.form.findUnique({ where: { id: parent.compositionFormId } });
      // A widget is no release and follows the published version.
      pinned = Boolean(host && hasPinnedSections(host) && compositionBlock(host, input.compositionContext.blockId)?.type !== 'data');
    }
  }
  const form = exact ?? (pinned ? requestedForm : await resolvePublishedVersion(requestedForm));
  if (!form) throw new HttpError(409, 'Only published forms can be launched through the integration API');

  const initialValues = objectValues(input.initialValues);
  if (input.takeFrom !== undefined && (mode !== 'create' || load !== 'never' || input.providerReference || Object.keys(initialValues).length > 0)) {
    throw new HttpError(400, 'takeFrom starts a new document and cannot be combined with other values');
  }
  let session = await createFormSession({
    formId: form.id,
    patientId,
    ...(input.patient.namespace ? { patientNamespace: input.patient.namespace } : {}),
    mode,
    values: load === 'never' ? initialValues : {},
    ...(input.providerReference ? { providerReference: nonEmptyText(input.providerReference, 'providerReference') } : {}),
    forceNew: input.forceNew === true,
    ...(input.takeFrom !== undefined ? { takeFrom: input.takeFrom, ...(input.encounterId ? { encounterId: input.encounterId } : {}) } : {}),
    ...(input.compositionContext ? { compositionContext: input.compositionContext } : {}),
  }, actor);
  // A resumed session (revision > 0) already has real provider/draft data -
  // reloading here would silently overwrite whatever the user last saved
  // with the server's current state, defeating the point of resuming.
  const resumed = session.revision > 0;

  if (load === 'provider' && !resumed) {
    const providerId = (form.canonical_json as { settings?: { submission?: { providerId?: unknown } } })
      .settings?.submission?.providerId;
    const loaded = await loadFormSessionFromProvider(session.id, typeof providerId === 'string' ? providerId : 'ehrbase', actor, { onMultiple }).catch(async (error) => {
      // The user has to choose first; this attempt is not a started session.
      if (error instanceof HttpError && error.details?.code === 'COMPOSITION_AMBIGUOUS') {
        await prisma.formSession.updateMany({ where: { id: session.id, revision: session.revision }, data: { status: 'cancelled' } });
      }
      throw error;
    });
    session = loaded.session;
    // Host values intentionally win over provider values, e.g. encounter-local
    // defaults supplied by a KIS.
    if (Object.keys(initialValues).length > 0) {
      session = await patchFormSession(session.id, {
        values: { ...session.values, ...initialValues },
        expectedRevision: session.revision,
      }, actor);
    }
  }

  const query = new URLSearchParams({ sessionId: session.id });
  if (input.encounterId) query.set('encounterId', nonEmptyText(input.encounterId, 'encounterId'));
  if (input.launchId) query.set('launchId', nonEmptyText(input.launchId, 'launchId'));
  if (input.hiddenFieldIds) {
    if (!Array.isArray(input.hiddenFieldIds) || input.hiddenFieldIds.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new HttpError(400, 'hiddenFieldIds must be a string array');
    }
    query.set('hiddenFieldIds', input.hiddenFieldIds.map((id) => id.trim()).join(','));
  }
  if (input.fieldLabelOverrides) {
    if (typeof input.fieldLabelOverrides !== 'object' || Array.isArray(input.fieldLabelOverrides)
      || Object.entries(input.fieldLabelOverrides).some(([key, value]) => !key.trim() || typeof value !== 'string' || !value.trim())) {
      throw new HttpError(400, 'fieldLabelOverrides must be an object of non-empty strings');
    }
    query.set('fieldLabelOverrides', JSON.stringify(input.fieldLabelOverrides));
  }
  return {
    protocolVersion: FORM_LAUNCH_PROTOCOL_VERSION,
    session,
    // Real bug, live-reported ("Die gestartete Session gehört nicht zu
    // diesem Formular", recurring on Diagnose/Prozedur - both republished
    // often): must be `form.id` (the resolved, currently-published row the
    // session was actually created against), not the raw `formId` this
    // request came in with. Whenever a Composition block's own configured
    // formId is an archived sibling (the exact scenario the resolution
    // block above exists to handle), `form.id` differs from `formId` - the
    // session already correctly used `form.id`, but the URL kept pointing
    // at the stale, unresolved one. LiveForm.tsx then re-fetched that
    // ARCHIVED form by its exact id (its own `/forms/parent/:id/latest-
    // published` lookup fails first, since an archived version's own id is
    // not a real parent_id, then falls back to the exact-id fetch) and
    // compared the session's real formId against that archived record's
    // own id/parent_id - neither of which is the currently-published
    // sibling the session actually points to, so the mismatch guard fired
    // on every such launch, not just on a genuine race.
    launchUrl: `/embed/forms/${encodeURIComponent(form.id)}?${query.toString()}`,
  };
}
