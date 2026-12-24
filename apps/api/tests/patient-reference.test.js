const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { HttpError } = require('../dist/middleware/errorHandler');
const { resolvePatientReference, isAmbiguousPatient } = require('../dist/services/patientService');
const { createFormSession, getFormSession, listFormSessions } = require('../dist/services/formSessionService');
const { scriptConnectorRegistry } = require('../dist/services/scriptConnectorRegistry');

const PATIENTS = [
  { id: 'u1', patientId: 'P-1', patientNamespace: 'a', ehrId: 'ehr-1', origin: 'native' },
  { id: 'u2', patientId: 'P-2', patientNamespace: 'a', ehrId: 'ehr-2', origin: 'native' },
  { id: 'u3', patientId: 'P-2', patientNamespace: 'b', ehrId: 'ehr-3', origin: 'native' },
];
const ACTOR = { userId: 'anna', authMode: 'basic' };

function registry(t) {
  const original = { findFirst: prisma.patient.findFirst, findMany: prisma.patient.findMany, findUnique: prisma.patient.findUnique };
  t.after(() => Object.assign(prisma.patient, original));
  prisma.patient.findFirst = async ({ where }) => PATIENTS.find((row) => where.OR.some((item) => row.id === item.id || row.ehrId === item.ehrId)) || null;
  prisma.patient.findMany = async ({ where, take }) => PATIENTS.filter((row) => row.patientId === where.patientId).slice(0, take);
  prisma.patient.findUnique = async ({ where: { patientNamespace_patientId: key } }) => PATIENTS.find((row) => row.patientId === key.patientId && row.patientNamespace === key.patientNamespace) || null;
}
const ambiguous = (error) => {
  assert.ok(error instanceof HttpError); assert.equal(error.status, 409); assert.equal(error.details.code, 'PATIENT_AMBIGUOUS');
  assert.ok(isAmbiguousPatient(error)); assert.doesNotMatch(error.message, /P-2/, 'no patient number in a message that may be logged');
  return true;
};

test('a patient number that several patients have never picks one of them', async (t) => {
  registry(t);
  await assert.rejects(resolvePatientReference('P-2'), ambiguous);
  assert.equal((await resolvePatientReference('P-2', 'a')).id, 'u2');
  assert.equal((await resolvePatientReference('P-2', 'b')).id, 'u3');
  assert.equal(await resolvePatientReference('P-2', 'c'), null);
  assert.equal((await resolvePatientReference('u3')).id, 'u3');
  assert.equal((await resolvePatientReference('ehr-2')).id, 'u2');
  assert.equal((await resolvePatientReference('P-1')).id, 'u1', 'a number only one patient has is enough');
  assert.equal(await resolvePatientReference('P-9'), null);
});

test('no document is started for a number that several patients have', async (t) => {
  registry(t);
  const create = prisma.formSession.create; let created = 0;
  prisma.formSession.create = async () => { created += 1; return {}; };
  t.after(() => { prisma.formSession.create = create; });
  await assert.rejects(createFormSession({ formId: 'f1', patientId: 'P-2' }, ACTOR), ambiguous);
  assert.equal(created, 0);
});

test('an older draft without a namespace stays readable, but belongs to none of the patients', async (t) => {
  registry(t);
  const record = (id, patientId, patientNamespace) => ({ id, formId: 'f1', userId: 'anna', patientId, patientNamespace, mode: 'create', authMode: 'local', status: 'draft', lifecycleState: 'new', values: { note: 'x' }, validation: [], revision: 1, createdAt: new Date(), updatedAt: new Date() });
  const rows = [record('s1', 'P-2', null), record('s2', 'P-1', 'a')];
  const original = { findUnique: prisma.formSession.findUnique, findMany: prisma.formSession.findMany };
  t.after(() => Object.assign(prisma.formSession, original));
  prisma.formSession.findUnique = async ({ where }) => rows.find((row) => row.id === where.id) || null;
  prisma.formSession.findMany = async () => rows;
  const opened = await getFormSession('s1', ACTOR);
  assert.deepEqual([opened.values.note, opened.ehrId], ['x', undefined]);
  const listed = await listFormSessions(ACTOR);
  assert.deepEqual(listed.map((session) => session.id), ['s1', 's2'], 'one unclear draft does not hide the others');
});

test('a form script learns that the number is not enough', async (t) => {
  registry(t);
  const operation = scriptConnectorRegistry.list().map((item) => item.id).find((id) => /patient/i.test(id));
  const form = { extensions: {}, scriptConnectors: undefined };
  const { hydrateFormScriptConnectors } = require('../dist/services/scriptConnectorRegistry');
  const allowed = hydrateFormScriptConnectors({ schemaVersion: '1.0', id: 'f1', name: 'F', layout: [], fields: [], ...form }, [operation]);
  await assert.rejects(
    scriptConnectorRegistry.execute(operation, { id: 'P-2' }, { formId: 'f1', form: allowed, userId: 'anna', authMode: 'basic' }),
    (error) => { assert.equal(error.status, 409); assert.equal(error.code, 'SCRIPT_CONNECTOR_PATIENT_AMBIGUOUS'); return true; },
  );
});
