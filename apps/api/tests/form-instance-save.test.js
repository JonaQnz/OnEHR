const assert = require('node:assert/strict');
const test = require('node:test');

// Which documents the document of a filled-in form names, and when there is a
// new version of it. The save around it: clinical-transaction-*.test.js.
const prisma = require('../dist/db/prisma').default;
const templates = require('../dist/services/formInstanceTemplate');
const { prepareFormInstance } = require('../dist/services/formInstanceService');
const { buildFormInstance, readFormInstance } = require('openehr-engine');
const { nextVersionUid } = require('./support/formInstance');

const CHECKSUM = `v1:sha256:${'a'.repeat(64)}`;
const context = { mode: 'create', patientId: 'P', ehrId: 'ehr-1', userId: 'clinician-1' };
const form = (id, more = {}) => ({ id, parent_id: `line-${id}`, form_uid: `uid-${id}`, name: `Form ${id}`, version: '2.0.0', content_checksum: CHECKSUM, canonical_json: {}, ...more });

/** `sections`: [blockId, form session or undefined, what the session summary says]. */
async function prepare(t, sections, { written = {}, base = null, stored, state = 'present', forms = [form('host'), form('part')] } = {}) {
  const rows = sections.flatMap(([, row]) => (row ? [{ formId: 'part', mode: 'create', changeType: null, providerReference: null, draftReference: null, ...row }] : []));
  const replace = (target, name, value) => { const before = target[name]; target[name] = value; t.after(() => { target[name] = before; }); };
  replace(prisma.compositionSession, 'findUnique', async () => ({ instanceVersionUid: base }));
  replace(prisma.formSession, 'findMany', async ({ where }) => rows.filter((row) => where.id.in.includes(row.id)));
  replace(prisma.form, 'findMany', async ({ where }) => forms.filter((row) => where.id.in.includes(row.id)));
  replace(prisma.applicationUser, 'findUnique', async ({ where }) => ({ id: where.id, username: 'm.weber', displayName: 'Maria Weber', identities: [] }));
  replace(templates, 'provideFormInstanceTemplate', async () => ({ state }));
  const prepared = await prepareFormInstance({
    id: 'session-1', compositionFormId: 'host',
    children: sections.map(([blockId, row, child]) => ({ blockId, formId: 'part', status: row ? 'ready' : 'not_started', ...(row ? { sessionId: row.id } : {}), ...child })),
  }, new Map(Object.entries(written)), { context, repository: { nextVersionUid, readDocument: async () => stored } });
  return prepared && { ...prepared, instance: readFormInstance(prepared.data) };
}
const partsOf = (prepared) => prepared.instance.parts.map((part) => [part.blockId, part.outcome, part.document?.versionUid]);

