import { setTimeout as wait } from 'node:timers/promises';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';
import { getFormFhirMapping, isConvertedFrom, migrateCanonicalFormToV1, type FhirArrival, t } from 'core';
import { getActiveEhrbaseConnection } from './configService';
import { fhirAddressOf, readFhirResources, searchFhirResource } from './fhirCdrService';
import { EhrbaseDataProvider, type LatestCompositionContext } from './ehrbaseDataProvider';

/**
 * Verifies (never writes) that a Form's submitted data made it into the platform's
 * FHIR CDR as the expected resource type - the platform itself converts a committed
 * openEHR Composition into FHIR server-side (see fhirCdrService.ts's own
 * doc comment on the Patient/Encounter-vs-clinical-templates split), so
 * Forms' job here is only to search for and display what landed, not to
 * author it. Powers FormBuilder.tsx's "FHIR" tab: a manual "Jetzt
 * prüfen" click, and an automatic check after every real submit (see
 * postCommitSteps.ts's startPostCommitSteps). See
 * docs/features/fhir-debug.md.
 */
export type FhirVerificationResult =
  // The form has no FORM_FHIR_MAPPING_EXTENSION_KEY set - not an error,
  // most forms don't have one (yet).
  | { status: 'unmapped' }
  // The form is mapped, but this patient has no fhirPatientId on file
  // (patientService.createPatient only sets one for 'fhir'-mode
  // connections) - nothing meaningful to search by.
  | { status: 'no-fhir-patient' }
  | { status: 'ok'; resourceType: string; bundle: unknown; composition?: LatestCompositionContext };

export async function verifyFhirForSubmission(
  formId: string,
  ehrId: string,
  /** `resourceType`: what the designer has picked on the screen, which may not be saved with the form (yet). */
  options: { sessionId?: string; operation?: string; resourceType?: string } = {},
): Promise<FhirVerificationResult> {
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  if (!stored) return { status: 'unmapped' };
  const definition = migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id);
  const saved = getFormFhirMapping(definition);
  const mapping = options.resourceType && options.resourceType !== saved?.resourceType ? { resourceType: options.resourceType } : saved;
  if (!mapping) return { status: 'unmapped' };

  const patient = await prisma.patient.findUnique({ where: { ehrId }, select: { patientId: true, fhirPatientId: true } });
  if (!patient?.fhirPatientId) return { status: 'no-fhir-patient' };

  const bundle = await searchFhirResource(
    mapping.resourceType,
    { patient: patient.fhirPatientId, _sort: '-_lastUpdated', _count: '5', ...(mapping.searchParams || {}) },
    { ehrId, patientId: patient.patientId, formId, ...(options.sessionId ? { sessionId: options.sessionId } : {}), operation: options.operation || 'verify' },
  );

  // Best-effort - the FHIR search above is the actual point of this call;
  // a composition-context failure (template rename, EHRbase hiccup, ...)
  // must never hide an otherwise-successful FHIR verification result.
  let composition: LatestCompositionContext | undefined;
  try {
    composition = await new EhrbaseDataProvider().loadLatestCompositionContext({
      context: {
        mode: 'view', patientId: patient.patientId, ehrId,
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      },
      form: { id: stored.id, version: stored.version, definition },
    });
  } catch (error) {
    console.warn('[fhirVerificationService] Could not load composition context alongside FHIR verification', JSON.stringify(errorOrigin(error)));
  }

  return { status: 'ok', resourceType: mapping.resourceType, bundle, ...(composition ? { composition } : {}) };
}

/** The platform converts a document only after it was saved, so the first looks may be too early. Half a minute in all, as the messages say. */
const LOOK_AGAIN_AFTER_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const ARRIVAL_CHECK = 'verify-arrival';

/**
 * After a submit: did exactly this document turn up in FHIR, in this version?
 * Only the last look is logged, because that one is the answer.
 */
export async function checkArrivalInFhir(
  { formId, ehrId, formSessionId, versionUid }: { formId: string; ehrId: string; formSessionId: string; versionUid: string },
  pauses: readonly number[] = LOOK_AGAIN_AFTER_MS,
): Promise<void> {
  const stored = await prisma.form.findUnique({ where: { id: formId } });
  const mapping = stored && getFormFhirMapping(migrateCanonicalFormToV1({ ...(stored.canonical_json as any), id: stored.id }, stored.id));
  // Kept, because someone may switch the active connection while this waits.
  const connection = getActiveEhrbaseConnection();
  // A person has an id of their own in FHIR, so their document cannot be found there.
  if (!mapping || mapping.resourceType === 'Patient' || !fhirAddressOf(connection)) return;
  const id = versionUid.split('::')[0] ?? versionUid;
  for (const pause of pauses) {
    // Nothing depends on this check, so it does not keep a server from stopping.
    await wait(pause, undefined, { ref: false });
    const found = await readFhirResources(mapping.resourceType, [id], connection).catch(() => undefined);
    if (isConvertedFrom(found?.get(id), versionUid)) break;
  }
  const patient = await prisma.patient.findUnique({ where: { ehrId }, select: { patientId: true } });
  await searchFhirResource(mapping.resourceType, { _id: id }, {
    ehrId, patientId: patient?.patientId, formId, sessionId: formSessionId, operation: ARRIVAL_CHECK,
    complaint: (bundle) => ((bundle?.entry ?? []).some(({ resource }: { resource?: Record<string, unknown> }) => isConvertedFrom(resource, versionUid))
      ? undefined : t('Das Dokument war nach 30 Sekunden noch nicht in FHIR.')),
  }, connection);
}

/** The latest answers for a form, over all its versions: documents are sent with the published one, designers look at the draft. */
export async function listFhirArrivals(formId: string): Promise<FhirArrival[]> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: { parent_id: true } });
  if (!form) throw new HttpError(404, 'Form not found');
  const line = form.parent_id ?? formId;
  const versions = await prisma.form.findMany({ where: { OR: [{ id: line }, { parent_id: line }] }, select: { id: true } });
  const logs = await prisma.integrationCallLog.findMany({
    where: { operation: ARRIVAL_CHECK, formId: { in: versions.map(({ id }) => id) } }, orderBy: { createdAt: 'desc' }, take: 10,
    select: { id: true, createdAt: true, resourceType: true, ehrId: true, success: true, statusCode: true },
  });
  return logs.map(({ id, createdAt, resourceType, ehrId, success, statusCode }) => ({
    id, at: createdAt.toISOString(), resourceType, ...(ehrId ? { ehrId } : {}),
    state: success ? 'arrived' : statusCode === 200 ? 'missing' : 'failed',
  }));
}
