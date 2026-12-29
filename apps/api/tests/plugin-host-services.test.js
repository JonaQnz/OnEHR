const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { pluginHostServices } = require('../dist/services/pluginHostServices');

function replace(t, target, changes) {
  const before = Object.fromEntries(Object.keys(changes).map((key) => [key, target[key]]));
  Object.assign(target, changes);
  t.after(() => Object.assign(target, before));
}

test('a known patient is updated, what the other system leaves out stays, and it is on record', async (t) => {
  let row = { id: 'p1', patientId: '4711', patientNamespace: 'default', firstName: 'Jörg', lastName: 'Müller', birthDate: '1980-02-29', gender: 'male' };
  const audits = []; const updates = [];
  replace(t, prisma.patient, { findUnique: async ({ where }) => (where.patientNamespace_patientId.patientId === '4711' ? row : null), update: async ({ data }) => { updates.push(data); row = { ...row, ...data }; return row; } });
  replace(t, prisma.auditEvent, { create: async ({ data }) => { audits.push(data); } });
  const { patients } = pluginHostServices('kis');
  assert.equal((await patients.save({ patientId: ' 4711 ', firstName: 'Jörg', lastName: 'Müller' })).result, 'unchanged');
  const { result, patient } = await patients.save({ patientId: '4711', firstName: '', lastName: 'Meier', gender: 'other' });
  assert.deepEqual([result, patient.firstName, patient.lastName, patient.birthDate], ['updated', 'Jörg', 'Meier', '1980-02-29']);
  assert.deepEqual(updates, [{ lastName: 'Meier', gender: 'other' }]);
  assert.deepEqual([audits.length, audits[0].action, audits[0].metadata.source, audits[0].metadata.fields], [1, 'patient.updated', 'plugin:kis', ['lastName', 'gender']]);
  assert.ok(!JSON.stringify(audits).includes('Meier'), 'which fields, not what they say');
  await assert.rejects(patients.save({ patientId: '4711', lastName: '' }), { status: 400 });
  await assert.rejects(patients.save({ patientId: '4711', lastName: 'A', birthDate: '2026-02-30' }), { status: 400 });
  await assert.rejects(patients.save({ patientId: '', lastName: 'A' }), { status: 400 });
  // Cut off in silence, it would be another number or another name.
  const long = `4711${' '.repeat(3)}${'0'.repeat(128)}`;
  await assert.rejects(patients.save({ patientId: long, lastName: 'A' }), { status: 400, message: /länger als 128/ });
  assert.equal(await patients.find(long), undefined);
  await assert.rejects(patients.save({ patientId: '4711', lastName: 'A'.repeat(201) }), { status: 400, message: /länger als 200/ });
  assert.equal(updates.length, 1);
});

const at = (day) => new Date(`2026-07-${day}T10:00:00Z`);
const session = (id, reference, created, updated, more = {}) => ({ id, providerReference: reference, createdAt: at(created), updatedAt: at(updated), lifecycleState: 'complete', formId: 'f1', formVersion: '1', patientId: 'x', patientNamespace: null, values: { from: id }, ...more });

test('of every document the latest version, nothing withdrawn, and no reading without a trace', async (t) => {
  const rows = [
    session('a1', 'doc-a::sys::1', '01', '01'), session('a2', 'doc-a::sys::2', '05', '05'), session('a3', 'doc-a::sys::10', '06', '06'),
    session('b1', 'doc-b::sys::1', '02', '02'), session('b2', 'doc-b::sys::2', '03', '03', { lifecycleState: 'deleted' }),
    session('c1', null, '04', '04'), session('d1', 'doc-d::sys::1', '20', '20'),
    // Withdrawn from the first session, although a later version exists.
    session('e2', 'doc-e::sys::2', '07', '07'), session('e1', 'doc-e::sys::1', '06', '08', { lifecycleState: 'deleted' }),
    // Sent earlier, saved again later on without a new version.
    session('g2', 'doc-g::sys::2', '09', '09'), session('g1', 'doc-g::sys::1', '08', '12'),
  ];
  const audits = [];
  replace(t, prisma.formSession, { findMany: async ({ where }) => (where.id ? rows.filter((row) => where.id.in.includes(row.id)) : (assert.equal(where.status, 'submitted'), [...rows].sort((x, y) => x.updatedAt - y.updatedAt))) });
  replace(t, prisma.auditEvent, { create: async ({ data }) => { audits.push(data); } });
  const { records } = pluginHostServices('auswertung');
  const all = await records.list({ formIds: ['f1'] }, { userId: 'admin', purpose: 'Test' });
  assert.deepEqual(all.records.map((record) => record.values.from), ['a3', 'c1', 'g2', 'd1']);
  assert.equal(all.records[0].createdAt, at('01').toISOString(), 'a document keeps the day it was written');
  assert.equal(all.more, false);
  assert.deepEqual([audits[0].action, audits[0].actorUserId, audits[0].metadata.plugin, audits[0].metadata.documents], ['records.read', 'admin', 'auswertung', 4]);
  const part = await records.list({ formIds: ['f1'], from: at('04').toISOString(), to: at('20').toISOString() }, { purpose: 'Test' });
  assert.deepEqual(part.records.map((record) => record.values.from), ['c1', 'g2']);
  const first = await records.list({ formIds: ['f1'], limit: 1 }, { purpose: 'Test' });
  assert.deepEqual([first.records.length, first.more], [1, true]);
  prisma.auditEvent.create = async () => { throw new Error('database away'); };
  await assert.rejects(records.list({ formIds: ['f1'] }, { purpose: 'Test' }), /database away/);
});
