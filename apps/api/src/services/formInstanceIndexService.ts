import { FORM_INSTANCE_ARCHETYPE, FormInstanceError, readFormInstance, type FormInstance, type FormInstancePart } from 'openehr-engine';
import type { Prisma } from '@prisma/client';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import { executeAqlQuery } from './aqlFunctionService';

/** A filled-in form as EHRbase holds it. `id` stays the same in all its versions. */
export type StoredFormInstance = FormInstance & { id: string; versionUid: string };

export interface FormInstanceList {
  /** The latest first. */
  instances: StoredFormInstance[];
  /** False if EHRbase could not be asked: these are the forms known from before. */
  current: boolean;
  /** Forms EHRbase holds whose document lacks something. They are not among the instances. */
  unreadable: number;
}

/** What a rebuild of the whole index is doing, or how the last one ended. It is over if onEHR restarts. */
export interface FormInstanceIndexRun {
  state: 'idle' | 'running' | 'done' | 'failed';
  /** Forms read so far, and how many EHRbase held at the start. */
  read: number;
  total: number;
  unreadable: number;
  finishedAt?: string;
}

const HEADS_AT_ONCE = 200;
const DOCUMENTS_AT_ONCE = 25;
const documents = (ehrId?: string): string => `FROM EHR e${ehrId ? '[ehr_id/value = :ehrId]' : ''} CONTAINS COMPOSITION c[${FORM_INSTANCE_ARCHETYPE}]`;
const idOf = (versionUid: string): string => versionUid.split('::')[0];

/**
 * The filled-in forms of an EHR. EHRbase decides which ones there are; the
 * table only saves reading every document again, so it may be empty or behind.
 */
export async function listFormInstances(ehrId: string): Promise<FormInstanceList> {
  const changes = await readFromEhrbase({ ehrId }).catch((error: unknown) => {
    console.warn('[formInstanceIndexService] EHRbase could not be asked for filled-in forms', JSON.stringify(errorOrigin(error)));
    return undefined;
  });
  const rows = await prisma.formInstance.findMany({ where: { ehrId }, orderBy: [{ savedAt: 'desc' }, { id: 'asc' }] });
  return { instances: rows.map(instanceOf), current: Boolean(changes), unreadable: changes?.unreadable ?? 0 };
}

let run: FormInstanceIndexRun = { state: 'idle', read: 0, total: 0, unreadable: 0 };
export const formInstanceIndexRun = (): FormInstanceIndexRun => run;

/**
 * Reads the filled-in forms of all patients again, whatever the table says.
 * It can be used meanwhile: each block replaces what was known before. Returns
 * at once; `formInstanceIndexRun` tells how far it is.
 */
export function rebuildFormInstanceIndex(): FormInstanceIndexRun {
  if (run.state === 'running') return run;
  const current: FormInstanceIndexRun = run = { state: 'running', read: 0, total: 0, unreadable: 0 };
  void (async () => {
    try {
      const [count] = await query(`SELECT COUNT(c/uid/value) AS total ${documents()}`, {});
      current.total = Number(count?.total) || 0;
      await readFromEhrbase({ again: true, progress: (forms, unreadable) => { current.read = forms; current.unreadable = unreadable; } });
      current.state = 'done';
    } catch (error) {
      console.warn('[formInstanceIndexService] The index of filled-in forms was not rebuilt completely', JSON.stringify(errorOrigin(error)));
      current.state = 'failed';
    }
    current.finishedAt = new Date().toISOString();
  })();
  return run;
}

/**
 * Brings the table in line with EHRbase, for one EHR or for all of them. It
 * goes through the forms by ID in blocks, so it neither holds all of them in
 * memory nor misses one because others come or go meanwhile. Documents are
 * only read if their version is not known yet, or all of them `again`.
 */
