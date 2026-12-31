import { isAxiosError } from 'axios';
import { Prisma, type MappingProbeRun } from '@prisma/client';
import { fhirMappingOf, type ConnectionMapping, type MappingProblem, type MappingRun, type MappingRunResult, t } from 'core';
import { runProbe, type ProbeOutcome, type ProbeProgress, type ProbeSystem } from 'openehr-engine';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';
import { parseWebTemplate } from '../parsers/webTemplateParser';
import { writeAuditEvent } from './auditService';
import { getActiveEhrbaseConnection, getConfig, type EhrbaseConnection } from './configService';
import { getRemoteWebTemplate } from './ehrbaseService';
import { fhirAddressOf, readFhirResources } from './fhirCdrService';
import { loadMappingCatalog, type MappingCatalog } from './mappingCatalogService';
import { formsByTemplate } from './mappingFormService';
import { deleteTestDocument, describeFailure, findTestDocuments, pause, saveTestDocument, stillAllowed } from './mappingTestDocuments';
import { ensureMappingTestPatient, systemAddressOf } from './mappingTestPatientService';

/**
 * A test run writes invented documents for an invented patient, looks what the
 * connected system turns them into, and deletes them again. It is the only part
 * of the mapping pages that writes to that system, so the rules are kept here:
 * only a connection marked as a test system, only the test patient, one run at
 * a time per system, and every document is deleted afterwards.
 */

/** A run that has not been heard of for this long died with its process. */
const LOST_AFTER_MS = 3 * 60_000;
const KEPT_RUNS = 5;
const AT_ONCE = 4;

class Stopped extends Error {}

/** Before a run writes anything, and again before leftovers are deleted: by then the connection may lead to a system in real use. */
function whyNoTestSystem(connection: EhrbaseConnection): MappingProblem | undefined {
  if (connection.systemPurpose === 'test') return undefined;
  return {
    code: 'no-test-system',
    message: connection.systemPurpose === 'production'
      ? t('„{name}“ ist als Echtbetrieb gekennzeichnet. Ein Probelauf schreibt erfundene Dokumente und läuft deshalb nur auf Testsystemen.', { name: connection.name })
      : t('Ein Probelauf schreibt erfundene Dokumente und läuft deshalb nur auf Testsystemen. Ob „{name}“ eines ist, steht unter Einstellungen, Verbindungen („Art des Systems“).', { name: connection.name }),
  };
}

/** Why this template cannot be tested on this system. The page shows it before anyone tries. */
export function whyNoProbe(connection: EhrbaseConnection, catalog: MappingCatalog, templateId: string): MappingProblem | undefined {
  const mapping = fhirMappingOf(catalog.mappings, templateId);
  if (!mapping) return catalog.unavailable ?? { code: 'no-mapping', message: t('Für dieses Template gibt es kein Mapping nach FHIR. Ein Testdokument käme nirgends an.') };
  if (mapping.target.type.startsWith('persistent')) {
    return { code: 'one-per-patient', message: t('Von diesem Dokument gibt es nur eines je Patient. Es gehört zu den Stammdaten und wird deshalb nicht mit erfundenen Werten beschrieben.') };
  }
  if (!fhirAddressOf(connection)) return { code: 'no-fhir-address', message: t('Für „{name}“ ist keine FHIR-Adresse hinterlegt. Sie steht unter Einstellungen, Verbindungen.', { name: connection.name }) };
  return whyNoTestSystem(connection);
}

export function publicRun(run: Omit<MappingProbeRun, 'results' | 'unexplained' | 'sample'>): MappingRun {
  return {
    id: run.id, templateId: run.templateId, resourceType: run.resourceType,
    ...(run.mappingVersion ? { mappingVersion: run.mappingVersion } : {}),
    status: run.status, step: run.step, progress: run.progress as MappingRun['progress'],
    ...(run.message ? { message: run.message } : {}),
    remaining: run.remaining, ...(run.leftInFhir === null ? {} : { leftInFhir: run.leftInFhir }),
    startedAt: run.startedAt.toISOString(), ...(run.finishedAt ? { finishedAt: run.finishedAt.toISOString() } : {}),
  };
}

export function publicRunResult(run: MappingProbeRun): MappingRunResult {
  return {
    ...publicRun(run),
    results: run.results as unknown as MappingRunResult['results'],
    unexplained: run.unexplained as unknown as string[],
    ...(run.sample ? { sample: run.sample as unknown as NonNullable<MappingRunResult['sample']> } : {}),
  };
}

/** Runs whose process is gone would block the system for good. */
export async function closeLostRuns(): Promise<void> {
  const lost = { activeAddress: { not: null }, updatedAt: { lt: new Date(Date.now() - LOST_AFTER_MS) } };
  const closed = { activeAddress: null, finishedAt: new Date() };
  await prisma.mappingProbeRun.updateMany({
    where: { ...lost, status: 'running' }, data: { ...closed, status: 'failed', message: t('Der Probelauf wurde unterbrochen, vermutlich durch einen Neustart des Servers.') },
  });
  // Those that were already stopped and only had to tidy up.
  await prisma.mappingProbeRun.updateMany({ where: lost, data: closed });
}

