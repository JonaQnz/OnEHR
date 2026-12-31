import { t } from 'core';
import { Router } from 'express';
import { asyncHandler, HttpError } from '../middleware/errorHandler';
import { createPatient, getPatientCreationConfiguration, listPatients, getPatient, syncPatientsFromEhrbase } from '../services/patientService';
import { requirePermission } from '../middleware/auth';
import { noteAuditEvent } from '../services/auditService';

const router = Router();

router.get('/', requirePermission('patient.search'), asyncHandler(async (_req, res) => {
  const patients = await listPatients();
  res.json(patients);
}));

router.post('/sync', requirePermission('patient.search'), asyncHandler(async (_req, res) => {
  const synchronized = await syncPatientsFromEhrbase(true);
  res.json({ synchronized, patients: await listPatients(false) });
}));

import { requireNonEmptyString } from '../validation/formValidation';

// Lets a caller (the Form Builder UI, an agent) check up front whether
// patient creation is routed through EHRbase directly or the FHIR CDR
// connector, and - in FHIR mode - which Person Form Section's values it
// needs, before attempting create_patient. See patientService's own doc
// comment for why this fails closed instead of silently falling back.
//
// MUST be registered before the `/:id` route below: Express matches routes
// in registration order, and `/:id` matches any single path segment - so
// `/creation-configuration` (also one segment) was being swallowed by
// `/:id` (id="creation-configuration") whenever it was registered after
// it, returning a nonsensical "Patient not found" 404 for a route that
// never looks up a patient at all. Confirmed live (2026-09-02): the Form
// Builder UI's own "Patient anlegen" quick-create dialog calls this
// endpoint first to decide which fields to show, silently got the 404, and
// fell back to a plain EHRbase-shaped form - which then failed for real at
// submit time on this (FHIR-mode) deployment with "personFormValues is
// required", since the UI never knew to collect it.
router.get('/creation-configuration', requirePermission('patient.search'), (_req, res) => {
  res.json(getPatientCreationConfiguration());
});

router.get('/:id', requirePermission('patient.read'), asyncHandler(async (req, res) => {
  const id = requireNonEmptyString(req.params.id, 'id');
  const patient = await getPatient(id);
  if (!patient) {
    throw new HttpError(404, t('Diesen Patienten gibt es hier nicht.'));
  }
  res.json(patient);
}));

import { FORM_INSTANCE_ARCHETYPE } from 'openehr-engine';
import { executeAqlQuery } from '../services/aqlFunctionService';

router.get('/:id/compositions', requirePermission('patient.read'), asyncHandler(async (req, res) => {
  const id = requireNonEmptyString(req.params.id, 'id');
  const patient = await getPatient(id);
  if (!patient || !patient.ehrId) {
    res.json([]);
    return;
  }
  // Which form was filled in is no clinical document of its own.
  const query = "SELECT c/uid/value AS compositionUid, c/name/value AS compositionName, c/archetype_details/template_id/value AS templateId, c/context/start_time/value AS recordedAt, c/composer/name AS composer FROM EHR ehr[ehr_id/value = :ehrId] CONTAINS COMPOSITION c WHERE c/archetype_node_id != '" + FORM_INSTANCE_ARCHETYPE + "' ORDER BY c/context/start_time/value DESC LIMIT 50";
  const rows = await executeAqlQuery(query, { ehrId: patient.ehrId });
  res.json(rows);
}));

import { findFormInstance, listFormInstances } from '../services/formInstanceIndexService';
import { documentStates } from '../services/documentStateService';
import { isAuthor } from '../services/userService';

// The filled-in forms of the record, read from EHRbase. Without a connection the ones known from before.
router.get('/:id/form-instances', requirePermission('patient.read'), asyncHandler(async (req, res) => {
  const patient = await getPatient(requireNonEmptyString(req.params.id, 'id'));
  if (!patient?.ehrId) return void res.json({ instances: [], current: true, unreadable: 0 });
  const { instances, ...found } = await listFormInstances(patient.ehrId);
  res.json({ instances: instances.map((instance) => ({ ...instance, own: isAuthor(instance.author, req.principal) })), ...found });
}));

// What became of the documents of one filled-in form since it was saved.
router.get('/:id/form-instances/:formInstanceId/documents', requirePermission('patient.read'), asyncHandler(async (req, res) => {
  const patient = await getPatient(requireNonEmptyString(req.params.id, 'id'));
  const form = patient?.ehrId ? await findFormInstance(patient.ehrId, requireNonEmptyString(req.params.formInstanceId, 'formInstanceId')) : undefined;
  if (!patient?.ehrId || !form) throw new HttpError(404, 'Form not found in this record');
  const versionUids = form.parts.flatMap((part) => part.document?.versionUid ?? []);
  const states = await documentStates({ mode: 'view', patientId: patient.patientId, ehrId: patient.ehrId, userId: req.principal?.userId || 'anonymous' }, versionUids);
  res.json({ documents: [...states].map(([versionUid, state]) => ({ versionUid, ...state })) });
}));

import { getEhrStatusFlags, updateEhrStatusFlags } from '../services/ehrStatusService';

// EHR-wide (not per Form-Session/draft - see ehrStatusService.ts's own doc
// comment) admin flags, gated the same as the rest of the admin surface
// (system.configure) - powers PatientDetail.tsx's "Verwaltung" card.
router.get('/:id/ehr-status', requirePermission('system.configure'), asyncHandler(async (req, res) => {
  const id = requireNonEmptyString(req.params.id, 'id');
  const patient = await getPatient(id);
  if (!patient?.ehrId) throw new HttpError(404, 'Patient not found or has no EHR-ID on file');
  res.json(await getEhrStatusFlags(patient.ehrId));
}));

router.put('/:id/ehr-status', requirePermission('system.configure'), asyncHandler(async (req, res) => {
  const id = requireNonEmptyString(req.params.id, 'id');
  const patient = await getPatient(id);
  if (!patient?.ehrId) throw new HttpError(404, 'Patient not found or has no EHR-ID on file');
  const { isQueryable, isModifiable } = req.body || {};
  if (isQueryable !== undefined && typeof isQueryable !== 'boolean') throw new HttpError(400, '"isQueryable" must be a boolean');
  if (isModifiable !== undefined && typeof isModifiable !== 'boolean') throw new HttpError(400, '"isModifiable" must be a boolean');
  res.json(await updateEhrStatusFlags(patient.ehrId, { isQueryable, isModifiable }));
}));

router.post('/', requirePermission('patient.search'), asyncHandler(async (req, res) => {
  const { patientId, firstName, lastName, birthDate, gender, personFormValues } = req.body;
  if (!patientId || !firstName || !lastName) {
    throw new HttpError(400, 'Missing required fields: patientId, firstName, lastName');
  }

  const input = { patientId, firstName, lastName, birthDate, gender, ...(personFormValues ? { personFormValues } : {}) };
  const patient = await createPatient(input);
  const fields = Object.entries(input).flatMap(([name, value]) => (value ? [name] : []));
  await noteAuditEvent({ actorUserId: req.principal?.userId, action: 'patient.created', resourceType: 'patient', resourceId: patient.id, metadata: { source: 'manual', fields } });
  res.status(201).json({ message: 'Patient created', patient });
}));

export default router;
