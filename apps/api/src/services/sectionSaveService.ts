import type { FormSession as SessionRow } from '@prisma/client';
import { t, type FormSession, type FormSessionMessage } from 'core';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { commitClinicalTransaction, createTransaction, finishOpenTransactions, operationOf } from './clinicalTransactionService';
import { getCompositionRepository } from './compositionRepository';
import { getCompositionSession, type PublicCompositionSession } from './compositionSessionService';
import { compositionUidFromReference } from './formIdentity';
import { assertOwner, submitChangeType, writeReference, type SessionActor } from './formSessionLifecycle';
import { checkForSubmission, getFormSession, otherSectionVersion, prepareSubmission, savedSection, submitFormSessionToProvider, type SubmitOptions } from './formSessionService';

/**
 * Saves a section on its own: one that is changed after the form was saved, or
 * one that is finalized before the rest. In EHRbase the form follows in the
 * same Contribution, so it never names an outdated document of its own.
 * Anything that is no part of a form is saved as before.
 */
export async function submitSection(id: string, providerId: string, actor: SessionActor, options: SubmitOptions = {}): Promise<{ session: FormSession; provider: unknown }> {
  const form = providerId === 'ehrbase' ? await formOf(id, actor) : undefined;
  if (!form) return submitFormSessionToProvider(id, providerId, actor, options);
  // The answer to an earlier attempt may have been lost.
  await finishOpenTransactions(form.id, actor);
  const earlier = await prisma.formSession.findUnique({ where: { id } });
  if (earlier?.status === 'submitted') return answer(earlier, form, actor);

  const { validation } = await checkForSubmission(id, providerId, actor, options);
  const session = await prisma.formSession.findUnique({ where: { id } });
  if (!session || session.revision !== validation.session.revision) throw new HttpError(409, t('Der Entwurf wurde inzwischen geändert.'), { code: 'SESSION_REVISION_CONFLICT' });
  const prepared = await prepareSubmission(session, actor, providerId);
  const changed = {
    ...session, changeType: submitChangeType(session.lifecycleState, options.changeType, session.changeType) ?? session.changeType,
    changeDescription: options.changeDescription ?? session.changeDescription,
  };
  const transaction = await createTransaction(await getCompositionSession(form.id, actor), [operationOf(changed, session.blockId!, prepared.data)], actor);
  const notices: FormSessionMessage[] = [];
  await commitClinicalTransaction(transaction.id, actor, notices).catch(async (error) => { throw await asDocumentConflict(error, session, form, actor); });
  const saved = await prisma.formSession.findUnique({ where: { id } });
  return answer(saved!, form, actor, [...(validation.session.messages || []), ...prepared.messages, ...notices]);
}

/** The form whose document has to follow when this section is saved. */
async function formOf(id: string, actor: SessionActor): Promise<PublicCompositionSession | undefined> {
  const session = await prisma.formSession.findUnique({ where: { id } });
  if (!session?.compositionSessionId || !session.blockId || session.mode === 'view') return undefined;
  assertOwner(session, actor);
  const record = await prisma.compositionSession.findUnique({ where: { id: session.compositionSessionId } });
  // Someone who only looks at a form fills none in.
  if (!record?.ehrId || record.mode === 'view' || record.status === 'cancelled') return undefined;
  const form = await getCompositionSession(record.id, actor);
  if (form.children.some((child) => child.sessionId === id)) return form;
  if (session.mode !== 'edit') return undefined;
  const saved = await savedSection(record, session.blockId, writeReference(session));
  if (saved && saved.formId !== session.formId) throw otherSectionVersion();
  return saved && form;
}

async function answer(session: SessionRow, form: PublicCompositionSession, actor: SessionActor, messages: FormSessionMessage[] = []) {
  return {
    session: { ...await getFormSession(session.id, actor), ...(messages.length ? { messages } : {}) },
    provider: {
      providerId: 'ehrbase', reference: session.providerReference ?? undefined, lifecycleState: session.lifecycleState, lifecycleConfirmed: session.lifecycleConfirmed,
      metadata: { ehrId: form.ehrId },
    },
  };
}

/** The user can only decide about a newer version of their own document, so it has to be told apart from one of the form. */
async function asDocumentConflict(error: unknown, session: SessionRow, form: PublicCompositionSession, actor: SessionActor): Promise<unknown> {
  const base = writeReference(session);
  const uid = compositionUidFromReference(base);
  if (!(error instanceof HttpError) || error.details?.code !== 'CONTRIBUTION_VERSION_CONFLICT' || !uid) return error;
  const context = { mode: session.mode, patientId: session.patientId, ehrId: form.ehrId, userId: actor.userId, authMode: actor.authMode };
  const versions = await getCompositionRepository('ehrbase')?.getVersionHistory(context, uid).catch(() => []) ?? [];
  const number = (versionUid: string | undefined) => Number(versionUid?.split('::')[2] ?? 0);
  // Otherwise another section of the same form was saved at the same moment. The next attempt starts from there.
  if (!versions.some((version) => number(version.versionUid) > number(base))) {
    return new HttpError(409, t('Dieses Formular wurde gerade an anderer Stelle gespeichert. Die eigenen Eingaben sind noch nicht gespeichert. Bitte erneut speichern.'), { code: 'CONTRIBUTION_VERSION_CONFLICT' });
  }
  return new HttpError(409, t('Dieses Dokument wurde inzwischen an anderer Stelle geändert. Die eigenen Eingaben wurden nicht gespeichert.'), { code: 'COMPOSITION_VERSION_CONFLICT' });
}
