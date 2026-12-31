/**
 * Looks for stored documents that lack answers of their form. What went missing
 * and when is described in docs/concepts/datenverhalten.md.
 *
 * It only reads: EHRbase gets nothing but GET requests, the database nothing
 * but queries. What cannot be compared is reported as such, never as fine.
 */
import axios from 'axios';
import { migrateCanonicalFormToV1, parseVersionNumber, type FormDefinitionV1, type FormSessionValues, t } from 'core';
import { findMissingAnswers, type MissingAnswer } from 'openehr-engine';
import prisma from '../db/prisma';
import { EhrbaseDataProvider, EhrbaseProviderError, hasCodeMappings } from './ehrbaseDataProvider';
import { getRemoteWebTemplate } from './ehrbaseService';
import { compositionUidFromReference } from './formIdentity';
import { checkedTree } from './templateBindingService';

export interface CheckedDocument {
  patient: string;
  form: string;
  savedAt: Date;
  versionUid?: string;
  /** The answers the document lacks. None: it is complete, unless `unchecked`. */
  missing: MissingAnswer[];
  /** Only for a document that lacks something. Undefined if EHRbase does not say. */
  newerVersion?: boolean;
  /** Why the document could not be compared. */
  unchecked?: string;
}

interface SavedDocument {
  sessionId: string;
  versionUid: string | null;
  ehrId?: string;
  savedAt: Date;
}

class Unchecked extends Error {}

/** Names what failed. The error itself may quote an answer or an address. */
async function attempt<T>(reason: string, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const status = error instanceof EhrbaseProviderError ? error.status : (error as { cause?: { response?: { status?: number } } }).cause?.response?.status;
    throw new Unchecked(status ? `${reason} (HTTP ${status})` : reason);
  }
}

/** Asks only once for every id. */
function once<T>(load: (id: string) => Promise<T>): (id: string) => Promise<T> {
  const known = new Map<string, Promise<T>>();
  return (id) => {
    const result = known.get(id) ?? load(id);
    known.set(id, result);
    return result;
  };
}

async function loadForm(id: string): Promise<{ name: string; definition?: FormDefinitionV1 } | undefined> {
  const form = await prisma.form.findUnique({ where: { id } });
  if (!form) return undefined;
  const name = `${form.name} ${form.version}`;
  try {
    return { name, definition: migrateCanonicalFormToV1({ ...(form.canonical_json as Record<string, unknown>), id }, id) };
  } catch {
    return { name };
  }
}

/** Reports every document that may lack something, and returns how many others there are. */
export async function checkStoredDocuments(report: (document: CheckedDocument) => void): Promise<{ unaffected: number }> {
  const refuse = async (): Promise<never> => { throw new Error('This check only reads'); };
  const provider = new EhrbaseDataProvider({ http: { get: axios.get, post: refuse, put: refuse, delete: refuse } });
  const formOf = once(loadForm);
  const templateOf = once((id) => getRemoteWebTemplate(id));

  const check = async ({ sessionId, versionUid, savedAt, ehrId }: SavedDocument): Promise<CheckedDocument> => {
    const session = await prisma.formSession.findUnique({ where: { id: sessionId } });
    const form = session ? await formOf(session.formId) : undefined;
    const event = versionUid ? await prisma.compositionVersionEvent.findUnique({ where: { versionUid } }) : null;
    const document = {
      patient: session ? `${session.patientId}${session.patientNamespace ? ` (${session.patientNamespace})` : ''}` : t('unbekannt'),
      form: form?.name ?? t('unbekannt'),
      savedAt: event?.createdAt ?? savedAt,
      ...(versionUid ? { versionUid } : {}),
    };
    try {
      const version = parseVersionNumber(versionUid ?? undefined);
      if (!versionUid || version === undefined) throw new Unchecked(t('Es ist nicht bekannt, ob und wo das Dokument gespeichert wurde'));
      if (!session) throw new Unchecked(t('Die Eingaben sind nicht mehr vorhanden'));
      if (session.status !== 'submitted' || session.providerReference !== versionUid) throw new Unchecked(t('Die Eingaben wurden nach dem Speichern geändert'));
      const definition = form?.definition;
      const templateId = definition?.sourceTemplates[0]?.id;
      if (!definition || !templateId) throw new Unchecked(t('Das Formular ist nicht mehr vorhanden oder nicht lesbar'));
      const template = await attempt(t('Das Template ist nicht lesbar'), () => templateOf(templateId));
      const context = {
        mode: session.mode, patientId: session.patientId, ehrId: ehrId ?? event?.ehrId,
        ...(session.patientNamespace ? { patientNamespace: session.patientNamespace } : {}),
      };
      const content = await attempt(t('Das Dokument ist nicht lesbar'), () => provider.getVersionContent(context, versionUid));
      if (!content || !Object.keys(content.flat).length) throw new Unchecked(t('EHRbase kennt das Dokument nicht'));
      const missing = await attempt(t('Die Eingaben lassen sich nicht vergleichen'), () => findMissingAnswers(definition, session.values as FormSessionValues, content.flat, template?.tree));
      if (!missing.length) return { ...document, missing };
      // An answer that is there is proof enough. One that is not may only have
      // lost its place in the template.
      await attempt(t('Es scheinen Angaben zu fehlen, aber das Template wurde seit dem Speichern geändert'), () => checkedTree(definition, template));
      const history = await provider.getVersionHistory(context, compositionUidFromReference(versionUid)!).catch(() => []);
      return { ...document, missing, ...(history.length ? { newerVersion: history.some((item) => (item.versionNumber ?? 0) > version) } : {}) };
    } catch (error) {
      if (!(error instanceof Unchecked)) throw error;
      return { ...document, missing: [], unchecked: error.message };
    }
  };

  // The parts of a common save. One whose result never became known counts as
  // well, EHRbase may have stored it.
  const operations = await prisma.clinicalTransactionOperation.findMany({
    where: {
      OR: [
        { resultVersionUid: { not: null } },
        { status: { in: ['ready', 'pending'] }, transaction: { status: { in: ['committing', 'partial'] } } },
      ],
    },
    include: { transaction: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const operation of operations) {
    report(await check({ sessionId: operation.formSessionId, versionUid: operation.resultVersionUid, savedAt: operation.updatedAt, ehrId: operation.transaction.ehrId }));
  }

  // Forms sent on their own took the same way only with attached codes, with
  // values taken from another document, and to change a stored one.
  const together = new Set(operations.map((operation) => operation.resultVersionUid));
  const sessions = await prisma.formSession.findMany({
    where: { status: 'submitted', providerId: provider.id },
    select: { id: true, formId: true, mode: true, providerReference: true, sourceReference: true, updatedAt: true },
    orderBy: { createdAt: 'asc' },
  });
  let unaffected = 0;
  for (const session of sessions) {
    if (session.providerReference && together.has(session.providerReference)) continue;
    const definition = (await formOf(session.formId))?.definition;
    if (definition && session.mode !== 'edit' && !session.sourceReference && !hasCodeMappings(definition)) unaffected += 1;
    else report(await check({ sessionId: session.id, versionUid: session.providerReference, savedAt: session.updatedAt }));
  }
  return { unaffected };
}
