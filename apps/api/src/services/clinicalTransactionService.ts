import { sameJson } from './formSessionRecord';
import type { Prisma } from '@prisma/client';
/**
 * Epic 4 - openEHR CONTRIBUTION support: application-level orchestration
 * for saving several child forms of a Composition session together as one
 * real openEHR CONTRIBUTION, instead of independent per-form submits. The last
 * document in it is the filled-in form itself (formInstanceService).
 *
 * Reuses, rather than duplicates: composition-session validation
 * (validateCompositionSession), the canonical composition builder
 * (openehr-engine's buildCanonicalComposition - same one §1 introduced),
 * the CDR transport (ContributionRepository via getCompositionRepository),
 * and the "apply a successful commit result to a FormSession" step
 * (formSessionService.applySuccessfulProviderCommit - the same function
 * submitFormSessionToProvider's own single-form path now calls too, so
 * there is exactly one place that updates session state after a save).
 */
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { errorOrigin } from '../middleware/diagnostics';
import { getCompositionDefinition, migrateCanonicalFormToV1, type FormDataProviderContext, type FormSessionMessage, t } from 'core';
import { getCompositionSession, replaceSection, validateCompositionSession, type CompositionSessionActor } from './compositionSessionService';
import { getCompositionRepository } from './compositionRepository';
import { prepareFormInstance, type PreparedFormInstance } from './formInstanceService';
import type { ContributionCommitInput, ContributionOperation } from './ehrbaseDataProvider';
import { startPostCommitSteps } from './postCommitSteps';
import { applySuccessfulProviderCommit, prepareSubmission, notifySuccessfulSubmission, savedSection } from './formSessionService';
import { getRemoteWebTemplate } from './ehrbaseService';
import { buildSessionDocument } from './sessionDocument';
import { assertWritableMode, writeReference } from './formSessionLifecycle';
import { sectionOperation, type SkippedSection } from './savePlan';
import { isAmbiguousPatient, resolvePatientReference } from './patientService';
import type { FormSession as SessionRow } from '@prisma/client';
import type { PublicCompositionSession } from './compositionSessionService';
import { getConfig } from './configService';

export type ClinicalTransactionActor = CompositionSessionActor;

type OperationType = 'create' | 'modification' | 'amendment';

