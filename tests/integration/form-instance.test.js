'use strict';

/**
 * The document of a filled-in form (packages/openehr-engine/src/formInstance.ts) on a real EHRbase:
 * accepted with all its fields, refused without a mandatory one, read back as written and found by
 * query. Later steps of docs/concepts/formularinstanzen.md build on exactly this.
 *
 *   npm run test:cdr -- --only form-instance
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { buildFormInstance, readFormInstance } = require('openehr-engine');
const { model, file } = require('../../packages/openehr-engine/templates/form-instance');

const base = (process.env.EHRBASE_TEST_URL || '').replace(/\/$/, '');
const [entry] = model.entries;
const parts = entry.items.find((item) => item.cluster);
const codeOf = { created: 'at0010', changed: 'at0011', unchanged: 'at0012', displayed: 'at0013', 'left-out': 'at0014' };

test('document of a filled-in form on EHRbase', { skip: !base }, async (t) => {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'only local test systems');
  const login = `${process.env.EHRBASE_TEST_USER || 'ehrbase-user'}:${process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword'}`;
  const call = async (method, path, body, headers = {}) => {
    const response = await fetch(base + path, { method, headers: { Authorization: 'Basic ' + Buffer.from(login).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json', Prefer: 'return=representation', ...headers },
      ...(body && { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
    const content = await response.text();
    let data = content;
    try { data = JSON.parse(content); } catch { /* XML or empty */ }
    return { status: response.status, data };
  };
  const query = async (q, parameters) => {
    const { status, data } = await call('POST', '/query/aql', { q, query_parameters: parameters });
    assert.equal(status, 200, JSON.stringify(data));
    return data.rows;
  };

  const head = { formId: 'notaufnahme', formVersion: '2.0.0', formName: 'Notaufnahme', checksum: 'v1:sha256:' + 'a'.repeat(64), createdWith: 'onEHR 1.0.0',
    savedAt: '2026-12-31T10:00:00+01:00', author: { name: 'Test Person', id: 'test.person', issuer: 'https://login.example' } };
  const nodes = (document) => document.content[0].data.items;
  const without = (list, at) => { list.splice(list.findIndex((node) => node.archetype_node_id === at), 1); };

  // Added by onEHR itself, unless a suite before this one started a form.
  require('../../apps/api/dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => {
    const [username, password] = login.split(':');
    return { ehrbaseUrl: base, auth: { username, password }, headers: { Accept: 'application/json', 'Content-Type': 'application/json' } };
  };
  const { provideFormInstanceTemplate } = require('../../apps/api/dist/services/formInstanceTemplate');
  assert.ok(['added', 'present'].includes((await provideFormInstanceTemplate()).state));
  await t.test('its template is there and is not added a second time', async () => {
    assert.deepEqual(await provideFormInstanceTemplate({ again: true }), { state: 'present' });
    const xml = { 'Content-Type': 'application/xml', Accept: 'application/xml' };
    assert.equal((await call('GET', `/definition/template/adl1.4/${model.template}`, undefined, xml)).status, 200);
    assert.equal((await call('GET', '/definition/template/adl1.4/onehr_unknown.v1', undefined, xml)).status, 404, 'how a missing one is told');
    assert.equal((await call('POST', '/definition/template/adl1.4', readFileSync(file, 'utf8'), xml)).status, 409, 'EHRbase keeps the first one');
  });
  const ehr = (await call('POST', '/ehr')).data.ehr_id.value;
  const part = (blockId, sequence, outcome) => ({ blockId, sequence, formId: 'form-' + blockId, formVersion: '1.0.0', outcome,
    ...(outcome !== 'left-out' && { document: { ehrId: ehr, versionUid: `${randomUUID()}::local.ehrbase.org::1` } }) });
  // One part twice, one only shown, one left out: together every outcome once.
  const instance = { ...head, parts: [part('anamnese', 1, 'created'), part('vitals', 1, 'changed'), part('vitals', 2, 'unchanged'), part('labor', 1, 'displayed'), part('medikation', 1, 'left-out')] };
  let uid;

  await t.test('is stored with every field and read back unchanged', async () => {
    const { status, data } = await call('POST', `/ehr/${ehr}/composition`, buildFormInstance(instance, { language: 'de' }));
    assert.equal(status, 201, JSON.stringify(data));
    uid = data.uid.value;
    assert.deepEqual(readFormInstance((await call('GET', `/ehr/${ehr}/composition/${uid}`)).data), { ...instance, versionUid: uid });
  });

  await t.test('is refused when a mandatory field is missing or an outcome is unknown', async () => {
    const refused = async (what, change) => {
      const document = structuredClone(buildFormInstance(instance));
      change(nodes(document), nodes(document).find((node) => node.items).items);
      assert.ok([400, 422].includes((await call('POST', `/ehr/${ehr}/composition`, document)).status), what);
    };
    await Promise.all([
      ...entry.items.filter((item) => item.at && item.required).map((item) => refused(item.id, (items) => without(items, item.at))),
      ...parts.items.filter((item) => item.required).map((item) => refused(item.id, (_items, first) => without(first, item.at))),
      refused('unknown outcome', (_items, first) => { first.at(-1).value.defining_code.code_string = 'at0099'; }),
    ]);
    assert.equal((await query('SELECT c/uid/value FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = $ehr', { ehr })).length, 1);
  });

  await t.test('may leave out what is optional', async () => {
    const other = (await call('POST', '/ehr')).data.ehr_id.value;
    assert.equal((await call('POST', `/ehr/${other}/composition`, buildFormInstance({ ...head, createdWith: undefined, author: { name: 'Test' }, parts: [] }))).status, 201);
  });

  await t.test('is found with its parts by query', async () => {
    const from = `FROM EHR e CONTAINS COMPOSITION c[${model.composition}]`;
    assert.deepEqual(await query(`SELECT c/uid/value, a/data[at0001]/items[at0002]/value/value, a/data[at0001]/items[at0003]/value/value, a/data[at0001]/items[at0005]/value/value ${from} CONTAINS ADMIN_ENTRY a[${entry.archetype}] WHERE e/ehr_id/value = $ehr`, { ehr }),
      [[uid, head.formId, head.formVersion, head.checksum]]);
    const rows = await query(`SELECT k/items[at0001]/value/value, k/items[at0002]/value/magnitude, k/items[at0005]/value/value, k/items[at0006]/value/defining_code/code_string ${from} CONTAINS CLUSTER k[${parts.cluster}] WHERE e/ehr_id/value = $ehr`, { ehr });
    const order = (list) => list.map((row) => JSON.stringify(row)).sort();
    assert.deepEqual(order(rows), order(instance.parts.map((item) => [item.blockId, item.sequence, item.document ? `ehr:/${ehr}/compositions/${item.document.versionUid}` : null, codeOf[item.outcome]])));
    assert.deepEqual(new Set(rows.map((row) => row[3])), new Set(Object.values(codeOf)));
  });
});
