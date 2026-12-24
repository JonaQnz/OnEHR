const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const repositories = require('../dist/services/compositionRepository');
const { planSections } = require('../dist/services/savePlan');

const form = { id: 'form', canonical_json: {
  id: 'form', name: 'Diagnose', version: '1.0.0', sourceTemplates: [], bindings: {}, locales: {},
  layout: { type: 'form', children: [
    { type: 'input-text', id: 'name', label: 'Name', binding: { path: '/a', rmType: 'DV_TEXT' } },
    { type: 'input-text', id: 'status', label: 'Status', defaultValue: 'aktiv', binding: { path: '/b', rmType: 'DV_TEXT' } },
  ] },
} };
const DOC = 'doc::sys::1';
const session = (extra) => ({
  id: 's', formId: 'form', mode: 'create', status: 'ready', revision: 1, values: {}, baseValues: {}, draftReference: null,
  providerReference: null, lifecycleState: 'new', changeType: null, changeDescription: null, ...extra,
});
const existing = (values, extra) => session({ mode: 'edit', lifecycleState: 'complete', providerReference: DOC, baseValues: { name: 'Hypertonie' }, values, ...extra });

async function plan(t, sessions, options = {}, latest) {
  const rows = sessions.map((row, index) => (row ? { ...row, id: `s${index}` } : undefined));
  const original = [prisma.formSession.findMany, prisma.form.findMany];
  t.after(() => { [prisma.formSession.findMany, prisma.form.findMany] = original; });
  prisma.formSession.findMany = async ({ where }) => rows.filter((row) => row && where.id.in.includes(row.id));
  prisma.form.findMany = async () => [form];
  const repository = repositories.getCompositionRepository;
  t.after(() => { repositories.getCompositionRepository = repository; });
  repositories.getCompositionRepository = () => ({ getVersionHistory: latest || (async () => [{ versionUid: DOC, versionNumber: 1 }]) });
  const result = await planSections(rows.map((row, index) => ({
    blockId: `b${index}`, ...(row ? { sessionId: row.id } : {}), status: row?.status || 'not_started', ...options, ...(options.widgets?.includes(index) ? { widget: true, optional: true } : {}),
  })), options.unchecked ? undefined : { context: { ehrId: 'ehr', patientId: 'p', userId: 'u', authMode: 'local', mode: 'edit' } });
  return result.map((item) => item && `${item.state}/${item.operation}`);
}

test('new sections: optional ones are only saved once something was entered', async (t) => {
  const optional = { optional: true };
  const cases = [undefined, session({ values: { name: ' ' } }), session({ values: { status: 'aktiv' } }), session({ values: { name: 'Pneumonie', status: 'aktiv' } }),
    session({ values: { status: 'inaktiv' } })];
  assert.deepEqual(await plan(t, cases, optional), ['empty/skip', 'empty/skip', 'empty/skip', 'dirty/creation', 'dirty/creation']);
  // Preset values alone suffice when the designer says so; nothing at all never does.
  assert.deepEqual(await plan(t, cases.slice(0, 3), { optional: true, saveDefaults: true }), ['empty/skip', 'empty/skip', 'dirty/creation']);
  // Without the option everything stays as it was before.
  assert.deepEqual(await plan(t, cases.slice(0, 3)), ['empty/blocked', 'empty/creation', 'dirty/creation']);
});

test('values copied from an earlier document are no input', async (t) => {
  const copied = session({ mode: 'prefill', providerReference: DOC, baseValues: { name: 'Hypertonie' }, values: { name: 'Hypertonie' } });
  assert.deepEqual(await plan(t, [copied, { ...copied, values: { name: 'Pneumonie' } }], { optional: true }), ['empty/skip', 'dirty/creation']);
});

test('existing documents: unchanged and reverted ones are left out', async (t) => {
  assert.deepEqual(await plan(t, [existing({ name: 'Hypertonie' })]), ['unchanged/skip']);
  // The browser adds displayed defaults once a field was edited and reverted.
  assert.deepEqual(await plan(t, [existing({ status: 'aktiv', name: 'Hypertonie' }, { status: 'in_progress' })]), ['unchanged/skip']);
  assert.deepEqual(await plan(t, [existing({ name: 'Arterielle Hypertonie' })]), ['dirty/modification']);
  assert.deepEqual(await plan(t, [existing({ name: 'Arterielle Hypertonie' }, { changeType: 'amendment' })]), ['dirty/amendment']);
  // A documented reason is input, too.
  assert.deepEqual(await plan(t, [existing({ name: 'Hypertonie' }, { changeDescription: 'Geprüft' })]), ['dirty/modification']);
  // Values the form does not know and a changed order are never dropped.
  assert.deepEqual(await plan(t, [existing({ name: 'Hypertonie', other: 'x' })]), ['dirty/modification']);
  assert.deepEqual(await plan(t, [existing({ rows: [{ a: 2 }, { a: 1 }] }, { baseValues: { rows: [{ a: 1 }, { a: 2 }] } })]), ['dirty/modification']);
});