/** Written as the author into every document of a run, so that it is found again whatever happens. */
const authorOf = (runId: string): string => `onEHR Probelauf ${runId.slice(0, 8)}`;

const findDocuments = async (connection: EhrbaseConnection, run: Pick<MappingProbeRun, 'id' | 'ehrId' | 'templateId'>): Promise<string[]> =>
  (run.ehrId ? (await findTestDocuments(connection, run.ehrId, authorOf(run.id), run.templateId)).map(({ uid }) => uid) : []);

async function tidyUp(connection: EhrbaseConnection, run: Pick<MappingProbeRun, 'id' | 'ehrId' | 'templateId' | 'resourceType'>): Promise<{ remaining: number; leftInFhir: number | null }> {
  const documents = await findDocuments(connection, run);
  for (let start = 0; start < documents.length; start += AT_ONCE) {
    // One that could not be deleted is found by the second search below.
    await Promise.all(documents.slice(start, start + AT_ONCE).map((uid) => deleteTestDocument(connection, run.ehrId ?? '', uid)));
  }
  const remaining = documents.length ? (await findDocuments(connection, run)).length : 0;
  // The connected system learns about the deletion a little later.
  let leftInFhir: number | null = null;
  for (let attempt = 0; attempt < 6 && leftInFhir !== 0; attempt += 1) {
    if (attempt) await pause(2000);
    leftInFhir = await readFhirResources(run.resourceType, documents.map((uid) => uid.split('::')[0] ?? uid), connection).then(({ size }) => size, () => null);
    if (leftInFhir === null) break;
  }
  return { remaining, leftInFhir };
}

async function carryOut(run: MappingProbeRun, connection: EhrbaseConnection, request: Parameters<typeof runProbe>[0]): Promise<void> {
  const update = async (data: Prisma.MappingProbeRunUpdateManyMutationInput): Promise<boolean> =>
    (await prisma.mappingProbeRun.updateMany({ where: { id: run.id, status: 'running', activeAddress: run.address }, data })).count > 0;
  /** Tells others that the run is alive, and learns whether someone stopped it. */
  const goOn = async (): Promise<void> => {
    if (!await update({ updatedAt: new Date() })) throw new Stopped();
    if (!stillAllowed(connection)) throw new HttpError(409, t('Die Verbindung wurde während des Probelaufs geändert.'));
  };

  let ehrId: string | null = null;
  let failures = 0;
  const system: ProbeSystem = {
    async save(document) {
      await goOn();
      const uid = await saveTestDocument(connection, ehrId ?? '', run.templateId, document);
      return uid.split('::')[0] ?? uid;
    },
    async find(ids) {
      try {
        const found = await readFhirResources(run.resourceType, ids, connection);
        failures = 0;
        return found;
      } catch (error) {
        failures += 1;
        if (failures > 3 || (isAxiosError(error) && [400, 401, 403, 404].includes(error.response?.status ?? 0))) throw error;
        return new Map();
      }
    },
    async wait(milliseconds) { await goOn(); await pause(milliseconds); },
  };

  // Written one after the other, so that an older state never replaces a newer one.
  let reported: Promise<unknown> = Promise.resolve();
  let written = 0;
  const report = ({ part, planned, saved, arrived }: ProbeProgress): void => {
    written = saved;
    reported = reported.then(() => update({ step: part, progress: { planned, saved, arrived }, remaining: saved })).catch(() => undefined);
  };

  let outcome: ProbeOutcome | undefined;
  let message: string | undefined;
  try {
    ({ ehrId } = await ensureMappingTestPatient(connection));
    if (!await update({ ehrId })) throw new Stopped();
    outcome = await runProbe({ ...request, author: authorOf(run.id) }, system, report);
    if (!outcome.sample) {
      message = outcome.refusal ? t('EHRbase hat das Testdokument nicht angenommen: {refusal}', { refusal: outcome.refusal }) : t('Die Testdokumente sind in EHRbase angekommen, aber nicht in FHIR.');
    }
  } catch (error) {
    if (!(error instanceof Stopped)) {
      message = describeFailure(error);
      console.warn('[mappingProbeService] A test run ended early', JSON.stringify(errorOrigin(error)));
    }
  }
  await reported;
  await update({
    step: 'tidy',
    ...(outcome?.sample
      ? { results: outcome.results as unknown as Prisma.InputJsonValue, unexplained: outcome.unexplained, sample: outcome.sample as unknown as Prisma.InputJsonValue }
      : {}),
  });

  const tidied = await tidyUp(connection, { ...run, ehrId }).catch((error: unknown) => {
    console.warn('[mappingProbeService] Could not tidy up after a test run', JSON.stringify(errorOrigin(error)));
    return undefined;
  });
  // Stopped from outside, the run already has its status.
  await update(message ? { status: 'failed', message } : { status: 'finished' });
  await prisma.mappingProbeRun.update({ where: { id: run.id }, data: { step: 'done', activeAddress: null, finishedAt: new Date(), ...(tidied ?? {}) } });
  await forgetOldRuns(run);
  await writeAuditEvent({
    ...(run.startedBy ? { actorUserId: run.startedBy } : {}), action: 'mapping_probe.finished', resourceType: 'mapping', resourceId: run.templateId,
    metadata: { runId: run.id, system: run.address, documents: written, remaining: tidied?.remaining ?? 'unknown' },
  });
}