async function readFromEhrbase({ ehrId, again = false, progress }: { ehrId?: string; again?: boolean; progress?: (forms: number, unreadable: number) => void }): Promise<{ unreadable: number }> {
  let after: string | undefined; let forms = 0; let unreadable = 0;
  for (;;) {
    const heads = await query(
      `SELECT c/uid/value AS uid ${documents(ehrId)}${after ? ' WHERE c/uid/value > :after' : ''} ORDER BY c/uid/value LIMIT ${HEADS_AT_ONCE}`, { ...(ehrId ? { ehrId } : {}), ...(after ? { after } : {}) },
    );
    const versions = heads.map((row) => String(row.uid));
    const last = versions.length === HEADS_AT_ONCE ? versions[versions.length - 1] : undefined;
    const known = await prisma.formInstance.findMany({
      where: { ...(ehrId ? { ehrId } : {}), id: { ...(after ? { gt: idOf(after) } : {}), ...(last ? { lte: idOf(last) } : {}) } }, select: { id: true, versionUid: true },
    });
    const upToDate = new Set(again ? [] : known.map((row) => row.versionUid));
    const present = new Set(versions.map(idOf));
    const unknown = versions.filter((versionUid) => !upToDate.has(versionUid));
    const rows: ReturnType<typeof rowOf>[] = [];
    for (let start = 0; start < unknown.length; start += DOCUMENTS_AT_ONCE) {
      const block = await readDocuments(unknown.slice(start, start + DOCUMENTS_AT_ONCE), ehrId);
      rows.push(...block.rows);
      for (const id of block.unreadable) present.delete(id);
      unreadable += block.unreadable.length;
      forms += Math.min(DOCUMENTS_AT_ONCE, unknown.length - start);
      progress?.(forms, unreadable);
    }
    const gone = known.filter((row) => !present.has(row.id)).map((row) => row.id);
    if (rows.length || gone.length) {
      await prisma.$transaction([
        ...rows.map((row) => prisma.formInstance.upsert({ where: { id: row.id }, create: row, update: row })),
        prisma.formInstance.deleteMany({ where: { id: { in: gone } } }),
      ]);
    }
    if (!last) return { unreadable };
    after = last;
  }
}

/** One that changed since its version was looked up is missing here and stays as it is known until the next time. */
async function readDocuments(versionUids: string[], ehrId?: string) {
  const uids = Object.fromEntries(versionUids.map((versionUid, index) => [`uid${index}`, versionUid]));
  const found = await query(
    `SELECT e/ehr_id/value AS ehrId, c/uid/value AS uid, c AS document ${documents(ehrId)} WHERE c/uid/value matches {${Object.keys(uids).map((name) => `:${name}`).join(', ')}}`, { ...(ehrId ? { ehrId } : {}), ...uids },
  );
  const rows: ReturnType<typeof rowOf>[] = []; const unreadable: string[] = [];
  for (const row of found) {
    const instance = readable(row.document);
    if (instance) rows.push(rowOf(String(row.ehrId), instance));
    else unreadable.push(idOf(String(row.uid)));
  }
  return { rows, unreadable };
}

/** One of the forms known from the last look at EHRbase. */
export async function findFormInstance(ehrId: string, id: string): Promise<StoredFormInstance | undefined> {
  const row = await prisma.formInstance.findFirst({ where: { ehrId, id } });
  return row ? instanceOf(row) : undefined;
}

const query = async (aql: string, parameters: Record<string, unknown>) => await executeAqlQuery(aql, parameters) as Record<string, unknown>[];

function readable(document: unknown): StoredFormInstance | undefined {
  try {
    const instance = readFormInstance(document);
    if (!instance?.versionUid || Number.isNaN(Date.parse(instance.savedAt))) return undefined;
    return { ...instance, versionUid: instance.versionUid, id: idOf(instance.versionUid) };
  } catch (error) {
    if (error instanceof FormInstanceError) return undefined;
    throw error;
  }
}

function rowOf(ehrId: string, { id, versionUid, author, parts, ...instance }: StoredFormInstance) {
  return {
    id, versionUid, ehrId, formUid: instance.formId, formVersion: instance.formVersion, formName: instance.formName, checksum: instance.checksum,
    createdWith: instance.createdWith ?? null, authorName: author.name, authorId: author.id ?? null, authorIssuer: author.issuer ?? null,
    savedAt: new Date(instance.savedAt), parts: parts as unknown as Prisma.InputJsonValue,
  };
}

function instanceOf(row: Prisma.FormInstanceGetPayload<object>): StoredFormInstance {
  return {
    id: row.id, versionUid: row.versionUid, formId: row.formUid, formVersion: row.formVersion, formName: row.formName, checksum: row.checksum,
    ...(row.createdWith ? { createdWith: row.createdWith } : {}), savedAt: row.savedAt.toISOString(),
    author: { name: row.authorName, ...(row.authorId ? { id: row.authorId } : {}), ...(row.authorIssuer ? { issuer: row.authorIssuer } : {}) },
    parts: row.parts as unknown as FormInstancePart[],
  };
}