export interface PublicOperation {
  id: string;
  formSessionId: string;
  blockId?: string;
  type: OperationType;
  status: string;
  baseVersionUid?: string;
  resultVersionUid?: string;
  changeDescription?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface PublicClinicalTransaction {
  id: string;
  compositionSessionId: string;
  ehrId: string;
  status: string;
  description?: string;
  contributionUid?: string;
  /** The version of the filled-in form's own document that belongs to it. */
  instanceVersionUid?: string;
  /** Whether this commit actually landed as one real openEHR CONTRIBUTION
   * (true) or via the non-atomic sequential fallback (false) - absent until
   * a commit attempt has actually run. Never inferred from contributionUid
   * alone, so the UI can state plainly whether atomicity was achieved. */
  atomic?: boolean;
  operations: PublicOperation[];
  /** Sections with nothing to save; none of them produced a version. */
  skipped?: SkippedSection[];
  errorCode?: string;
  errorMessage?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`);
  return value.trim();
}

function owner(record: { userId: string }, actor: ClinicalTransactionActor): void {
  if (record.userId !== actor.userId) throw new HttpError(403, 'You do not have access to this transaction');
}

function publicOperation(row: any): PublicOperation {
  return {
    id: row.id,
    formSessionId: row.formSessionId,
    ...(row.blockId ? { blockId: row.blockId } : {}),
    type: row.type,
    status: row.status,
    ...(row.baseVersionUid ? { baseVersionUid: row.baseVersionUid } : {}),
    ...(row.resultVersionUid ? { resultVersionUid: row.resultVersionUid } : {}),
    ...(row.changeDescription ? { changeDescription: row.changeDescription } : {}),
    ...(row.errorCode ? { errorCode: row.errorCode } : {}),
    ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
  };
}

function publicTransaction(row: any, operations: any[]): PublicClinicalTransaction {
  return {
    id: row.id,
    compositionSessionId: row.compositionSessionId,
    ehrId: row.ehrId,
    status: row.status,
    ...(row.description ? { description: row.description } : {}),
    ...(row.contributionUid ? { contributionUid: row.contributionUid } : {}),
    ...(row.status === 'committed' && row.instanceResultVersionUid ? { instanceVersionUid: row.instanceResultVersionUid } : {}),
    ...(row.atomic !== null && row.atomic !== undefined ? { atomic: row.atomic } : {}),
    operations: operations.map(publicOperation),
    ...(Array.isArray(row.skipped) && row.skipped.length ? { skipped: row.skipped } : {}),
    ...(row.errorCode ? { errorCode: row.errorCode } : {}),
    ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadTransaction(id: string, actor: ClinicalTransactionActor) {
  const record = await prisma.clinicalTransaction.findUnique({ where: { id: text(id, 'id') } });
  if (!record) throw new HttpError(404, 'Clinical transaction not found');
  owner(record, actor);
  const operations = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: record.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
  return { record, operations };
}

function matchesPreparedContext(child: SessionRow, parent: PublicCompositionSession, actor: ClinicalTransactionActor): boolean {
  return child.userId === actor.userId && child.patientId === parent.patientId
    && child.patientNamespace === (parent.patientNamespace ?? null)
    && child.mode !== 'view' && child.status === 'ready' && child.lifecycleState !== 'deleted';
}

async function currentPatientMatches(parent: PublicCompositionSession): Promise<boolean> {
  const patient = await resolvePatientReference(parent.patientId, parent.patientNamespace).catch((error) => {
    if (isAmbiguousPatient(error)) return null; // not the one patient this save was prepared for
    throw error;
  });
  return Boolean(patient?.ehrId && patient.patientId === parent.patientId
    && patient.patientNamespace === parent.patientNamespace && patient.ehrId === parent.ehrId);
}

/** A save without any recorded result is taken for interrupted after this time. */
const ABANDONED_AFTER_MS = 2 * 60_000;
const NOT_SAVED = 'CLINICAL_TRANSACTION_NOT_SAVED';

// Provider errors that prove neither a rejection nor a successful commit.
// A POST that ended like this may have landed in the CDR, so it must never
// be retried blindly - see ehrbaseDataProvider's postContribution.
const OUTCOME_UNKNOWN_ERROR_CODES: string[] = ['CONTRIBUTION_OUTCOME_UNKNOWN', 'CONTRIBUTION_UID_MISSING', 'CLINICAL_TRANSACTION_RECONCILE_PENDING'];

// ClinicalTransactionOperationType uses 'create' (this app's own
// vocabulary, matching the Prisma enum); ContributionRepository speaks the
// real openEHR term 'creation' - map at this one boundary rather than
// renaming either side to match the other.
function toDesiredChangeType(type: OperationType): 'creation' | 'modification' | 'amendment' {
  return type === 'create' ? 'creation' : type;
}

/**
 * Validates every attached child form (reusing validateCompositionSession
 * unchanged) and, if all are valid, prepares (or, given a repeated
 * clientRequestId, returns the existing) ClinicalTransaction row - one
 * operation per attached child, typed create/modification from each
 * child's own current lifecycle state exactly like
 * submitFormSessionToProvider already decides it, and carrying the base
 * version each operation expects to still be true at commit time.
 */
export async function prepareClinicalTransaction(
  compositionSessionId: string,
  actor: ClinicalTransactionActor,
  options: { clientRequestId?: string; description?: string; expectedRevisions?: Record<string, number> } = {},
): Promise<PublicClinicalTransaction> {
  const sessionId = text(compositionSessionId, 'compositionSessionId');
  const clientRequestId = options.clientRequestId?.trim() || undefined;
  const { finished, expectedRevisions } = await finishOpenTransactions(sessionId, actor, options.expectedRevisions);

  if (clientRequestId) {
    const existing = await prisma.clinicalTransaction.findUnique({ where: { compositionSessionId_clientRequestId: { compositionSessionId: sessionId, clientRequestId } } });
    // 'partial' is also excluded from reuse (alongside 'failed'/'conflict'):
    // a retry after a partial fallback commit must re-prepare fresh
    // operations only for sessions that have not already been submitted.
    if (existing) {
      owner(existing, actor);
      if (existing.status !== 'failed' && existing.status !== 'conflict' && existing.status !== 'partial') {
        const operations = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: existing.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
        return publicTransaction(existing, operations);
      }
      // An unclear CDR outcome must never be re-prepared into fresh
      // operations: doing so would replay a write the CDR may already have
      // accepted. Return the transaction itself (its errorCode/errorMessage
      // are the clarification state) and let a human resolve it.
      const unresolved = await prisma.clinicalTransactionOperation.findFirst({
        where: { transactionId: existing.id, errorCode: { in: OUTCOME_UNKNOWN_ERROR_CODES } },
      });
      if (unresolved) {
        const operations = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: existing.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
        return publicTransaction(existing, operations);
      }
      // A retryable terminal transaction (failed/conflict/partial) under
      // this same clientRequestId must be cleared before preparing fresh -
      // (compositionSessionId, clientRequestId) is unique, so a plain
      // create() here would otherwise violate that constraint on retry.
      // Operations cascade-delete with it.
      await prisma.clinicalTransaction.delete({ where: { id: existing.id } });
    }
  }

  const { session: validated, valid, children } = await validateCompositionSession(sessionId, actor, expectedRevisions);
  if (!valid) {
    // Per-form validity readout ("Discharge Summary valid / Medication 2
    // errors / Nursing Summary not started") so the UI can point the user at
    // exactly which child form needs fixing, not just "something's wrong".
    const messages = children.flatMap((child): Array<{ severity: 'error'; code?: string; path: string; sessionId?: string; message: string }> => {
      if (child.plan?.operation === 'blocked' && child.sessionId && child.plan.state !== 'invalid') {
        return [{ severity: 'error' as const, code: child.plan.state === 'conflict' ? 'COMPOSITION_VERSION_CONFLICT' : 'SECTION_BLOCKED', path: child.blockId, sessionId: child.sessionId, message: child.plan.message || t('Nicht speicherbar') }];
      }
      if (child.plan?.operation === 'skip') return [];
      if (!child.sessionId) return [{ severity: 'error' as const, path: child.blockId, message: t('Dieser Formularteil ist noch nicht ausgefüllt.') }];
      if (child.valid === false) {
        const issues = child.issues && child.issues.length > 0 ? child.issues : [{ code: undefined, message: t('Bitte die Angaben prüfen.') }];
        return issues.map((issue) => ({ severity: 'error' as const, code: issue.code, path: child.blockId, message: issue.message }));
      }
      return [];
    });
    const conflict = children.some((child) => child.plan?.state === 'conflict');
    throw new HttpError(conflict ? 409 : 422, t('Noch nicht alle Formularteile sind vollständig. Bitte die markierten Angaben prüfen.'), {
      code: conflict ? 'CLINICAL_TRANSACTION_CONFLICT' : 'CLINICAL_TRANSACTION_VALIDATION_FAILED',
      messages,
    });
  }
  if (!validated.ehrId) throw new HttpError(422, 'This composition session has no resolved EHR - a patient context is required before saving');

  assertWritableMode(validated.mode);
  if (!await currentPatientMatches(validated)) throw new HttpError(409, 'The patient context changed');
  const pending = children.filter(child => child.sessionId && child.status !== 'submitted' && child.plan?.operation !== 'skip');
  const skipped = children.flatMap((child): SkippedSection[] => (child.plan?.operation === 'skip' && !child.readOnly ? [{
    blockId: child.blockId, state: child.plan.state,
    ...(child.sessionId ? { formSessionId: child.sessionId, revision: child.revision } : {}),
  }] : []));
  // The earlier save turned out to be complete.
  if (!pending.length && finished) return finished;
  if (!pending.length && !skipped.length) throw new HttpError(409, 'No pending forms to submit');
  const childSessionIds = pending.map((child) => child.sessionId as string);
  if (new Set(childSessionIds).size !== childSessionIds.length) throw new HttpError(409, 'A child session cannot be submitted twice');
  const sessions = await prisma.formSession.findMany({ where: { id: { in: childSessionIds } } });
  const sessionById = new Map(sessions.map((row) => [row.id, row]));

  const operationInputs = await Promise.all(pending.map(async (child) => {
    const session = sessionById.get(child.sessionId as string);
    if (!session) throw new HttpError(404, `Child form session ${child.sessionId} not found`);
    if (child.revision !== session.revision || !matchesPreparedContext(session, validated, actor)) throw new HttpError(409, 'Child context or validation changed');
    const prepared = await prepareSubmission(session, actor, 'ehrbase').catch(error => {
      if (!(error instanceof HttpError)) throw error;
      throw new HttpError(error.status, error.message, {
        ...error.details,
        messages: [{ severity: 'error', path: child.blockId, message: error.message }, ...(error.details?.messages || [])],
      });
    });
    return operationOf(session, child.blockId, prepared.data);
  }));
  return createTransaction(validated, operationInputs, actor, { skipped, clientRequestId, description: options.description });
}

/** One section as a save will write it. */
interface PreparedOperation {
  blockId: string;
  formSessionId: string;
  type: OperationType;
  baseVersionUid?: string;
  preparedRevision: number;
  /** Set if a plugin changed the values right before saving. */
  changedValues?: Record<string, unknown>;
  changeDescription?: string | null;
}

export function operationOf(session: SessionRow, blockId: string, values: Record<string, unknown>): PreparedOperation {
  const planned = sectionOperation(session);
  const type: OperationType = planned === 'creation' ? 'create' : planned;
  return {
    blockId, formSessionId: session.id, type, baseVersionUid: writeReference(session), preparedRevision: session.revision,
    changedValues: sameJson(values, session.values) ? undefined : values,
    changeDescription: type !== 'create' ? session.changeDescription : undefined,
  };
}

/** Records what a save is about to write, so that it can be continued after an interruption. */
export async function createTransaction(
  parent: PublicCompositionSession, operationInputs: PreparedOperation[], actor: ClinicalTransactionActor,
  { skipped = [], clientRequestId, description }: { skipped?: SkippedSection[]; clientRequestId?: string; description?: string } = {},
): Promise<PublicClinicalTransaction> {
  const created = await prisma.$transaction(async (tx) => {
    // Persist transformed values and their pinned revision together.
    // A retried commit must never re-run a mutating hook.
    for (const op of operationInputs) {
      if (!op.changedValues) continue;
      const updated = await tx.formSession.updateMany({
        where: { id: op.formSessionId, revision: op.preparedRevision, status: 'ready' },
        data: { values: op.changedValues as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (!updated.count) throw new HttpError(409, 'Session changed while preparing submission');
      op.preparedRevision++;
    }
    const transaction = await tx.clinicalTransaction.create({
      data: {
        compositionSessionId: parent.id,
        compositionRevision: parent.revision,
        ehrId: parent.ehrId as string,
        userId: actor.userId,
        authMode: actor.authMode,
        status: 'ready',
        ...(skipped.length ? { skipped: skipped as unknown as Prisma.InputJsonValue } : {}),
        ...(description ? { description } : {}),
        ...(clientRequestId ? { clientRequestId } : {}),
      },
    });
    await tx.clinicalTransactionOperation.createMany({
      data: operationInputs.map((op, operationIndex) => ({
        operationIndex,
        preparedRevision: op.preparedRevision,
        transactionId: transaction.id,
        formSessionId: op.formSessionId,
        blockId: op.blockId,
        type: op.type,
        ...(op.changeDescription ? { changeDescription: op.changeDescription } : {}),
        ...(op.baseVersionUid ? { baseVersionUid: op.baseVersionUid } : {}),
        status: 'ready' as const,
      })),
    });
    const operations = await tx.clinicalTransactionOperation.findMany({ where: { transactionId: transaction.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
    return { transaction, operations };
  });

  return publicTransaction(created.transaction, created.operations);
}

/**
 * Settles saves of this session whose result never arrived, from whichever
 * page they were started, before anything is written again. Input made since
 * then is not part of them and goes into the new save.
 */
export async function finishOpenTransactions(compositionSessionId: string, actor: ClinicalTransactionActor, revisions?: Record<string, number>) {
  const open = await prisma.clinicalTransaction.findMany({
    // Without a Contribution UID nothing can be looked up (saved by an older version).
    where: { compositionSessionId, status: 'committing', contributionUid: { not: null } }, orderBy: { createdAt: 'asc' },
  });
  let finished: PublicClinicalTransaction | undefined;
  let expectedRevisions = revisions;
  for (const record of open) {
    try {
      finished = await commitClinicalTransaction(record.id, actor);
    } catch (error) {
      if (error instanceof HttpError && error.details?.code === NOT_SAVED) continue;
      throw error;
    }
    // A repeated request may carry newer input, which needs a save of its own.
    await prisma.clinicalTransaction.update({ where: { id: record.id }, data: { clientRequestId: null } });
    // The caller still knows the revisions from before.
    const saved = await prisma.formSession.findMany({ where: { id: { in: finished.operations.map((op) => op.formSessionId) }, status: 'submitted' }, select: { id: true } });
    expectedRevisions = expectedRevisions && Object.fromEntries(Object.entries(expectedRevisions).filter(([id]) => !saved.some((row) => row.id === id)));
  }
  return { finished, expectedRevisions };
}

export async function getClinicalTransaction(id: string, actor: ClinicalTransactionActor): Promise<PublicClinicalTransaction> {
  const { record, operations } = await loadTransaction(id, actor);
  return publicTransaction(record, operations);
}

/** Every save attempt of a composition session, newest first. */
export async function listClinicalTransactions(compositionSessionId: string, actor: ClinicalTransactionActor): Promise<PublicClinicalTransaction[]> {
  const records = await prisma.clinicalTransaction.findMany({
    where: { compositionSessionId, userId: actor.userId },
    include: { operations: { orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] } },
    orderBy: { createdAt: 'desc' }, take: 20,
  });
  return records.map((record) => publicTransaction(record, record.operations));
}

async function markFailed(transactionId: string, error: { code?: string; message: string }, conflict = false): Promise<void> {
  await prisma.$transaction([
    prisma.clinicalTransaction.update({ where: { id: transactionId }, data: { status: conflict ? 'conflict' : 'failed', contributionUid: null, instanceResultVersionUid: null, errorCode: error.code, errorMessage: error.message, revision: { increment: 1 } } }),
    prisma.clinicalTransactionOperation.updateMany({ where: { transactionId, status: { in: ['ready', 'pending'] } }, data: { status: conflict ? 'conflict' : 'failed', errorMessage: error.message } }),
  ]);
}

/**
 * Keeps a transaction resumable after the CDR has already accepted its
 * Contribution: the UID stays persisted, status stays 'committing' (never
 * 'failed' - the CDR state is known and must not be overwritten), and the
 * revision bump releases the claim so a later call can resume readback /
 * local reconciliation. Called only once the checkpoint exists.
 */
async function markResumable(transactionId: string, contributionUid: string, error: { code?: string; message: string }): Promise<void> {
  await prisma.clinicalTransaction.update({
    where: { id: transactionId },
    data: {
      status: 'committing',
      contributionUid,
      errorCode: error.code || 'CLINICAL_TRANSACTION_INCOMPLETE',
      errorMessage: error.message,
      revision: { increment: 1 },
    },
  });
}

/**
 * A POST whose outcome is unknown may still have been committed by the CDR.
 * The transaction stays 'committing' under its reserved Contribution UID, so
 * the next call asks the CDR for it instead of replaying the write.
 */
async function markOutcomeUnknown(transactionId: string, error: { code?: string; message: string }): Promise<void> {
  await prisma.clinicalTransaction.update({
    where: { id: transactionId },
    data: {
      status: 'committing',
      errorCode: error.code || 'CONTRIBUTION_OUTCOME_UNKNOWN',
      errorMessage: error.message,
      revision: { increment: 1 },
    },
  });
}

/**
 * Whether this Composition's grouped save must land as one real
 * Contribution (block if the active provider can't) or may fall back to a
 * best-effort sequential save - the Composition's own `requireAtomicCommit`
 * (its canonical_json extension) wins; unset defers to the connection-wide
 * `requireAtomicCommitByDefault` (itself defaulting to `true` - never
 * silently non-atomic unless a Composition explicitly opts out).
 */
async function resolveRequireAtomicCommit(compositionFormId: string): Promise<boolean> {
  const form = await prisma.form.findUnique({ where: { id: compositionFormId } });
  const definition = form ? getCompositionDefinition((form.canonical_json as any)?.extensions || {}) : undefined;
  if (definition?.requireAtomicCommit !== undefined) return definition.requireAtomicCommit;
  return getConfig().requireAtomicCommitByDefault ?? true;
}

/**
 * Non-atomic fallback commit: saves each operation independently via the
 * exact same single-composition commit() path submitFormSessionToProvider
 * uses (real per-form If-Match conflict detection included), continuing
 * through every operation even if an earlier one fails - a failed operation
 * never blocks the others, and a successful one is never rolled back. The
 * transaction's own final status honestly reflects the mixed outcome
 * ('partial') rather than ever reporting a blanket success.
 */
async function commitSequentialFallback(
  record: { id: string; ehrId: string; description: string | null },
  operations: Array<{ id: string; formSessionId: string; preparedRevision: number | null; type: string; baseVersionUid: string | null; changeDescription: string | null }>,
  sessionById: Map<string, SessionRow>,
  compositionSession: { patientId: string; patientNamespace?: string },
  actor: ClinicalTransactionActor,
  repository: NonNullable<ReturnType<typeof getCompositionRepository>>,
): Promise<PublicClinicalTransaction> {
  let anyFailed = false;
  let anySucceeded = false;
  for (const op of operations) {
    let accepted = false;
    const session = sessionById.get(op.formSessionId)!;
    try {
      const form = await prisma.form.findUnique({ where: { id: session.formId } });
      if (!form) throw new Error(`Form definition for session ${session.id} not found`);
      const definition = migrateCanonicalFormToV1({ ...(form.canonical_json as any), id: form.id }, form.id);
      const context: FormDataProviderContext = {
        mode: session.mode,
        patientId: compositionSession.patientId,
        ...(compositionSession.patientNamespace ? { patientNamespace: compositionSession.patientNamespace } : {}),
        ehrId: record.ehrId,
        sessionId: session.id,
        userId: actor.userId,
        authMode: actor.authMode,
      };
      const opType = op.type as OperationType;
      const result = await repository.commit({
        context,
        form: { id: form.id, version: form.version, definition },
        values: session.values as any,
        ...(op.baseVersionUid ? { reference: op.baseVersionUid } : {}),
        continuesDraft: Boolean(session.draftReference),
        ...(session.sourceReference ? { sourceReference: session.sourceReference } : {}),
        desiredLifecycleState: 'complete',
        ...(opType !== 'create' ? { desiredChangeType: opType } : {}),
        ...(op.changeDescription ? { changeDescription: op.changeDescription } : {}),
      });
      accepted = true;
      await applySuccessfulProviderCommit(session.id, {
        providerId: result.providerId,
        reference: result.reference,
        values: session.values as any,
        lifecycleState: result.lifecycleState,
        lifecycleConfirmed: result.lifecycleConfirmed,
        changeType: opType === 'create' ? undefined : opType,
        changeDescription: op.changeDescription || undefined,
        ehrId: typeof result.metadata?.ehrId === 'string' ? result.metadata.ehrId : record.ehrId,
      }, op.baseVersionUid || undefined, { expectedRevision: session.revision });
      await prisma.clinicalTransactionOperation.update({ where: { id: op.id }, data: { status: 'committed', resultVersionUid: result.reference } });
      await notifySuccessfulSubmission(session, actor, result.providerId, result.reference, definition, result);
      if (result.reference) startPostCommitSteps([{ ehrId: record.ehrId, formSessionId: session.id, formId: session.formId, versionUid: result.reference }]);
      anySucceeded = true;
    } catch (error) {
      anyFailed = true;
      const message = error instanceof Error ? error.message : 'Unknown error saving this form';
      const code = accepted ? 'CLINICAL_TRANSACTION_RECONCILE_PENDING' : (error as { code?: string })?.code;
      if (code && OUTCOME_UNKNOWN_ERROR_CODES.includes(code)) {
        // The write may have landed. Keep it distinct from a proven failure,
        // preserve every already-confirmed operation, and never replay it
        // automatically (prepare refuses to re-prepare such a transaction).
        await prisma.clinicalTransactionOperation.update({ where: { id: op.id }, data: { status: 'pending', errorCode: code, errorMessage: message } });
      } else {
        await prisma.clinicalTransactionOperation.update({ where: { id: op.id }, data: { status: 'failed', errorCode: code, errorMessage: message } });
      }
    }
  }
  const unresolved = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: record.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
  const hasUnknownOutcome = unresolved.some((op) => op.status === 'pending' && op.errorCode && OUTCOME_UNKNOWN_ERROR_CODES.includes(op.errorCode));
  const status = anyFailed ? (anySucceeded || hasUnknownOutcome ? 'partial' : 'failed') : 'committed';
  const finalRecord = await prisma.clinicalTransaction.update({ where: { id: record.id }, data: {
    status,
    contributionUid: null,
    atomic: false,
    ...(status === 'failed' ? { errorCode: 'CLINICAL_TRANSACTION_SEQUENTIAL_FAILED', errorMessage: 'None of the forms could be saved' } : {}),
    revision: { increment: 1 },
  } });
  const finalOperations = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: record.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
  return publicTransaction(finalRecord, finalOperations);
}

async function contributionExists(repository: ReturnType<typeof getCompositionRepository>, context: FormDataProviderContext, contributionUid: string): Promise<boolean> {
  if (!repository) throw new Error('The active data provider cannot look up a Contribution');
  return repository.getContribution(context, contributionUid).then(() => true, (error) => {
    if ((error as { code?: string })?.code === 'CONTRIBUTION_NOT_FOUND') return false;
    throw error;
  });
}

/**
 * The CDR refuses a new document that is already stored: an earlier save of
 * the same section arrived late. The section continues with that document, so
 * the next attempt adds a version to it. The same goes for the document of the
 * form, also if a later version of it arrived late.
 */
async function adoptOwnDocuments(operations: Array<{ formSessionId: string; baseVersionUid: string | null }>, record: { compositionSessionId: string; ehrId: string }, actor: ClinicalTransactionActor): Promise<void> {
  const { ehrId, compositionSessionId } = record;
  const repository = getCompositionRepository('ehrbase');
  try {
    const parent = await prisma.compositionSession.findUnique({ where: { id: compositionSessionId } });
    const versions = parent && await repository?.getVersionHistory({ mode: parent.mode, patientId: parent.patientId, ehrId, userId: actor.userId, authMode: actor.authMode }, compositionSessionId) || [];
    const latest = [...versions].sort((a, b) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0))[0];
    if (latest) await prisma.compositionSession.update({ where: { id: compositionSessionId }, data: { instanceVersionUid: latest.versionUid } });
  } catch (error) {
    console.warn('[clinicalTransactionService] Could not look up the document of a refused form', JSON.stringify(errorOrigin(error)));
  }
  for (const { formSessionId } of operations.filter((op) => !op.baseVersionUid)) {
    try {
      const session = await prisma.formSession.findUnique({ where: { id: formSessionId } });
      if (!session || !repository?.findDocument) continue;
      const context: FormDataProviderContext = {
        mode: session.mode, patientId: session.patientId, ...(session.patientNamespace ? { patientNamespace: session.patientNamespace } : {}),
        ehrId, sessionId: session.id, userId: actor.userId, authMode: actor.authMode,
      };
      const draftReference = await repository.findDocument(context, session.id);
      if (draftReference) await prisma.formSession.updateMany({ where: { id: session.id, status: { not: 'submitted' }, draftReference: null }, data: { providerId: 'ehrbase', draftReference } });
    } catch (error) {
      console.warn('[clinicalTransactionService] Could not look up the document of a refused section', JSON.stringify(errorOrigin(error)));
    }
  }
}

/**
 * Commits an already-prepared, `ready` transaction: re-verifies every
 * operation's expected base version is still current (never a silent
 * commit over a stale base - a mismatch here fails the WHOLE transaction,
 * no partial writes, all local FormSession state untouched), builds each
 * operation's canonical Composition, and commits all of them together as
 * ONE real Contribution.
 *
 * Uses the split provider contract: the POST's Contribution UID is persisted
 * as the first durable checkpoint, before any readback or local update. From
 * that point on the CDR state is known and the same endpoint resumes the
 * transaction - readback and reconciliation run without a second POST, and
 * no failure after the checkpoint is ever reported as 'failed' (that would
 * overwrite a known CDR state). The Contribution is posted under the
 * transaction's own ID, reserved before the POST. If its outcome is unknown,
 * the next call looks that ID up: found means saved, not found means nothing
 * was saved and the transaction fails.
 *
 * `status: committing` is set via a conditional update on `status: 'ready'`
 * (a resumption claims via compare-and-set on the persisted revision) so a
 * duplicate click/retry can never start a second commit for the same
 * transaction.
 */
export async function commitClinicalTransaction(
  id: string, actor: ClinicalTransactionActor,
  /** Collects what plugins have to say about the save. */
  notices: FormSessionMessage[] = [],
): Promise<PublicClinicalTransaction> {
  const { record, operations } = await loadTransaction(id, actor);
  if (record.status === 'committed') return publicTransaction(record, operations); // idempotent: already done

  const resuming = record.status === 'committing' && Boolean(record.contributionUid);
  let contributionUid = resuming ? record.contributionUid || undefined : undefined;
  // Reserved, but not confirmed by the CDR as far as this record knows.
  const reserved = resuming && contributionUid === record.id;

  if (record.status === 'ready') {
    const claimed = await prisma.clinicalTransaction.updateMany({ where: { id: record.id, status: 'ready' }, data: { status: 'committing', contributionUid: record.id, revision: { increment: 1 } } });
    if (claimed.count === 0) {
      throw new HttpError(409, `Transaction is '${record.status}', not ready to commit`, { code: 'CLINICAL_TRANSACTION_NOT_READY' });
    }
  } else if (resuming) {
    // Authorized resumption of an already accepted Contribution: claim via
    // compare-and-set on the checkpoint revision, so only one request may
    // read it back / reconcile at a time.
    if (reserved && !record.errorCode && Date.now() - record.updatedAt.getTime() < ABANDONED_AFTER_MS) {
      throw new HttpError(409, t('Das Speichern läuft noch. Bitte in zwei Minuten erneut versuchen.'), { code: 'CLINICAL_TRANSACTION_COMMIT_IN_PROGRESS' });
    }
    const claimed = await prisma.clinicalTransaction.updateMany({
      where: { id: record.id, status: 'committing', revision: record.revision, contributionUid },
      data: { revision: { increment: 1 } },
    });
    if (claimed.count === 0) {
      throw new HttpError(409, 'This transaction is already being resumed by another request', { code: 'CLINICAL_TRANSACTION_COMMIT_IN_PROGRESS' });
    }
  } else if (record.status === 'committing') {
    // Saved by an older version without a reserved UID: the outcome cannot be
    // looked up and must not be replayed.
    const code = record.errorCode && OUTCOME_UNKNOWN_ERROR_CODES.includes(record.errorCode) ? record.errorCode : 'CLINICAL_TRANSACTION_COMMIT_IN_PROGRESS';
    throw new HttpError(409, record.errorMessage || 'This transaction is already being committed by another request', { code });
  } else {
    throw new HttpError(409, `Transaction is '${record.status}', not ready to commit`, { code: 'CLINICAL_TRANSACTION_NOT_READY' });
  }

  let postAttempted = false;
  try {
    const skipped = (Array.isArray(record.skipped) ? record.skipped : []) as unknown as SkippedSection[];
    const sessions = await prisma.formSession.findMany({ where: { id: { in: [...operations.map((op) => op.formSessionId), ...skipped.flatMap((item) => item.formSessionId ?? [])] } } });
    const sessionById = new Map(sessions.map((row) => [row.id, row]));

    const compositionSession = await getCompositionSession(record.compositionSessionId, actor);
    // A section changed after the form was saved takes the place of the one saved with it.
    const replaced = new Map<string, string>();
    for (const op of operations) {
      if (compositionSession.children.some((child) => child.sessionId === op.formSessionId)) continue;
      const saved = await savedSection(compositionSession, op.blockId, op.baseVersionUid);
      if (saved) replaced.set(saved.id, op.formSessionId);
    }
    // Compare both local revisions and external versions. A local PATCH or
    // detached block need not change any CDR reference.
    if (!contributionUid) {
      const conflicts: string[] = [];
      if (compositionSession.mode === 'view' || compositionSession.status === 'cancelled'
        || compositionSession.ehrId !== record.ehrId || compositionSession.revision !== record.compositionRevision
        || !await currentPatientMatches(compositionSession)) {
        conflicts.push('Composition or patient context changed');
      }
      for (const op of operations) {
        const session = sessionById.get(op.formSessionId);
        if (!session) { conflicts.push(`${op.formSessionId}: no longer exists`); continue; }
        if (op.preparedRevision !== session.revision || !matchesPreparedContext(session, compositionSession, actor)) {
          conflicts.push(`${session.id}: session changed since validation`);
        }
        const current = writeReference(session) ?? null;
        const expected = op.baseVersionUid ?? null;
        if (current !== expected) {
          conflicts.push(`${op.formSessionId}: expected base ${expected || '(none)'}, found ${current || '(none)'}`);
        }
      }
      // Input made since then must not be left out silently.
      for (const item of skipped) {
        if (item.formSessionId && sessionById.get(item.formSessionId)?.revision !== item.revision) conflicts.push(`${item.formSessionId}: session changed since validation`);
      }
      if (conflicts.length > 0) {
        const message = `One or more forms changed since this save was prepared: ${conflicts.join('; ')}`;
        await markFailed(record.id, { code: 'CLINICAL_TRANSACTION_CONFLICT', message }, true);
        throw new HttpError(409, message, { code: 'CLINICAL_TRANSACTION_CONFLICT' });
      }
    }

    const repository = getCompositionRepository('ehrbase');
    const context: FormDataProviderContext & { ehrId: string } = {
      mode: compositionSession.mode,
      patientId: compositionSession.patientId,
      ...(compositionSession.patientNamespace ? { patientNamespace: compositionSession.patientNamespace } : {}),
      ehrId: record.ehrId,
      userId: actor.userId,
      authMode: actor.authMode,
    };

    let instance: PreparedFormInstance | undefined;
    if (!contributionUid && repository?.supportsContribution) {
      const written = await Promise.all(operations.map(async (op) => [op.formSessionId, {
        versionUid: await repository.nextVersionUid(context, op.baseVersionUid ? { precedingVersionUid: op.baseVersionUid } : { documentId: op.formSessionId }),
        outcome: op.type === 'create' ? 'created' as const : 'changed' as const,
      }] as const));
      const children = compositionSession.children.map((child) => ({ ...child, ...(child.sessionId ? { sessionId: replaced.get(child.sessionId) ?? child.sessionId } : {}) }));
      instance = await prepareFormInstance({ ...compositionSession, children }, new Map(written), { context, repository });
    }
    if (!contributionUid && !operations.length && !instance) {
      // Nothing to save is a success, but never an empty Contribution.
      return publicTransaction(await prisma.clinicalTransaction.update({ where: { id: record.id }, data: { status: 'committed', contributionUid: null, revision: { increment: 1 } } }), []);
    }

    // EHRbase always takes a Contribution. Saving one by one would leave the
    // form without its own document and is only for providers that have neither.
    if (!contributionUid && !repository?.supportsContribution) {
      const requireAtomic = await resolveRequireAtomicCommit(compositionSession.compositionFormId);
      if (requireAtomic) {
        const message = 'The active data provider does not support atomic multi-composition saves (Contribution)';
        await markFailed(record.id, { code: 'CONTRIBUTION_UNSUPPORTED', message });
        throw new HttpError(409, message, { code: 'CONTRIBUTION_UNSUPPORTED' });
      }
      if (!repository) {
        const message = 'The active data provider does not support saving Compositions at all';
        await markFailed(record.id, { code: 'PROVIDER_UNSUPPORTED', message });
        throw new HttpError(409, message, { code: 'PROVIDER_UNSUPPORTED' });
      }
      // This Composition explicitly opted out of requiring atomicity
      // (requireAtomicCommit: false) - fall back to a best-effort
      // sequential per-form save, exactly the same commit() path (and the
      // same real If-Match conflict detection) submitFormSessionToProvider
      // already uses for a single form. Never claims atomicity: represented
      // explicitly as 'partial' (some succeeded, some failed) rather than a
      // blanket "saved successfully", and no operation is skipped just
      // because an earlier one failed.
      return commitSequentialFallback(record, operations, sessionById, compositionSession, actor, repository);
    }

    // The form's own document is part of the save but no operation of it: those stand for sections.
    const instanceIndex = operations.length;
    const instanceOperation = (data: Record<string, unknown>, baseVersionUid?: string | null): ContributionOperation => ({
      operationIndex: instanceIndex, correlationId: record.id, data,
      ...(baseVersionUid ? { precedingVersionUid: baseVersionUid, desiredChangeType: 'modification' } : { documentId: record.compositionSessionId, desiredChangeType: 'creation' }),
    });
    const withInstance = Boolean(instance || (contributionUid && record.instanceResultVersionUid));

    let readbackInput: ContributionCommitInput;
    let readbackEhrId = record.ehrId;
    if (!contributionUid) {
      const webTemplateCache = new Map<string, ReturnType<typeof getRemoteWebTemplate>>();
      const loadTemplate = (templateId: string) => {
        const template = webTemplateCache.get(templateId) ?? getRemoteWebTemplate(templateId);
        webTemplateCache.set(templateId, template);
        return template;
      };
      const sectionOperations = await Promise.all(operations.map(async (op, operationIndex): Promise<ContributionOperation> => {
        const session = sessionById.get(op.formSessionId)!;
        const data = await buildSessionDocument(session, {
          context: { ...context, ehrId: record.ehrId }, repository: repository!, baseVersionUid: op.baseVersionUid,
          composerName: actor.userId, path: op.blockId ?? undefined, loadTemplate,
        });
        // EHRbase rejects change type CREATION whenever preceding_version_uid
        // is also set (a "creation" is definitionally the first version - see
        // the concurrency re-check above for why op.baseVersionUid can very
        // well be non-null even for a 'create'-typed operation: an autosaved
        // EHRbase draft already exists for a child that hasn't reached
        // lifecycleState 'complete' yet). Once a preceding version exists,
        // this commit is really writing the next version of that draft - a
        // modification - regardless of the app's own not-yet-'complete'
        // lifecycle label. Confirmed live (2026-09-02) as the very next
        // EHRbase-side rejection surfaced once the concurrency false-positive
        // above was fixed: "Invalid version. Change type CREATION, but also
        // set 'preceding_version_uid' attribute".
        const desiredChangeType: 'creation' | 'modification' | 'amendment' = op.baseVersionUid
          ? (op.type === 'create' ? 'modification' : toDesiredChangeType(op.type as OperationType))
          : toDesiredChangeType(op.type as OperationType);
        return {
          operationIndex,
          correlationId: op.id,
          data,
          ...(op.baseVersionUid ? { precedingVersionUid: op.baseVersionUid } : { documentId: op.formSessionId }),
          desiredChangeType,
          ...(op.changeDescription ? { changeDescription: op.changeDescription } : {}),
        };
      }));

      const builtOperations = [...sectionOperations, ...(instance ? [instanceOperation(instance.data, instance.baseVersionUid)] : [])];
      if (instance) {
        // Whoever continues after an interruption has to know that it was sent along.
        await prisma.clinicalTransaction.update({ where: { id: record.id }, data: { instanceBaseVersionUid: instance.baseVersionUid ?? null, instanceResultVersionUid: instance.versionUid } });
      }

      postAttempted = true;
      const posted = await repository!.postContribution({
        context,
        operations: builtOperations,
        contributionId: record.id,
        ...(record.description ? { transactionDescription: record.description } : {}),
      }).catch(async (error) => {
        if (!OUTCOME_UNKNOWN_ERROR_CODES.includes(error?.code) || !await contributionExists(repository, context, record.id).catch(() => false)) throw error;
        return { contributionUid: record.id, ehrId: record.ehrId };
      });
      contributionUid = posted.contributionUid;
      readbackEhrId = posted.ehrId;
      // First durable checkpoint: whatever happens next, the accepted
      // Contribution UID is persisted before the CDR is read back.
      await prisma.clinicalTransaction.update({
        where: { id: record.id },
        data: { status: 'committing', contributionUid, errorCode: null, errorMessage: null },
      });
      readbackInput = {
        context,
        operations: builtOperations,
        ...(record.description ? { transactionDescription: record.description } : {}),
      };
    } else {
      if (reserved && !await contributionExists(repository, context, contributionUid)) {
        const message = t('Das letzte Speichern ist nicht angekommen, es wurde nichts gespeichert. Bitte erneut speichern.');
        await markFailed(record.id, { code: NOT_SAVED, message });
        throw new HttpError(409, message, { code: NOT_SAVED });
      }
      // Resume: readback correlation only needs each operation's index and
      // preceding version - never rebuild canonical data or require the
      // CDR's web template tree again.
      readbackInput = {
        context,
        operations: [...operations.map((op, operationIndex): ContributionOperation => ({
          operationIndex,
          correlationId: op.id,
          data: {},
          ...(op.baseVersionUid ? { precedingVersionUid: op.baseVersionUid } : { documentId: op.formSessionId }),
          desiredChangeType: toDesiredChangeType(op.type as OperationType),
        })), ...(withInstance ? [instanceOperation({}, record.instanceBaseVersionUid)] : [])],
      };
    }

    const checkpointUid = contributionUid as string;
    let commitResult;
    try {
      if (!repository) throw new Error('The active data provider cannot read the accepted Contribution back');
      commitResult = await repository.readBackContribution(readbackInput, checkpointUid, readbackEhrId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The accepted Contribution could not be read back';
      await markResumable(record.id, checkpointUid, { code: 'CLINICAL_TRANSACTION_READBACK_PENDING', message });
      throw new HttpError(502, message, { code: 'CLINICAL_TRANSACTION_READBACK_PENDING' });
    }

    const resultByIndex = new Map(commitResult.versions.map((v) => [v.operationIndex, v.versionUid]));
    const missing = operations
      .map((op, operationIndex) => ({ op, operationIndex }))
      .filter(({ operationIndex }) => !resultByIndex.get(operationIndex));
    const instanceVersionUid = withInstance ? resultByIndex.get(instanceIndex) : undefined;
    if (missing.length > 0 || (withInstance && !instanceVersionUid)) {
      // A missing version is never an overall success: the CDR accepted the
      // Contribution but has not confirmed every version yet.
      const message = `The CDR accepted Contribution ${checkpointUid}, but no result version was confirmed for: ${[...missing.map(({ op }) => op.formSessionId), ...(withInstance && !instanceVersionUid ? [record.compositionSessionId] : [])].join(', ')}`;
      await Promise.all(missing.map(({ op }) => prisma.clinicalTransactionOperation.update({
        where: { id: op.id },
        data: { status: 'pending', errorCode: 'CLINICAL_TRANSACTION_VERSION_MISSING', errorMessage: 'No result version confirmed by the CDR for this operation yet' },
      })));
      await markResumable(record.id, checkpointUid, { code: 'CLINICAL_TRANSACTION_INCOMPLETE', message });
      throw new HttpError(502, message, { code: 'CLINICAL_TRANSACTION_INCOMPLETE' });
    }

    const changedSince = new Set<string>();
    try {
      // Session update, version event and operation update are confirmed
      // together; every write is absolute/upsert-by-UID, so repeating this
      // after a crash is side-effect free.
      await prisma.$transaction(async (tx) => {
        for (const [operationIndex, op] of operations.entries()) {
          const versionUid = resultByIndex.get(operationIndex) as string;
          // Already confirmed by an earlier reconcile attempt: skip so a
          // repeat is side-effect free (no extra session revision).
          if (op.status === 'committed' && op.resultVersionUid === versionUid) continue;
          const session = sessionById.get(op.formSessionId);
          if (!session) throw new Error(`Form session ${op.formSessionId} no longer exists`);
          if (op.preparedRevision === null) {
            throw new Error('The CDR accepted the transaction but the local session revision is unknown. Manual reconciliation required.');
          }
          if (session.revision !== op.preparedRevision) {
            // Edited after this save: the document is stored, the newer input
            // is still open and becomes its next version. A section closed
            // meanwhile stays closed.
            if (!['submitted', 'cancelled'].includes(session.status)) {
              await tx.formSession.update({ where: { id: session.id, revision: session.revision }, data: { providerId: 'ehrbase', draftReference: versionUid } });
            }
            changedSince.add(session.id);
          } else await applySuccessfulProviderCommit(session.id, {
            providerId: 'ehrbase',
            reference: versionUid,
            values: session.values as any,
            lifecycleState: 'complete',
            lifecycleConfirmed: true,
            changeType: op.type === 'create' ? undefined : (op.type as 'modification' | 'amendment'),
            changeDescription: op.changeDescription || undefined,
            ehrId: readbackEhrId,
          }, op.baseVersionUid || undefined, { tx, requireVersionEvent: true, expectedRevision: op.preparedRevision });
          await tx.clinicalTransactionOperation.update({
            where: { id: op.id },
            data: { status: 'committed', resultVersionUid: versionUid, errorCode: null, errorMessage: null },
          });
        }
        for (const [saved, formSessionId] of replaced) if (!changedSince.has(formSessionId)) await replaceSection(tx, record.compositionSessionId, saved, formSessionId);
        if (instanceVersionUid) await tx.compositionSession.update({ where: { id: record.compositionSessionId }, data: { instanceVersionUid } });
      });
    } catch (error) {
      const message = `Contribution ${checkpointUid} was accepted but its local session/version updates could not be confirmed: ${error instanceof Error ? error.message : 'unknown error'}`;
      await markResumable(record.id, checkpointUid, { code: 'CLINICAL_TRANSACTION_RECONCILE_PENDING', message });
      throw new HttpError(502, message, { code: 'CLINICAL_TRANSACTION_RECONCILE_PENDING' });
    }

    const finalOperations = await prisma.clinicalTransactionOperation.findMany({ where: { transactionId: record.id }, orderBy: [{ operationIndex: 'asc' }, { createdAt: 'asc' }] });
    const unconfirmed = finalOperations.filter((op) => op.status !== 'committed' || !op.resultVersionUid);
    if (unconfirmed.length > 0) {
      const message = `Contribution ${checkpointUid} was accepted but not every version/local update is confirmed yet (${unconfirmed.map((op) => op.formSessionId).join(', ')})`;
      await markResumable(record.id, checkpointUid, { code: 'CLINICAL_TRANSACTION_INCOMPLETE', message });
      throw new HttpError(502, message, { code: 'CLINICAL_TRANSACTION_INCOMPLETE' });
    }

    const committed = await prisma.clinicalTransaction.update({
      where: { id: record.id },
      data: { status: 'committed', contributionUid: checkpointUid, ...(instanceVersionUid ? { instanceResultVersionUid: instanceVersionUid } : {}), atomic: true, errorCode: null, errorMessage: null, revision: { increment: 1 } },
    });
    for (const [index, op] of operations.entries()) {
      if (op.status === 'committed' || changedSince.has(op.formSessionId)) continue;
      const session = sessionById.get(op.formSessionId);
      if (session) notices.push(...await notifySuccessfulSubmission(session, actor, 'ehrbase', resultByIndex.get(index)));
    }
    startPostCommitSteps(operations.flatMap((op, index) => {
      const session = sessionById.get(op.formSessionId);
      const versionUid = resultByIndex.get(index);
      return session && versionUid && !changedSince.has(session.id) ? [{ ehrId: readbackEhrId, formSessionId: session.id, formId: session.formId, versionUid }] : [];
    }));
    return publicTransaction(committed, finalOperations);
  } catch (error) {
    if (error instanceof HttpError) {
      if (!postAttempted && !contributionUid && error.details?.code !== 'CLINICAL_TRANSACTION_CONFLICT'
        && !['CONTRIBUTION_UNSUPPORTED', 'PROVIDER_UNSUPPORTED'].includes(error.details?.code || '')) {
        await markFailed(record.id, { code: error.details?.code, message: error.message });
      }
      throw error;
    }
    const message = error instanceof Error ? error.message : 'Unknown error committing the transaction';
    const code = (error as { code?: string })?.code;
    if (contributionUid) {
      // The CDR accepted the Contribution - its state is known and must
      // never be overwritten as 'failed'. Keep the checkpoint resumable.
      await markResumable(record.id, contributionUid, { code: code || 'CLINICAL_TRANSACTION_RECONCILE_PENDING', message });
      throw new HttpError(502, message, { code: code || 'CLINICAL_TRANSACTION_RECONCILE_PENDING' });
    }
    if (postAttempted && code && OUTCOME_UNKNOWN_ERROR_CODES.includes(code)) {
      await markOutcomeUnknown(record.id, { code, message });
      throw new HttpError(409, message, { code });
    }
    const isConflict = code === 'CONTRIBUTION_VERSION_CONFLICT' || code === 'CLINICAL_TRANSACTION_CONFLICT';
    if (code === 'COMPOSITION_NOT_PRESERVABLE') {
      await markFailed(record.id, { code, message });
      throw new HttpError(409, message, { code });
    }
    if (code === 'CONTRIBUTION_VERSION_CONFLICT') await adoptOwnDocuments(operations, record, actor);
    await markFailed(record.id, { code, message }, isConflict);
    throw new HttpError(isConflict ? 409 : 502, message, { code: code || 'CLINICAL_TRANSACTION_COMMIT_FAILED' });
  }
}
