import type { FormDataProviderContext } from 'core';
import { errorOrigin } from '../middleware/diagnostics';
import { executeAqlQuery } from './aqlFunctionService';
import { getCompositionRepository, type CompositionRepository } from './compositionRepository';
import { mapWithConcurrency } from './patientService';

/**
 * What became of a document a filled-in form names:
 * - available: it is still the latest version
 * - newer: there is a later version
 * - withdrawn: somebody took the document back
 * - missing: this EHRbase does not have it
 * - unreachable: EHRbase could not be asked, which says nothing about the document
 */
export type DocumentState = { state: 'available' | 'withdrawn' | 'missing' | 'unreachable' } | { state: 'newer'; currentVersionUid: string };

const AT_ONCE = 50;
const SINGLE_REQUESTS = 5;
const versionNumber = (versionUid: string): number => Number(versionUid.split('::')[2]);

/**
 * The state of each of these versions. One query answers for all documents
 * that are unchanged; only the others are asked for one by one. That the named
 * version can be read proves nothing: EHRbase still returns it after the
 * document was withdrawn.
 */
export async function documentStates(
  context: FormDataProviderContext & { ehrId: string }, versionUids: readonly string[],
  repository: Pick<CompositionRepository, 'currentVersion'> | undefined = getCompositionRepository('ehrbase'),
): Promise<Map<string, DocumentState>> {
  const wanted = [...new Set(versionUids)];
  const report = (error: unknown) => { console.warn('[documentStateService] EHRbase could not be asked for a document', JSON.stringify(errorOrigin(error))); };
  const current = await currentAmong(context.ehrId, wanted).catch(report);
  if (!current) return new Map(wanted.map((versionUid) => [versionUid, { state: 'unreachable' }]));

  const others = wanted.filter((versionUid) => !current.has(versionUid));
  const documents = [...new Set(others.map((versionUid) => versionUid.split('::')[0]))];
  const found = new Map<string, { versionUid: string } | 'withdrawn' | 'unreachable' | undefined>();
  const { failures } = await mapWithConcurrency(documents, SINGLE_REQUESTS, async (documentId) => { found.set(documentId, await repository?.currentVersion(context, documentId)); });
  for (const { item, error } of failures) { found.set(item, 'unreachable'); report(error); }
  return new Map(wanted.map((versionUid): [string, DocumentState] => {
    if (current.has(versionUid)) return [versionUid, { state: 'available' }];
    const latest = found.get(versionUid.split('::')[0]);
    if (latest === undefined) return [versionUid, { state: 'missing' }];
    if (typeof latest === 'string') return [versionUid, { state: latest }];
    // Changed back to this version, or withdrawn and stored again, since the query.
    if (latest.versionUid === versionUid) return [versionUid, { state: 'available' }];
    // Older than the version named here: EHRbase was restored from a backup.
    return [versionUid, versionNumber(latest.versionUid) > versionNumber(versionUid) ? { state: 'newer', currentVersionUid: latest.versionUid } : { state: 'missing' }];
  }));
}

/** Those that are the latest version. An AQL query knows no other. */
async function currentAmong(ehrId: string, versionUids: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < versionUids.length; start += AT_ONCE) {
    const uids = Object.fromEntries(versionUids.slice(start, start + AT_ONCE).map((versionUid, index) => [`uid${index}`, versionUid]));
    const rows = await executeAqlQuery(
      `SELECT c/uid/value AS uid FROM EHR e[ehr_id/value = :ehrId] CONTAINS COMPOSITION c WHERE c/uid/value matches {${Object.keys(uids).map((name) => `:${name}`).join(', ')}}`, { ehrId, ...uids },
    ) as Record<string, unknown>[];
    for (const row of rows) found.add(String(row.uid));
  }
  return found;
}