test('every section is named with what the form did with its document', async (t) => {
  const prepared = await prepare(t, [
    ['new', { id: 'a' }],
    ['corrected', { id: 'b', mode: 'edit', providerReference: 'doc-b::sys::3' }],
    ['confirmed', { id: 'c', mode: 'edit', providerReference: 'doc-c::sys::2' }],
    ['shown', { id: 'd', mode: 'view', providerReference: 'doc-d::sys::1' }, { readOnly: true }],
    ['copied', { id: 'e', mode: 'prefill', providerReference: 'source::sys::1' }],
    ['closed'],
    ['repeated', { id: 'f' }], ['repeated', { id: 'g' }],
    // Saved with an earlier version of the form.
    ['before', { id: 'h', providerReference: 'h::sys::1' }, { status: 'submitted' }],
    ['before-corrected', { id: 'i', mode: 'edit', changeType: 'amendment', providerReference: 'doc-i::sys::5' }, { status: 'submitted' }],
    ['nothing-to-show', { id: 'j', mode: 'view' }, { readOnly: true }],
  ], { written: {
    a: { versionUid: 'a::sys::1', outcome: 'created' }, b: { versionUid: 'doc-b::sys::4', outcome: 'changed' },
    f: { versionUid: 'f::sys::1', outcome: 'created' }, g: { versionUid: 'g::sys::1', outcome: 'created' },
  } });
  assert.deepEqual(partsOf(prepared), [
    ['new', 'created', 'a::sys::1'], ['corrected', 'changed', 'doc-b::sys::4'], ['confirmed', 'unchanged', 'doc-c::sys::2'],
    ['shown', 'displayed', 'doc-d::sys::1'], ['copied', 'left-out', undefined], ['closed', 'left-out', undefined],
    ['repeated', 'created', 'f::sys::1'], ['repeated', 'created', 'g::sys::1'],
    ['before', 'created', 'h::sys::1'], ['before-corrected', 'changed', 'doc-i::sys::5'], ['nothing-to-show', 'left-out', undefined],
  ]);
  assert.deepEqual(prepared.instance.parts.map((part) => part.sequence), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const { formId, formVersion, formName, checksum, createdWith, author, parts } = prepared.instance;
  assert.deepEqual({ formId, formVersion, formName, checksum, createdWith, author }, {
    formId: 'uid-host', formVersion: '2.0.0', formName: 'Form host', checksum: CHECKSUM, createdWith: 'onEHR dev', author: { name: 'Maria Weber', id: 'm.weber', issuer: 'forms:local' },
  });
  assert.deepEqual([parts[0].formId, parts[0].formVersion, parts[0].document.ehrId], ['uid-part', '2.0.0', 'ehr-1']);
  assert.equal(prepared.versionUid, 'session-1::sys::1');
  assert.equal(prepared.baseVersionUid, undefined);
});

test('a form that only confirms stored documents is saved, one without any document is not', async (t) => {
  const confirmed = [['one', { id: 'a', mode: 'edit', providerReference: 'doc::sys::2' }]];
  assert.deepEqual(partsOf(await prepare(t, confirmed)), [['one', 'unchanged', 'doc::sys::2']]);
  assert.equal(await prepare(t, [['one', { id: 'a' }], ['two']]), undefined);
  assert.equal(await prepare(t, [['one', { id: 'a', mode: 'view', providerReference: 'doc::sys::2' }, { readOnly: true }], ['two']]), undefined);
  // Opened from a widget and left as it is.
  const opened = ['list', { id: 'b', mode: 'edit', providerReference: 'other::sys::1' }, { widget: true }];
  assert.equal(await prepare(t, [['one', { id: 'a' }], opened]), undefined);
  assert.deepEqual(partsOf(await prepare(t, [...confirmed, opened])), [['one', 'unchanged', 'doc::sys::2'], ['list', 'unchanged', 'other::sys::1']]);
  assert.deepEqual(partsOf(await prepare(t, [['one', { id: 'a' }], opened], { written: { b: { versionUid: 'other::sys::2', outcome: 'changed' } } })), [
    ['one', 'left-out', undefined], ['list', 'changed', 'other::sys::2'],
  ]);
});

test('finalizing again makes a new version only if something differs', async (t) => {
  const section = (version) => [['one', { id: 'a', mode: 'edit', providerReference: `doc::sys::${version}` }]];
  const first = await prepare(t, section(2));
  const again = { base: 'session-1::sys::1', stored: first.data };
  assert.equal(await prepare(t, section(2), again), undefined);
  const next = await prepare(t, section(3), again);
  assert.deepEqual([next.baseVersionUid, next.versionUid], ['session-1::sys::1', 'session-1::sys::2']);
  // Something is written, so there is nothing to compare.
  assert.ok(await prepare(t, section(2), { ...again, written: { a: { versionUid: 'doc::sys::3', outcome: 'changed' } } }));
});

test('without the template nothing is saved, and the reason is given; an unreachable EHRbase answers for itself', async (t) => {
  const sections = [['one', { id: 'a' }]];
  const written = { a: { versionUid: 'a::sys::1', outcome: 'created' } };
  for (const state of ['missing', 'denied']) {
    await assert.rejects(prepare(t, sections, { written, state }), (error) => error.status === 409 && error.details.code === 'FORM_INSTANCE_TEMPLATE_MISSING' && /nichts gespeichert/.test(error.message));
  }
  assert.ok(await prepare(t, sections, { written, state: 'unreachable' }));
});

test('a document whose form is unknown is never dropped silently', async (t) => {
  const written = { a: { versionUid: 'a::sys::1', outcome: 'created' } };
  await assert.rejects(prepare(t, [['one', { id: 'a', formId: 'gone' }]], { written }), { status: 404 });
  assert.deepEqual(partsOf(await prepare(t, [['one', { id: 'a' }], ['two', undefined, { formId: 'gone' }]], { written })), [['one', 'created', 'a::sys::1']]);
});

test('a version from before checksums gets one, as publishing would give it', async (t) => {
  const { checksumToPublish } = require('../dist/services/formChecksum');
  const definition = { id: 'host', name: 'Host', version: '1.0.0', layout: { type: 'form', children: [] }, bindings: {}, locales: {}, sourceTemplates: [] };
  const prepared = await prepare(t, [['one', { id: 'a' }]], {
    written: { a: { versionUid: 'a::sys::1', outcome: 'created' } }, forms: [form('host', { content_checksum: null, canonical_json: definition }), form('part')],
  });
  assert.equal(prepared.instance.checksum, await checksumToPublish(definition));
  assert.ok(buildFormInstance(prepared.instance));
});