async function forgetOldRuns({ address, templateId }: MappingProbeRun): Promise<void> {
  const old = await prisma.mappingProbeRun.findMany({
    where: { address, templateId, activeAddress: null, remaining: 0 }, orderBy: { startedAt: 'desc' }, skip: KEPT_RUNS, select: { id: true },
  });
  if (old.length) await prisma.mappingProbeRun.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
}

export function requireTestable(connection: EhrbaseConnection, catalog: MappingCatalog, templateId: string): ConnectionMapping {
  const problem = whyNoProbe(connection, catalog, templateId);
  const mapping = fhirMappingOf(catalog.mappings, templateId);
  if (problem || !mapping) throw new HttpError(409, problem?.message ?? t('Kein Mapping'), { code: problem?.code ?? 'no-mapping' });
  return mapping;
}

/** Starts a run and answers at once; it goes on in the background. */
export async function startMappingProbe(templateId: string, startedBy?: string): Promise<MappingRun> {
  const connection = getActiveEhrbaseConnection();
  const mapping = requireTestable(connection, await loadMappingCatalog({ connection }), templateId);
  const webTemplate = await getRemoteWebTemplate(templateId, connection);
  const fields = parseWebTemplate(webTemplate).fields.flatMap(({ flatPath }) => flatPath ?? []);
  const forms = (await formsByTemplate()).get(templateId) ?? [];
  const address = systemAddressOf(connection);
  await closeLostRuns();
  let run: MappingProbeRun;
  try {
    run = await prisma.mappingProbeRun.create({
      data: { address, activeAddress: address, templateId, resourceType: mapping.source.type, mappingVersion: mapping.version ?? null, startedBy: startedBy ?? null },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    throw new HttpError(409, t('Auf diesem System läuft gerade schon ein Probelauf. Bitte warten, bis er fertig ist.'), { code: 'probe-running' });
  }
  await writeAuditEvent({ ...(startedBy ? { actorUserId: startedBy } : {}), action: 'mapping_probe.started', resourceType: 'mapping', resourceId: templateId, metadata: { runId: run.id, system: address } });
  void carryOut(run, connection, {
    tree: (webTemplate.webTemplate ?? webTemplate).tree, fields,
    // What the forms use is tested first and the way they save it.
    prefer: new Set(forms.flatMap((form) => form.fields)), coded: new Set(forms.flatMap((form) => form.coded)),
  }).catch((error: unknown) => console.error('[mappingProbeService] A test run could not be closed', JSON.stringify(errorOrigin(error))));
  return publicRun(run);
}

export async function getMappingProbe(id: string): Promise<MappingRun> {
  await closeLostRuns();
  const run = await prisma.mappingProbeRun.findUnique({ where: { id } });
  if (!run) throw new HttpError(404, t('Diesen Probelauf gibt es nicht mehr.'));
  return publicRun(run);
}

/** The run notices it before its next document and then tidies up. */
export async function cancelMappingProbe(id: string): Promise<MappingRun> {
  await prisma.mappingProbeRun.updateMany({ where: { id, status: 'running' }, data: { status: 'cancelled' } });
  return getMappingProbe(id);
}

/** Deletes what an interrupted run left behind. */
export async function tidyUpMappingProbe(id: string): Promise<MappingRun> {
  await closeLostRuns();
  const run = await prisma.mappingProbeRun.findUnique({ where: { id } });
  if (!run) throw new HttpError(404, t('Diesen Probelauf gibt es nicht mehr.'));
  if (run.activeAddress) throw new HttpError(409, t('Dieser Probelauf räumt gerade selbst auf.'), { code: 'probe-running' });
  const connection = getConfig().ehrbaseConnections?.find((candidate) => systemAddressOf(candidate) === run.address);
  if (!connection) throw new HttpError(409, t('Die Testdokumente liegen auf {address}. Dazu gibt es keine Verbindung mehr.', { address: run.address }));
  const problem = whyNoTestSystem(connection);
  if (problem) throw new HttpError(409, t('{message} Auch aufgeräumt wird nur dort.', { message: problem.message }), { code: problem.code });
  return publicRun(await prisma.mappingProbeRun.update({ where: { id }, data: await tidyUp(connection, run) }));
}
