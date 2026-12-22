const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeWidgetActions } = require('core');
const prisma = require('../dist/db/prisma').default;
const widgets = require('../dist/services/dataWidgetService');
const { resolveWidgetActions } = require('../dist/services/widgetActionService');

const original = { aql: prisma.aqlFunction.findFirst, create: prisma.dataWidget.create, form: prisma.form.findUnique, latest: prisma.form.findFirst };
const forms = {
  section: { id: 'section', parent_id: 'line', status: 'published', canonical_json: {} },
  old: { id: 'old', parent_id: 'line', status: 'archived', canonical_json: {} },
  draft: { id: 'draft', parent_id: null, status: 'draft', canonical_json: {} },
  host: { id: 'host', parent_id: null, status: 'published', canonical_json: { extensions: { 'watehr.composition': { pages: [] } } } },
};
test.before(() => {
  prisma.aqlFunction.findFirst = async () => ({ id: 'aql', enabled: true, query: 'SELECT c/uid/value AS uid, c/name/value AS name FROM EHR e CONTAINS COMPOSITION c' });
  prisma.dataWidget.create = async ({ data }) => ({ id: 'widget', ...data, createdAt: new Date(), updatedAt: new Date() });
  prisma.form.findUnique = async ({ where }) => forms[where.id] || null;
  prisma.form.findFirst = async ({ where }) => (JSON.stringify(where).includes('"line"') ? forms.section : null);
});
test.after(() => {
  prisma.aqlFunction.findFirst = original.aql; prisma.dataWidget.create = original.create;
  prisma.form.findUnique = original.form; prisma.form.findFirst = original.latest;
});
const create = (actions) => widgets.createDataWidget({ name: 'Diagnosen', aqlFunctionId: 'aql', configuration: { display: 'table', valueColumn: 'name', actions } });

test('actions need a target form and, for rows, the UID column', () => {
  assert.equal(normalizeWidgetActions(undefined), undefined);
  assert.equal(normalizeWidgetActions({ formId: 'section', create: false }), undefined);
  assert.deepEqual(normalizeWidgetActions({ formId: 'section', create: true, junk: 1 }), { formId: 'section', create: true });
  assert.throws(() => normalizeWidgetActions({ create: true }), /target form/);
  assert.throws(() => normalizeWidgetActions({ formId: 'section', open: true }), /document UID/);
});

test('actions are stored with the widget and checked against query and form', async () => {
  const saved = await create({ formId: 'section', referenceColumn: 'uid', open: true, edit: true });
  assert.deepEqual(saved.configuration.actions, { formId: 'section', referenceColumn: 'uid', open: true, edit: true });
  assert.equal('actions' in (await create(undefined)).configuration, false);
  await assert.rejects(create({ formId: 'section', referenceColumn: 'nope', open: true }), /nope/);
  await assert.rejects(create({ formId: 'missing', create: true }), /gibt es nicht/);
  await assert.rejects(create({ formId: 'host', create: true }), /zusammengesetztes/);
});

test('a widget opens the published version of its form', async () => {
  const actions = { formId: 'old', create: true };
  assert.deepEqual(await resolveWidgetActions({ actions }), { formId: 'section', create: true });
  assert.match((await resolveWidgetActions({ actions: { ...actions, formId: 'draft' } })).unavailable, /nicht veröffentlicht/);
  assert.equal(await resolveWidgetActions({}), undefined);
});
