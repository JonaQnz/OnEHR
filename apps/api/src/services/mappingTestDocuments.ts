import { t } from 'core';
import axios, { isAxiosError } from 'axios';
import { ProbeRefusal } from 'openehr-engine';
import { errorOrigin, safeStatus } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';
import { getConfig, type EhrbaseConnection } from './configService';
import { getEhrbaseRequestConfig } from './ehrbaseConnectionPlugins';
import { rowsFromResultSet } from './ehrbaseService';

/** Saving, finding and deleting invented documents, for test runs and for single tests. */

export const pause = (milliseconds: number): Promise<void> => new Promise((done) => { setTimeout(done, milliseconds); });

/** The settings may change while a run is on. Then it must not write another document. */
export function stillAllowed(connection: EhrbaseConnection): boolean {
  const now = getConfig().ehrbaseConnections?.find(({ id }) => id === connection.id);
  return now?.systemPurpose === 'test' && now.url === connection.url && now.fhirBaseUrl === connection.fhirBaseUrl;
}

export function describeFailure(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  if (isAxiosError(error)) {
    const target = /\/fhir\//.test(error.config?.url ?? '') ? t('Der FHIR-Server') : 'EHRbase';
    return error.response ? t('{target} hat mit HTTP {safeStatus} geantwortet.', { target, safeStatus: safeStatus(error.response.status) }) : t('{target} war nicht erreichbar.', { target });
  }
  return t('Unerwarteter Fehler auf dem Server.');
}

function refusalMessage(data: unknown): string {
  const { message, error } = (data && typeof data === 'object' ? data : {}) as { message?: unknown; error?: unknown };
  return String(message || error || t('ohne Begründung')).slice(0, 500);
}

/** Returns the uid. Throws a ProbeRefusal when EHRbase does not accept the document as such. */
export async function saveTestDocument(connection: EhrbaseConnection, ehrId: string, templateId: string, document: Record<string, unknown>): Promise<string> {
  const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig(connection);
  try {
    const response = await axios.post(`${ehrbaseUrl}/ehr/${encodeURIComponent(ehrId)}/composition`, document, {
      params: { templateId, format: 'FLAT' }, headers: { ...headers, Prefer: 'return=minimal' }, auth, timeout: 60_000,
    });
    const uid = String(response.headers.etag ?? '').replace(/^W\/|"/g, '') || String(response.headers.location ?? '').split('/').pop();
    if (!uid) throw new HttpError(502, t('EHRbase hat ein Testdokument angenommen, aber keine Kennung dazu genannt.'));
    return uid;
  } catch (error) {
    // EHRbase also answers with 500 to some values it cannot store.
    if (isAxiosError(error) && [400, 422, 500].includes(error.response?.status ?? 0)) throw new ProbeRefusal(refusalMessage(error.response?.data));
    throw error;
  }
}

/** The documents whose author begins like this. Nobody else's are ever touched. */
export async function findTestDocuments(connection: EhrbaseConnection, ehrId: string, author: string, templateId?: string): Promise<Array<{ uid: string; author: string }>> {
  const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig(connection);
  const response = await axios.post(`${ehrbaseUrl}/query/aql`, {
    q: `SELECT c/uid/value AS uid, c/composer/name AS author FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr${templateId ? ' AND c/archetype_details/template_id/value = $template' : ''} AND c/composer/name LIKE $author LIMIT 200`,
    query_parameters: { ehr: ehrId, ...(templateId ? { template: templateId } : {}), author: `${author}*` },
  }, { headers, auth, timeout: 30_000 });
  return rowsFromResultSet(response.data).flatMap(({ uid, author: name }) => (typeof uid === 'string' ? [{ uid, author: String(name ?? '') }] : []));
}

/** Whether it is gone now. */
export async function deleteTestDocument(connection: EhrbaseConnection, ehrId: string, uid: string): Promise<boolean> {
  const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig(connection);
  try {
    await axios.delete(`${ehrbaseUrl}/ehr/${encodeURIComponent(ehrId)}/composition/${encodeURIComponent(uid)}`, { headers, auth, timeout: 30_000 });
    return true;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return true;
    console.warn('[mappingTestDocuments] Could not delete a test document', JSON.stringify(errorOrigin(error)));
    return false;
  }
}
