import { randomBytes } from 'crypto';
import { readTestValues, TEST_AUTHOR, type MappingField, type MappingTest, type MappingTestStart, type MappingTestValues, t } from 'core';
import { buildTestDocument, DOCUMENT_TIME, ProbeRefusal, testUnits, TestValueError } from 'openehr-engine';
import { isAxiosError } from 'axios';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';
import { parseWebTemplate } from '../parsers/webTemplateParser';
import { writeAuditEvent } from './auditService';
import { getActiveEhrbaseConnection, type EhrbaseConnection } from './configService';
import { getRemoteWebTemplate } from './ehrbaseService';
import { readFhirResources } from './fhirCdrService';
import { loadMappingCatalog } from './mappingCatalogService';
import { describeTemplateFields } from './mappingFields';
import { formsByTemplate, type TemplateForm } from './mappingFormService';
import { closeLostRuns, requireTestable } from './mappingProbeService';
import { deleteTestDocument, describeFailure, findTestDocuments, pause, saveTestDocument, stillAllowed } from './mappingTestDocuments';
import { ensureMappingTestPatient, systemAddressOf } from './mappingTestPatientService';

/**
 * A single test: one invented document with the values somebody chose is saved,
 * looked up in FHIR and deleted again. It follows the rules of a test run: only
 * a test system, only the invented patient, and nothing stays behind.
 */

/** Conversion takes a second or two. A document that is not there by now will not come. */
const PATIENCE_MS = 12_000;
/** Older than this, a test document was left behind. */
const LEFT_AFTER_MS = 3 * 60_000;

/** What a test needs from the template and the forms that use it. */
function requestOf(webTemplate: any, fields: readonly MappingField[], forms: readonly TemplateForm[]) {
  return {
    tree: (webTemplate.webTemplate ?? webTemplate).tree as unknown,
    fields: fields.map(({ flatPath }) => flatPath),
    prefer: new Set(forms.flatMap((form) => form.fields)),
    coded: new Set(forms.flatMap((form) => form.coded)),
  };
}

/** The values of the last run, whose result is already known. Without one, the values a run would begin with. */
export function mappingTestStart(webTemplate: any, fields: readonly MappingField[], forms: readonly TemplateForm[], sample?: Record<string, unknown>): MappingTestStart {
  const request = requestOf(webTemplate, fields, forms);
  return {
    values: readTestValues(sample ?? buildTestDocument({ ...request, author: TEST_AUTHOR }), fields),
    units: testUnits(request.tree, request.fields),
  };
}

/** The author carries the time of the test, so a document that was left behind is told from one that is being tested. */
const newAuthor = (): string => `${TEST_AUTHOR} ${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const isLeftBehind = (author: string): boolean => !(Date.now() - parseInt(author.slice(TEST_AUTHOR.length + 1), 36) < LEFT_AFTER_MS);

/** Systems that were searched since this server started. A failed deletion takes them off the list. */
const searched = new Set<string>();

/** Deletes what earlier tests left behind, e.g. because the server stopped in the middle of one. */
async function clearUp(connection: EhrbaseConnection, ehrId: string): Promise<void> {
  const address = systemAddressOf(connection);
  if (searched.has(address)) return;
  try {
    const found = await findTestDocuments(connection, ehrId, TEST_AUTHOR);
    const deleted = await Promise.all(found.map(({ uid, author }) => isLeftBehind(author) && deleteTestDocument(connection, ehrId, uid)));
    // A fresh one may still be in use. The next test looks again.
    if (deleted.every(Boolean)) searched.add(address);
  } catch (error) {
    console.warn('[mappingTestService] Could not look for left test documents', JSON.stringify(errorOrigin(error)));
  }
}

async function waitForResource(connection: EhrbaseConnection, resourceType: string, id: string, patience: number): Promise<Record<string, unknown> | undefined> {
  const until = Date.now() + patience;
  for (let wait = 150; ; wait = Math.min(wait * 1.4, 1200)) {
    const found = await readFhirResources(resourceType, [id], connection).catch((error: unknown) => {
      if (Date.now() >= until || (isAxiosError(error) && [400, 401, 403, 404].includes(error.response?.status ?? 0))) throw error;
      return new Map<string, unknown>();
    });
    const resource = found.get(id);
    if (resource || Date.now() >= until) return resource as Record<string, unknown> | undefined;
    await pause(wait);
  }
}

/** Saves a document with these values, sees what the connected system makes of it, and deletes it. */
export async function testMappingValues(templateId: string, values: MappingTestValues, startedBy?: string, patience = PATIENCE_MS): Promise<MappingTest> {
  const begun = Date.now();
  const connection = getActiveEhrbaseConnection();
  const address = systemAddressOf(connection);
  const mapping = requireTestable(connection, await loadMappingCatalog({ connection }), templateId);
  await closeLostRuns();
  const [webTemplate, forms, patient, running, last] = await Promise.all([
    getRemoteWebTemplate(templateId, connection),
    formsByTemplate(),
    ensureMappingTestPatient(connection),
    prisma.mappingProbeRun.findFirst({ where: { activeAddress: address }, select: { id: true } }),
    prisma.mappingProbeRun.findFirst({ where: { address, templateId, status: 'finished' }, orderBy: { startedAt: 'desc' }, select: { sample: true } }),
  ]);
  if (running) throw new HttpError(409, t('Auf diesem System läuft gerade ein Probelauf. Danach geht es hier weiter.'), { code: 'probe-running' });

  const fields = describeTemplateFields(parseWebTemplate(webTemplate));
  const author = newAuthor();
  const time = (last?.sample as { document?: Record<string, unknown> } | null)?.document?.[DOCUMENT_TIME];
  let document: Record<string, unknown>;
  try {
    document = buildTestDocument({ ...requestOf(webTemplate, fields, forms.get(templateId) ?? []), values, author, ...(typeof time === 'string' ? { time } : {}) });
  } catch (error) {
    if (error instanceof TestValueError) throw new HttpError(400, error.message, { code: 'wrong-value', messages: [{ severity: 'error', path: error.flatPath, message: error.message }] });
    throw error;
  }
  await clearUp(connection, patient.ehrId);
  if (!stillAllowed(connection)) throw new HttpError(409, t('Die Verbindung wurde gerade geändert. Bitte die Seite neu laden.'), { code: 'connection-changed' });

  let uid: string | undefined;
  let left = false;
  let saving = true;
  try {
    uid = await saveTestDocument(connection, patient.ehrId, templateId, document);
    saving = false;
    const resource = await waitForResource(connection, mapping.source.type, uid.split('::')[0] ?? uid, patience);
    left = !await deleteTestDocument(connection, patient.ehrId, uid);
    uid = undefined;
    return { values: readTestValues(document, fields), document, ...(resource ? { resource } : {}), at: new Date().toISOString(), milliseconds: Date.now() - begun, left };
  } catch (error) {
    if (error instanceof ProbeRefusal) { saving = false; throw new HttpError(422, error.message, { code: 'refused' }); }
    throw error instanceof HttpError ? error : new HttpError(502, describeFailure(error), { code: 'test-failed' });
  } finally {
    if (uid) left = !await deleteTestDocument(connection, patient.ehrId, uid);
    // Without an answer nobody knows whether the document was saved. The next test looks for it.
    if (left || saving) searched.delete(address);
    if (!saving) {
      await writeAuditEvent({
        ...(startedBy ? { actorUserId: startedBy } : {}), action: 'mapping_test.finished', resourceType: 'mapping', resourceId: templateId, metadata: { system: address, left },
      });
    }
  }
}