test('an unknown starting point is never treated as unchanged', async (t) => {
  assert.deepEqual(await plan(t, [existing({ name: 'Hypertonie' }, { baseValues: null })]), ['dirty/modification']);
  assert.deepEqual(await plan(t, [existing({}, { baseValues: null })]), ['empty/blocked']);
});

test('an own draft in the CDR is finalized even without further changes', async (t) => {
  const draft = { draftReference: 'draft::sys::3', providerReference: null };
  assert.deepEqual(await plan(t, [session({ ...draft, values: { status: 'aktiv' } })], { optional: true },
    async () => [{ versionUid: 'draft::sys::3', versionNumber: 3 }]), ['dirty/creation']);
});

test('emptied, invalid, doubly edited and outdated documents block the save', async (t) => {
  assert.deepEqual(await plan(t, [existing({ name: '' })]), ['empty/blocked']);
  assert.deepEqual(await plan(t, [existing({ name: 'Neu' }, { status: 'in_progress' })]), ['invalid/blocked']);
  assert.deepEqual(await plan(t, [existing({ name: 'Neu' }, { status: 'in_progress' })], { unchecked: true }), ['dirty/modification']);
  assert.deepEqual(await plan(t, [existing({ name: 'A' }), existing({ name: 'B' })]), ['dirty/blocked', 'dirty/blocked']);
  // Only one of them changed: nothing to decide.
  assert.deepEqual(await plan(t, [existing({ name: 'A' }), existing({ name: 'Hypertonie' })]), ['dirty/modification', 'unchanged/skip']);
  const newer = async () => [{ versionUid: 'doc::sys::2', versionNumber: 2 }, { versionUid: DOC, versionNumber: 1 }];
  assert.deepEqual(await plan(t, [existing({ name: 'Neu' })], {}, newer), ['conflict/blocked']);
  // An unchanged document does not care, and an unreachable history leaves the decision to the CDR.
  assert.deepEqual(await plan(t, [existing({ name: 'Hypertonie' })], {}, newer), ['unchanged/skip']);
  assert.deepEqual(await plan(t, [existing({ name: 'Neu' })], {}, async () => { throw new Error('offline'); }), ['dirty/modification']);
});

test('a section that only shows data never saves, an empty one may stay empty', async (t) => {
  assert.deepEqual(await plan(t, [existing({ name: 'Geändert' }, { mode: 'view' })], { readOnly: true }), ['unchanged/skip']);
  assert.deepEqual(await plan(t, [session({ mode: 'edit', lifecycleState: 'new' })], { whenMissing: 'none' }), ['empty/skip']);
  assert.deepEqual(await plan(t, [undefined], { whenMissing: 'none' }), ['empty/skip']);
  assert.deepEqual(await plan(t, [existing({ name: 'Geändert' })], { whenMissing: 'none' }), ['dirty/modification']);
});

test('correcting a document from a widget does not require the form itself, until something is entered there', async (t) => {
  const changed = existing({ name: 'Hypertonie', status: 'inaktiv' });
  const widgets = [1];
  // Opened, never opened, and only showing its defaults.
  for (const own of [session({}), undefined, session({ values: { status: 'aktiv' } })]) {
    assert.deepEqual(await plan(t, [own, changed], { widgets }), ['empty/skip', 'dirty/modification']);
  }
  // One entry anywhere in the form, and all its mandatory parts count again.
  assert.deepEqual(await plan(t, [session({}), changed, session({ values: { name: 'Asthma' } })], { widgets }), ['empty/creation', 'dirty/modification', 'dirty/creation']);
  // Opened from the widget, but nothing changed: nothing is excused.
  assert.deepEqual(await plan(t, [undefined, existing({ name: 'Hypertonie' })], { widgets }), ['empty/blocked', 'unchanged/skip']);
});
