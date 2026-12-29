const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const prisma = require('../dist/db/prisma').default;
const { getMappingFindings, getMappingOverview, getMappingTemplate, planMappingTargets } = require('../dist/services/mappingPageService');
const { installFakePlatform, replace, TEMPLATE_ID, path } = require('./support/fakePlatform');

function setup(t, options) {
  const platform = installFakePlatform(t, options);
  const plans = [];
  replace(t, prisma.mappingTargetPlan, {
    findMany: async () => plans,
    groupBy: async () => (plans.length ? [{ templateId: TEMPLATE_ID, _count: plans.length }] : []),
    upsert: async ({ create, update }) => { const known = plans.find(({ flatPath }) => flatPath === create.flatPath); if (known) Object.assign(known, update); else plans.push({ ...create, updatedAt: new Date() }); },
    deleteMany: async ({ where }) => { const at = plans.findIndex(({ flatPath }) => flatPath === where.flatPath); if (at >= 0) plans.splice(at, 1); },
  });
  const transaction = prisma.$transaction;
  prisma.$transaction = (steps) => Promise.all(steps);
  t.after(() => { prisma.$transaction = transaction; });
  return { ...platform, plans };
}
const run = (extra) => ({ id: 'r1', address: 'https://ehr.invalid', activeAddress: null, templateId: TEMPLATE_ID, resourceType: 'Condition', mappingVersion: '4', status: 'finished', step: 'done', progress: {}, message: null, results: [], unexplained: [], sample: null, remaining: 0, leftInFhir: 0, startedAt: new Date(1000), finishedAt: new Date(2000), updatedAt: new Date(), ...extra });
const form = {
  id: 'f1', parent_id: null, name: 'Aufnahme', version: '1.0.0', status: 'published',
  canonical_json: { sourceTemplates: [{ id: TEMPLATE_ID, alias: 'demo' }], bindings: {}, locales: { en: {} }, layout: { type: 'form', children: ['title', 'comment'].map((id) => ({ type: 'input', id, name: id, binding: { templateAlias: 'demo', path: `/${id}`, rmType: 'DV_TEXT', flatPath: path(id) } })) } },
};

test('the overview joins templates, mappings, forms and what the last run found', async (t) => {
  const { runs, forms } = setup(t, { connection: { id: 'overview' } });
  forms.push(form);
  const target = [{ path: 'code.text' }];
  runs.push(run({ results: [{ flatPath: path('title'), outcome: 'arrives', targets: target }, { flatPath: path('comment'), outcome: 'lost', targets: [] }] }));
  const overview = await getMappingOverview();
  assert.equal(overview.system.purpose, 'test');
  assert.equal(overview.mappings.length, 1);
  assert.deepEqual(overview.templates, [{
    templateId: TEMPLATE_ID, resourceType: 'Condition', planned: 0,
    forms: [{ id: 'f1', lineageId: 'f1', name: 'Aufnahme', version: '1.0.0', status: 'published', fields: 2, arrives: 1 }],
    run: { id: 'r1', startedAt: new Date(1000).toISOString(), counts: { arrives: 1, lost: 1, unclear: 0, untested: 0 }, outdated: false },
  }]);
  runs[0].mappingVersion = '3';
  assert.equal((await getMappingOverview()).templates[0].run.outdated, true, 'the mapping is newer than the run');
});

test('the overview stays useful when EHRbase or the mapping service fail', async (t) => {
  const { forms } = setup(t, { connection: { id: 'broken', authPlugin: 'none' } });
  forms.push(form);
  t.mock.method(axios, 'get', async () => { throw new Error('secret address'); });
  const overview = await getMappingOverview();
  assert.equal(overview.system.problem.code, 'not-supported');
  assert.equal(overview.templatesProblem.code, 'templates-unavailable');
  assert.deepEqual(overview.templates.map(({ templateId, resourceType, forms: used }) => [templateId, resourceType, used.length]), [[TEMPLATE_ID, null, 1]]);
  assert.doesNotMatch(JSON.stringify(overview), /secret address/);
});

