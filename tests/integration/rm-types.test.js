'use strict';

/**
 * Measures which openEHR data types a form can enter, store and open again. Every type gets a
 * template of its own, a form generated from it and one value per way of saving. What counts is
 * the document read back from the CDR. docs/rm-data-types.md states the results;
 * tests/deploy/rm-types-docs.test.js keeps the page and the list below together.
 *
 *   npm run test:cdr -- --only rm-types
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const { TYPES } = require('../fixtures/rm-types');
const { buildOpt } = require('../../examples/bundles/quellen/templates');

const base = (process.env.EHRBASE_TEST_URL || 'http://127.0.0.1:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const auth = { username: process.env.EHRBASE_TEST_USER || 'ehrbase-user', password: process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword' };
const support = (name) => require('../../apps/api/tests/support/' + name);

test('openEHR data types', { skip: process.env.RM_TYPES !== '1' }, async (t) => {
  process.env.DATABASE_URL = process.env.FORMS_TEST_DATABASE_URL;
  for (const address of [base, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(address).hostname), 'only local test systems');
  require('../../apps/api/dist/services/ehrbaseConnectionPlugins').getEhrbaseRequestConfig = async () => ({ ehrbaseUrl: base, auth, headers: { Accept: 'application/json', 'Content-Type': 'application/json' } });
  const prisma = require('../../apps/api/dist/db/prisma').default;
  const login = support('testAuth').installTestAuth();
  login.asAdmin();
  const server = await support('httpServer').startTestServer();
  t.after(async () => { login.restore(); await server.close(); await prisma.$disconnect(); });

  const send = async (url, method, body, headers = {}) => {
    const response = await fetch(url, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers }, ...(body && { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 400)}`);
    try { return JSON.parse(text); } catch { return text; }
  };
  const api = (method, path, body) => send(`${server.baseUrl}/api${path}`, method, body);
  const cdr = (method, path, body, headers) => send(base + path, method, body, { Authorization: 'Basic ' + Buffer.from(`${auth.username}:${auth.password}`).toString('base64'), Prefer: 'return=representation', ...headers });

  const ehrId = (await cdr('POST', '/ehr')).ehr_id.value;
  const patient = { id: 'rm-' + ehrId, namespace: 'default' };
  await prisma.patient.create({ data: { patientId: patient.id, patientNamespace: 'default', ehrId, firstName: 'Test', lastName: 'Datentypen' } });

  const publish = async (form, definition) => {
    await api('PUT', `/forms/${form.id}`, definition);
    return (await api('POST', `/forms/${form.id}/publish`)).form;
  };
  const fieldOf = (node) => (node.binding && node.type !== 'container' ? node : (node.children || []).map(fieldOf).find(Boolean));
  const element = (node) => (node?._type === 'ELEMENT' ? node.value : node && typeof node === 'object' ? Object.values(node).map(element).find(Boolean) : undefined);

  const inside = async (section, blockId, extra) => {
    const parent = await api('POST', '/composition-sessions', { compositionFormId: host.id, patientId: patient.id, patientNamespace: 'default', mode: extra.mode, forceNew: true });
    const { session } = await api('POST', '/form-launches', { formId: section.id, patient, forceNew: true, ...extra, compositionContext: { compositionSessionId: parent.id, blockId } });
    await api('POST', `/composition-sessions/${parent.id}/blocks/${blockId}/instances`, { childSessionId: session.id });
    return { parent, session };
  };
  /** onEHR stores one section on its own, or all sections of a form in one contribution. */
  const ways = {
    single: async ({ session }) => (await api('POST', `/form-sessions/${session.id}/provider/submit`, {})).session.providerReference,
    contribution: async ({ parent }) => {
      const { id } = await api('POST', `/composition-sessions/${parent.id}/transaction`, {});
      return (await api('POST', `/composition-sessions/transaction/${id}/commit`)).operations[0].resultVersionUid;
    },
  };

  /** The template, a form generated from it and the field to fill in. */
  async function prepare(type) {
    const template = `onehr_rm_${type.id}.v0`;
    const opt = buildOpt({ template, title: type.name, description: 'Test template for one data type', entries: [{
      rm: 'EVALUATION', archetype: `openEHR-EHR-EVALUATION.onehr_rm_${type.id}.v0`, label: 'Angabe', tree: 'at0001',
      items: [{ at: 'at0002', label: 'Wert', ...type.model }],
    }] });
    await cdr('POST', '/definition/template/adl1.4', opt, { 'Content-Type': 'application/xml', Accept: 'application/xml' })
      .catch((error) => { if (!error.message.startsWith('409')) throw error; }); // there already, from an earlier run
    const { template: imported } = await api('POST', `/templates/remote/${template}/import`);
    const { form } = await api('POST', '/forms/generate-from-template', { templateId: imported.id, formName: type.name });
    return { type, field: fieldOf(form.canonical_json.layout), section: await publish(form, form.canonical_json) };
  }
  const prepared = [];
  for (const type of TYPES) prepared.push(await prepare(type));
  const { form } = await api('POST', '/forms', { name: 'Alle Datentypen', kind: 'composition' });
  const host = await publish(form, { ...form.canonical_json, extensions: { ...form.canonical_json.extensions, 'watehr.composition': { schemaVersion: '1.0', pages: [{
    id: 'seite', title: 'Seite', blocks: prepared.map(({ type, section }) => ({ id: type.id, type: 'form', formId: section.id, title: type.name, manualAdd: true })),
  }] } } });

  for (const { type, field, section } of prepared) {
    await t.test(type.name, async () => {
      const outcome = {};
      for (const [way, save] of Object.entries(ways)) {
        try {
          const opened = await inside(section, type.id, { mode: 'create', load: 'never' });
          await api('PATCH', `/form-sessions/${opened.session.id}`, { values: { [field.id]: type.enter }, expectedRevision: opened.session.revision });
          const reference = await save(opened);
          const stored = element((await cdr('GET', `/ehr/${ehrId}/composition/${reference}`)).content);
          const reopened = (await inside(section, type.id, { mode: 'edit', load: 'provider', providerReference: reference })).session.values[field.id];
          outcome[way] = { stored, reopened };
        } catch (error) { outcome[way] = { refused: error.message }; }
      }
      const { support, stored, enter, reopened = enter } = type;
      assert.equal(field.type, type.widget);
      for (const [way, result] of Object.entries(outcome)) {
        if (support === 'none' || (support === 'partial' && way === 'single')) assert.match(result.refused ?? JSON.stringify(result), /^\d+ .*EHRbase request failed/, way);
        else assert.deepEqual(result, { stored, reopened: support === 'partial' ? undefined : reopened }, way);
      }
    });
  }
});
