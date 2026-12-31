const test = require('node:test');
const assert = require('node:assert/strict');

// Run only against the dedicated loopback database from tests/fixtures/hub-stack.yml.
test('Identity of a form against PostgreSQL', { skip: !process.env.FORMS_TEST_DATABASE_URL }, async t => {
  process.env.DATABASE_URL = process.env.FORMS_TEST_DATABASE_URL;
  const prisma = require('../../dist/db/prisma').default;
  const { createEmptyForm } = require('../../dist/services/formDraftService');
  const { createDraftFromVersion, publishFormVersion, restoreVersionAsDraft, setFormVersionStatus } = require('../../dist/services/formLifecycleService');
  const { exportFullForm, importFullForm } = require('../../dist/services/formTransferService');
  const { defaultBundleDeps, exportFormBundle, importFormBundle, publishImportedForms } = require('../../dist/services/formBundleService');
  const { assignMissingFormUids, resolveFormVersions } = require('../../dist/services/formIdentity');
  const { assignMissingFormChecksums, checksumToPublish, isFormChecksum } = require('../../dist/services/formChecksum');
  t.after(() => prisma.$disconnect());
  const row = id => prisma.form.findUniqueOrThrow({ where: { id } });

  await t.test('every version of a form carries it, a copy gets its own', async () => {
    const draft = await createEmptyForm({ name: 'Identität', composition: false });
    const first = await publishFormVersion(draft.id);
    const second = await publishFormVersion((await createDraftFromVersion(first.id)).id);
    const restored = await restoreVersionAsDraft((await row(first.id)).id);
    assert.equal((await row(first.id)).status, 'archived');
    for (const form of [draft, first, second, restored]) assert.equal(form.form_uid, draft.id, form.version);

    const copy = await importFullForm(await exportFullForm(second.id));
    assert.equal(copy.form_uid, copy.id);
    assert.notEqual(copy.form_uid, draft.id);
  });

  await t.test('an imported form keeps the identity of its source, also in later versions', async () => {
    const source = await publishFormVersion((await createEmptyForm({ name: 'Quelle', composition: false })).id);
    // As another installation exports it: under an id that is unknown here.
    const id = 'form-of-another-installation';
    const bundle = await exportFormBundle(id, { ...defaultBundleDeps, findForm: async () => ({ ...source, id, parent_id: id, form_uid: id }) });
    const result = await importFormBundle(JSON.parse(JSON.stringify(bundle)));
    await publishImportedForms(result);
    const imported = await row(result.rootFormId);
    assert.equal(imported.status, 'published');
    assert.notEqual(imported.id, id);
    assert.equal(imported.form_uid, id);
    assert.equal(imported.content_checksum, source.content_checksum);
    const next = await createDraftFromVersion(imported.id);
    assert.equal(next.form_uid, id);
  });

  await t.test('a newer version from the source keeps its number and is found by it', async () => {
    const id = 'versioned-elsewhere';
    const source = await publishFormVersion((await createEmptyForm({ name: 'Fortgeschrieben', composition: false })).id);
    const bringIn = async (version, description) => {
      const canonical_json = { ...source.canonical_json, version, description };
      const content_checksum = await checksumToPublish(canonical_json);
      const bundle = await exportFormBundle(id, { ...defaultBundleDeps, findForm: async () => ({ ...source, id, parent_id: id, form_uid: id, version, canonical_json, content_checksum }) });
      const result = await importFormBundle(JSON.parse(JSON.stringify(bundle)));
      await publishImportedForms(result);
      return row(result.rootFormId);
    };
    const [older, newer] = [await bringIn('1.0.0', 'alt'), await bringIn('1.3.0', 'neu')];
    assert.deepEqual([older.version, newer.version, newer.parent_id], ['1.0.0', '1.3.0', older.parent_id]);

    const reference = { formId: id, formVersion: '1.3.0', checksum: newer.content_checksum };
    // The content decides: 1.0.0 is found under its checksum, 1.3.0 with other content is not the same form.
    const matches = await resolveFormVersions([reference, { ...reference, formVersion: '1.0.0', checksum: older.content_checksum }, { ...reference, checksum: source.content_checksum }, { ...reference, formId: 'nowhere' }]);
    assert.deepEqual(matches.map(({ match }) => match), ['exact', 'exact', 'other-version', 'missing']);
    assert.deepEqual([matches[0].form.id, matches[1].form.id, matches[2].versions.map((form) => form.version)], [newer.id, older.id, ['1.3.0', '1.0.0']]);
    assert.equal((await createDraftFromVersion(newer.id)).version, '1.4.0-draft');
  });

  await t.test('forms from before get theirs at startup, once', async () => {
    const add = (id, parent_id, day, origin, form_uid = null) => prisma.form.create({ data: {
      id, parent_id, form_uid, name: id, version: '1.0.0', status: 'draft', createdAt: new Date(Date.UTC(2026, 0, day)),
      canonical_json: origin ? { extensions: { 'onehr.bundleOrigin': { sourceLineageId: origin } } } : { extensions: {} },
    } });
    await add('own-1', null, 1);
    await add('own-2', 'own-1', 2);
    await add('import-1', 'import-1', 1, 'source-line');
    await add('import-2', 'import-1', 2);
    // Another version of the package may name another origin. The first one counts.
    await add('import-3', 'import-1', 3, 'later-line');
    await add('known-1', 'known-1', 1, 'source-line', 'already-set');
    await add('known-2', 'known-1', 2, 'source-line');
    const before = await row('own-2');
    assert.equal(await assignMissingFormUids(), 6);
    const uids = Object.fromEntries((await prisma.form.findMany({ where: { id: { startsWith: 'own-' } } })).concat(
      await prisma.form.findMany({ where: { id: { startsWith: 'import-' } } }), await prisma.form.findMany({ where: { id: { startsWith: 'known-' } } }),
    ).map(form => [form.id, form.form_uid]));
    assert.deepEqual(uids, {
      'own-1': 'own-1', 'own-2': 'own-1', 'import-1': 'source-line', 'import-2': 'source-line', 'import-3': 'source-line',
      'known-1': 'already-set', 'known-2': 'already-set',
    });
    assert.deepEqual({ ...await row('own-2'), form_uid: null }, before, 'nothing else changes');
    assert.equal(await assignMissingFormUids(), 0);
  });

  await t.test('publishing notes the checksum of the content, for versions from before it is added at startup', async () => {
    const part = await publishFormVersion((await createEmptyForm({ name: 'Teil', composition: false })).id);
    const draft = await createEmptyForm({ name: 'Zusammengesetzt', composition: true });
    assert.equal(draft.content_checksum, null, 'a draft has none');
    const canonical_json = draft.canonical_json;
    canonical_json.extensions['watehr.composition'].pages[0].blocks.push({ id: 'part', type: 'form', formId: part.id });
    await prisma.form.update({ where: { id: draft.id }, data: { canonical_json } });
    const whole = await publishFormVersion(draft.id);
    for (const form of [part, whole]) assert.ok(isFormChecksum(form.content_checksum), form.name);
    assert.notEqual(part.content_checksum, whole.content_checksum);
    // Nothing changed: the next version and the archived one agree.
    const next = await publishFormVersion((await createDraftFromVersion(whole.id)).id);
    assert.equal(next.content_checksum, whole.content_checksum);

    // The form around the section is the older row here: its section still comes first.
    await prisma.form.update({ where: { id: whole.id }, data: { createdAt: new Date(0) } });
    await prisma.form.updateMany({ where: { id: { in: [part.id, whole.id, next.id] } }, data: { content_checksum: null } });
    const before = await row(whole.id);
    assert.ok(await assignMissingFormChecksums() >= 3);
    for (const form of [part, whole, next]) assert.equal((await row(form.id)).content_checksum, form.content_checksum, form.name);
    assert.deepEqual({ ...await row(whole.id), content_checksum: null }, before, 'nothing else changes');
    assert.equal(await prisma.form.count({ where: { status: 'draft', content_checksum: { not: null } } }), 0);
    assert.equal(await assignMissingFormChecksums(), 0);
  });

  await t.test('a deleted form keeps it for the documents that name it', async () => {
    const form = await publishFormVersion((await createEmptyForm({ name: 'Weg', composition: false })).id);
    assert.equal((await setFormVersionStatus(form.id, 'deleted')).form_uid, form.id);
  });
});