test('the page of a template carries fields, forms, the last two runs and why no run is possible', async (t) => {
  const { runs, forms, system } = setup(t, { connection: { id: 'detail' } });
  forms.push(form);
  runs.push(run({ id: 'old' }), run({ id: 'last', startedAt: new Date(3000) }), run({ id: 'now', status: 'running', activeAddress: 'x', startedAt: new Date(4000), finishedAt: null }));
  const detail = await getMappingTemplate(TEMPLATE_ID);
  assert.deepEqual([detail.run.id, detail.previous.id, detail.latest.id, detail.latest.status], ['last', 'old', 'now', 'running']);
  assert.deepEqual(detail.forms, [{ id: 'f1', lineageId: 'f1', name: 'Aufnahme', version: '1.0.0', status: 'published', fields: [path('title'), path('comment')] }]);
  assert.equal(detail.fields.find(({ flatPath }) => flatPath === path('status')).label, 'Status');
  assert.equal(detail.blocked, undefined);
  runs.pop();
  system.systemPurpose = undefined;
  const blocked = await getMappingTemplate(TEMPLATE_ID);
  assert.equal(blocked.blocked.code, 'no-test-system');
  assert.equal(blocked.latest, undefined);
  await assert.rejects(getMappingTemplate('missing.v1'), (error) => error.status === 404 && /missing\.v1.*Demo/.test(error.message));
});

test('the designer gets what is known about the fields without asking the connected system', async (t) => {
  const { runs } = setup(t, { connection: { id: 'findings' } });
  t.mock.method(axios, 'get', async () => { throw new Error('nothing to ask'); });
  assert.deepEqual(await getMappingFindings(TEMPLATE_ID), { plan: [] });
  const results = [{ flatPath: path('title'), outcome: 'arrives', targets: [{ path: 'code.text' }] }];
  runs.push(run({ results }), run({ id: 'now', status: 'running', startedAt: new Date(4000), finishedAt: null }));
  assert.deepEqual((await getMappingFindings(TEMPLATE_ID)).run, { resourceType: 'Condition', startedAt: new Date(1000).toISOString(), results });
});

test('a template without a mapping gets a place to start from', async (t) => {
  const mappings = [{ id: 'm1', name: 'Problem', active: true, source: { protocol: 'FHIR', type: 'Condition' }, target: { protocol: 'openEHR', type: 'Composition' }, templateId: TEMPLATE_ID, conditions: [] }];
  setup(t, { connection: { id: 'unmapped' }, mappings });
  assert.equal((await getMappingTemplate(TEMPLATE_ID)).suggestion, undefined);
  mappings[0] = { ...mappings[0], templateId: 'demo_problem.v2' };
  await getMappingOverview(true);
  const other = await getMappingTemplate(TEMPLATE_ID);
  assert.deepEqual([other.resourceType, other.blocked.code, other.suggestion], [null, 'no-mapping', { resourceType: 'Condition', templateId: 'demo_problem.v2' }]);
  mappings.length = 0;
  await getMappingOverview(true);
  assert.deepEqual((await getMappingTemplate(TEMPLATE_ID)).suggestion, { resourceType: 'Condition' }, 'the name says what it is');
});

test('planned targets must exist in FHIR and can be taken back', async (t) => {
  const { plans } = setup(t);
  const plan = await planMappingTargets(TEMPLATE_ID, 'Condition', [{ flatPath: path('comment'), targetPath: 'note.text', note: ' bitte ' }, { flatPath: path('title'), targetPath: 'code' }], 'anna');
  assert.deepEqual(plan.map(({ flatPath, targetPath, note }) => [flatPath, targetPath, note]), [[path('comment'), 'note.text', 'bitte'], [path('title'), 'code', undefined]]);
  assert.equal(plans[0].updatedBy, 'anna');
  assert.equal((await planMappingTargets(TEMPLATE_ID, 'Condition', [{ flatPath: path('title'), targetPath: null }])).length, 1);
  await assert.rejects(planMappingTargets(TEMPLATE_ID, 'Condition', [{ flatPath: path('title'), targetPath: 'nowhere' }]), (error) => error.status === 400 && /nowhere/.test(error.message));
  await assert.rejects(planMappingTargets(TEMPLATE_ID, 'Unknown', [{ flatPath: path('title'), targetPath: 'code' }]), (error) => error.status === 400);
});
