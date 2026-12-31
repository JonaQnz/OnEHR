const assert = require('node:assert/strict');
const test = require('node:test');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');
const { describeTemplateFields } = require('../dist/services/mappingFields');
const { formsByTemplate } = require('../dist/services/mappingFormService');
const prisma = require('../dist/db/prisma').default;
const { replace } = require('./support/fakePlatform');

const element = (id, name, rmType, extra = {}) => ({ id, name, rmType, min: 0, max: 1, aqlPath: `/content[e]/data[at0001]/items[${id}]/value`, inputs: [], ...extra });
const period = '/content[e]/data[at0001]/items[period]/value';
const parsed = parseWebTemplate({
  templateId: 'demo.v1', version: '2.3', defaultLanguage: 'de', languages: ['de'],
  tree: {
    id: 'demo.v1', name: 'Demo', rmType: 'COMPOSITION', min: 1, max: 1, aqlPath: '',
    children: [{
      id: 'entry', name: 'Befund', rmType: 'EVALUATION', min: 0, max: 1, aqlPath: '/content[e]',
      children: [
        element('note', 'Notiz', 'DV_TEXT', { max: -1 }),
        element('side', 'Seite', 'DV_CODED_TEXT', { inputs: [{ suffix: 'code', type: 'CODED_TEXT', list: [{ value: 'at1', label: 'Links' }, { value: 'at2', label: 'Rechts' }] }] }),
        {
          id: 'period', name: 'Verlauf', rmType: 'ELEMENT', min: 0, max: 1, aqlPath: '/content[e]/data[at0001]/items[period]',
          children: [
            element('date_time_value', 'Verlauf', 'DV_DATE_TIME', { aqlPath: period }),
            element('interval<dv_date_time>_value', 'Verlauf', 'DV_INTERVAL<DV_DATE_TIME>', {
              aqlPath: period,
              children: ['lower', 'upper'].map((id) => element(id, id, 'DV_DATE_TIME', { aqlPath: `${period}/${id}` })),
            }),
          ],
        },
      ],
    }],
  },
});

test('fields are described the way a form shows them', () => {
  const fields = describeTemplateFields(parsed);
  const of = (end) => fields.find(({ flatPath }) => flatPath.endsWith(end));
  assert.deepEqual(of('/note'), { flatPath: 'demo.v1/entry/note', label: 'Notiz', rmType: 'DV_TEXT', section: ['Befund'], repeatable: true });
  assert.deepEqual(of('/side').options, [{ code: 'at1', text: 'Links' }, { code: 'at2', text: 'Rechts' }]);
  assert.deepEqual([of('date_time_value').label, of('date_time_value').variant], ['Verlauf', 'Zeitpunkt']);
  assert.equal(of('interval<dv_date_time>_value').variant, 'Zeitraum');
  assert.deepEqual([of('/lower').label, of('/upper').label, of('/lower').variant], ['Beginn', 'Ende', undefined]);
  assert.ok(fields.slice(0, -2).every(({ section }) => section[0] === 'Befund'), 'data types that no form field shows stand under the same heading');
  assert.deepEqual(fields.slice(-2).map(({ flatPath }) => flatPath), ['ctx/time', 'ctx/composer_name']);
});

const input = (name, flatPath, extra = {}) => ({ type: 'input', name, id: name, binding: { templateAlias: 'demo', path: `/${name}`, rmType: 'DV_TEXT', flatPath, ...extra.binding }, ...extra.node });
const form = (children, templates = [{ id: 'demo.v1', alias: 'demo' }]) => ({ sourceTemplates: templates, layout: { type: 'form', children }, bindings: {}, locales: { en: {} } });

test('of every form the published version counts, and a draft only when it is newer', async (t) => {
  const rows = [
    { id: 'a3', parent_id: 'a1', status: 'draft' }, { id: 'a2', parent_id: 'a1', status: 'published' }, { id: 'a1', parent_id: 'a1', status: 'draft' },
    { id: 'b2', parent_id: 'b1', status: 'published' }, { id: 'b1', parent_id: 'b1', status: 'draft' }, { id: 'c1', parent_id: null, status: 'draft' },
  ].map((row) => ({ ...row, name: row.id, version: '1', canonical_json: form([input('a', 'demo.v1/entry/note')]) }));
  replace(t, prisma.form, { findMany: async ({ where }) => (where.id ? rows.filter(({ id }) => where.id.in.includes(id)) : rows) });
  assert.deepEqual((await formsByTemplate()).get('demo.v1').map(({ id }) => id), ['a3', 'a2', 'b2', 'c1']);
});

test('fields and headings are named in the language of the reader, codes stay the same', () => {
  const { inLanguage } = require('../dist/services/languageService');
  const template = parseWebTemplate(require('../../../packages/openehr-engine/tests/fixtures/test_Diagnosis.v1.1.1.webtemplate.json'));
  const severity = (language) => inLanguage(language, () => describeTemplateFields(template)).find(({ options }) => options?.some(({ code }) => code === 'at0047'));
  assert.equal(severity('de').label, 'Schweregrad');
  assert.equal(severity('en').label, 'Severity');
  assert.deepEqual(severity('en').options.map(({ code }) => code), severity('de').options.map(({ code }) => code));
  assert.equal(severity('en').flatPath, severity('de').flatPath);
  const last = (language) => inLanguage(language, () => describeTemplateFields(template)).at(-1).section;
  assert.deepEqual([last('de'), last('en')], [['Dokumentkontext'], ['Document context']]);
});
