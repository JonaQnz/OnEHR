import { isDeepStrictEqual } from 'node:util';
import { t, type FormDataProviderContext } from 'core';
import { buildFormInstance, readFormInstance, type FormInstance, type FormInstancePart } from 'openehr-engine';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import type { CompositionRepository } from './compositionRepository';
import type { PublicCompositionSession } from './compositionSessionService';
import { checksumToPublish } from './formChecksum';
import { formUid } from './formIdentity';
import { provideFormInstanceTemplate } from './formInstanceTemplate';
import { writeReference } from './formSessionLifecycle';
import { authorOf } from './userService';

/** What a save writes, by form session. */
export type WrittenDocuments = ReadonlyMap<string, { versionUid: string; outcome: 'created' | 'changed' }>;

export interface PreparedFormInstance {
  data: Record<string, unknown>;
  /** The version it replaces. */
  baseVersionUid?: string;
  /** The version it will be. */
  versionUid: string;
}

/**
 * The document that makes a filled-in form more than its sections: it is saved
 * together with them and names each of their documents, also those this save
 * leaves as they are. There is none if nothing was written or confirmed, and no
 * new version if nothing would be different.
 */
export async function prepareFormInstance(
  session: PublicCompositionSession, written: WrittenDocuments,
  { context, repository }: { context: FormDataProviderContext & { ehrId: string }; repository: Pick<CompositionRepository, 'nextVersionUid' | 'readDocument'> },
): Promise<PreparedFormInstance | undefined> {
  const ids = session.children.flatMap((child) => child.sessionId ?? []);
  const [record, sections] = await Promise.all([
    prisma.compositionSession.findUnique({ where: { id: session.id }, select: { instanceVersionUid: true } }),
    prisma.formSession.findMany({ where: { id: { in: ids } }, select: { id: true, formId: true, mode: true, changeType: true, providerReference: true, draftReference: true } }),
  ]);
  const sectionById = new Map(sections.map((row) => [row.id, row]));
  const formIds = [session.compositionFormId, ...session.children.map((child) => child.formId), ...sections.map((row) => row.formId)];
  const forms = new Map((await prisma.form.findMany({ where: { id: { in: [...new Set(formIds)] } } })).map((row) => [row.id, row]));

  const parts = session.children.flatMap((child, index): FormInstancePart[] => {
    const row = child.sessionId ? sectionById.get(child.sessionId) : undefined;
    const saved = documentOf(child, row, row && written.get(row.id));
    const form = forms.get(row?.formId ?? child.formId);
    if (!form) {
      if (saved.versionUid) throw new HttpError(404, `Form definition for session ${row?.id} not found`);
      return [];
    }
    return [{
      blockId: child.blockId, sequence: index + 1, formId: formUid(form), formVersion: form.version, outcome: saved.outcome,
      ...(saved.versionUid ? { document: { ehrId: context.ehrId, versionUid: saved.versionUid } } : {}),
    }];
  });
  // Confirming what is stored is filling in a form as well, unlike looking at
  // it or opening a document from a widget and leaving it as it is.
  const own = new Set(session.children.flatMap((child, index) => (child.widget ? [] : [index + 1])));
  if (!written.size && !parts.some((part) => part.document && part.outcome !== 'displayed' && own.has(part.sequence))) return undefined;

  const baseVersionUid = record?.instanceVersionUid ?? undefined;
  if (baseVersionUid && !written.size) {
    const stored = readFormInstance(await repository.readDocument(context, baseVersionUid));
    if (isDeepStrictEqual(stored?.parts, parts)) return undefined;
  }
  const { state } = await provideFormInstanceTemplate();
  if (state === 'missing' || state === 'denied') {
    throw new HttpError(409, t('Es wurde nichts gespeichert: In EHRbase fehlt das Template für ausgefüllte Formulare, oder onEHR darf es nicht lesen. Die Administration kann es unter „Einstellungen“ → „Verbindungen“ prüfen.'), { code: 'FORM_INSTANCE_TEMPLATE_MISSING' });
  }
  const form = forms.get(session.compositionFormId);
  if (!form) throw new HttpError(404, 'Composition not found');
  const instance: FormInstance = {
    formId: formUid(form), formVersion: form.version, formName: form.name,
    checksum: form.content_checksum ?? await checksumToPublish(form.canonical_json as Record<string, unknown>),
    createdWith: `onEHR ${process.env.APP_VERSION || 'dev'}`,
    savedAt: new Date().toISOString(), author: await authorOf(context.userId), parts,
  };
  return {
    data: buildFormInstance(instance),
    ...(baseVersionUid ? { baseVersionUid } : {}),
    versionUid: await repository.nextVersionUid(context, baseVersionUid ? { precedingVersionUid: baseVersionUid } : { documentId: session.id }),
  };
}

/** The document of a section after this save, and what the form did with it. */
function documentOf(
  child: PublicCompositionSession['children'][number],
  row: { mode: string; changeType: string | null; providerReference: string | null; draftReference: string | null } | undefined,
  written: { versionUid: string; outcome: 'created' | 'changed' } | undefined,
): { versionUid?: string; outcome: FormInstancePart['outcome'] } {
  if (written) return written;
  const as = (versionUid: string | null | undefined, outcome: FormInstancePart['outcome']) => (versionUid ? { versionUid, outcome } : { outcome: 'left-out' as const });
  if (!row) return { outcome: 'left-out' };
  // Saved with an earlier version of the instance.
  if (child.status === 'submitted') return as(row.providerReference, row.mode === 'edit' && row.changeType ? 'changed' : 'created');
  if (child.readOnly) return as(row.providerReference, 'displayed');
  return as(writeReference(row), 'unchanged');
}
