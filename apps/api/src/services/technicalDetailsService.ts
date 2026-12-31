import { currentLanguage, formName, getCompositionDefinition, type FormDataProviderContext } from 'core';
import type { PostCommitStep } from '@prisma/client';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { clinicalQueryParameters, ehrbaseQueryName } from './aqlFunctionService';
import { listClinicalTransactions } from './clinicalTransactionService';
import { getCompositionRepository } from './compositionRepository';
import { getCompositionSession, type CompositionSessionActor } from './compositionSessionService';
import { writeReference } from './formSessionLifecycle';
import { buildSessionDocument } from './sessionDocument';

/** What administrators need to follow a save: the sections with their
 * versions, the AQL behind the widgets, every save attempt and what still has
 * to happen afterwards. Reading only; nothing here changes clinical data. */

const STEP_LIMIT = 100;

function publicStep(step: PostCommitStep) {
  const path = (step.payload as { path?: unknown } | null)?.path;
  // While a step runs, nextAttemptAt is only its lease.
  const running = step.status === 'pending' && step.attempts > 0 && !step.lastError;
  return {
    id: step.id, kind: step.kind, ...(typeof path === 'string' ? { path } : {}),
    versionUid: step.versionUid, ehrId: step.ehrId, formSessionId: step.formSessionId,
    status: step.status, attempts: step.attempts,
    ...(running ? { running } : {}),
    ...(step.status === 'pending' && !running ? { nextAttemptAt: step.nextAttemptAt.toISOString() } : {}),
    ...(step.lastError ? { lastError: step.lastError } : {}),
    createdAt: step.createdAt.toISOString(), updatedAt: step.updatedAt.toISOString(),
  };
}
export type PublicPostCommitStep = ReturnType<typeof publicStep>;

/** `open` leaves out what already worked. */
export async function listPostCommitSteps(filter: { ehrId?: string; formSessionIds?: string[]; open?: boolean }): Promise<PublicPostCommitStep[]> {
  const rows = await prisma.postCommitStep.findMany({
    where: {
      ...(filter.ehrId ? { ehrId: filter.ehrId } : {}),
      ...(filter.formSessionIds ? { formSessionId: { in: filter.formSessionIds } } : {}),
      ...(filter.open ? { status: { in: ['pending', 'failed'] } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: STEP_LIMIT,
  });
  return rows.map(publicStep);
}

export async function getTechnicalDetails(id: string, actor: CompositionSessionActor, encounterId?: string) {
  const session = await getCompositionSession(id, actor);
  const childIds = session.children.flatMap((child) => child.sessionId ?? []);
  const [form, rows, transactions, steps] = await Promise.all([
    prisma.form.findUnique({ where: { id: session.compositionFormId } }),
    prisma.formSession.findMany({ where: { id: { in: childIds } } }),
    listClinicalTransactions(session.id, actor),
    listPostCommitSteps({ formSessionIds: childIds }),
  ]);
  const blocks = (form ? getCompositionDefinition((form.canonical_json as any)?.extensions || {}) : undefined)?.pages.flatMap((page) => page.blocks) ?? [];
  const dataBlocks = blocks.flatMap((block) => block.type === 'data' && block.widgetId ? [{ ...block, widgetId: block.widgetId }] : []);
  const [forms, widgets] = await Promise.all([
    prisma.form.findMany({ where: { id: { in: rows.map((row) => row.formId) } }, select: { id: true, name: true, version: true, canonical_json: true } }),
    prisma.dataWidget.findMany({ where: { id: { in: dataBlocks.map((block) => block.widgetId) } } }),
  ]);
  const queries = await prisma.aqlFunction.findMany({ where: { id: { in: widgets.map((widget) => widget.aqlFunctionId) } } });
  return {
    session: { id: session.id, ehrId: session.ehrId, revision: session.revision, status: session.status },
    sections: session.children.flatMap((child) => {
      const row = rows.find((item) => item.id === child.sessionId);
      if (!row) return [];
      const definition = forms.find((item) => item.id === row.formId);
      return [{
        blockId: child.blockId, formSessionId: row.id, formId: row.formId, formName: definition && formName(definition, currentLanguage()), formVersion: definition?.version,
        mode: row.mode, status: child.status, revision: row.revision, changeType: row.changeType,
        providerReference: row.providerReference, baseVersionUid: row.status === 'submitted' ? null : writeReference(row) ?? null, draftReference: row.draftReference, sourceReference: row.sourceReference,
      }];
    }),
    queries: dataBlocks.flatMap((block) => {
      const widget = widgets.find((item) => item.id === block.widgetId);
      const query = queries.find((item) => item.id === widget?.aqlFunctionId);
      return widget && query ? [{
        blockId: block.id, widgetName: widget.name, name: ehrbaseQueryName(query.packageName, query.name), query: query.query,
        parameters: clinicalQueryParameters(query.parameters, {
          patientId: session.patientId, patientNamespace: session.patientNamespace, ehrId: session.ehrId, encounterId,
        }),
      }] : [];
    }),
    transactions,
    steps,
  };
}

/** The stored document of a section and, while it is still open, the document
 * its current draft would become. Each half fails on its own. */
export async function getSectionDocument(id: string, formSessionId: string, actor: CompositionSessionActor) {
  const session = await getCompositionSession(id, actor);
  if (!session.children.some((child) => child.sessionId === formSessionId)) throw new HttpError(404, 'Section not found in this composition session');
  const row = await prisma.formSession.findUnique({ where: { id: formSessionId } });
  const repository = getCompositionRepository('ehrbase');
  if (!row || !session.ehrId || !repository) throw new HttpError(404, 'This section has no openEHR document');
  const context: FormDataProviderContext & { ehrId: string } = {
    mode: row.mode, patientId: session.patientId, ...(session.patientNamespace ? { patientNamespace: session.patientNamespace } : {}),
    ehrId: session.ehrId, userId: actor.userId, authMode: actor.authMode,
  };
  const attempt = async (read: () => Promise<Record<string, unknown>>) => {
    try { return { document: await read() }; } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  };
  const stored = row.status === 'submitted' || row.mode !== 'create' ? row.providerReference ?? row.draftReference : row.draftReference ?? row.providerReference;
  return {
    ...(stored ? { stored: { versionUid: stored, ...await attempt(() => repository.readDocument(context, stored)) } } : {}),
    ...(row.status !== 'submitted' && row.mode !== 'view' ? { draft: await attempt(() => buildSessionDocument(row, {
      context, repository, baseVersionUid: writeReference(row), composerName: actor.userId,
    })) } : {}),
  };
}
