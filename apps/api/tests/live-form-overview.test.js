const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLiveFormOverview } = require('../dist/services/liveFormOverviewService');

const at = (day) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00Z`);
const section = (id, extra = {}) => ({
  id, parent_id: id, name: 'Diagnose', version: '1.0.0', status: 'published', createdAt: at(1), updatedAt: at(1),
  canonical_json: { sourceTemplates: [{ id: 'test_Diagnosis.v1.2.0', version: '1.2.0' }] }, ...extra,
});
const composition = (id, blocks, extra = {}) => ({
  id, parent_id: id, name: 'Aufnahme', version: '2.0.0', status: 'published', createdAt: at(2), updatedAt: at(2),
  canonical_json: { sourceTemplates: [], extensions: { 'watehr.composition': { pages: [{ id: 'p', blocks }] } } }, ...extra,
});

test('live overview lists the newest published version with its dependencies and usage', () => {
  const overview = buildLiveFormOverview({
    forms: [
      section('sec-1'),
      composition('comp-old', [], { parent_id: 'comp-line', version: '1.0.0', createdAt: at(1) }),
      composition('comp-new', [
        { type: 'form', formId: 'sec-1', title: 'Diagnose' },
        { type: 'data', widgetId: 'w-1', title: 'Puls' },
      ], { parent_id: 'comp-line' }),
      composition('comp-draft', [], { status: 'draft' }),
    ],
    widgets: [{ id: 'w-1', name: 'Pulsverlauf', aqlFunctionId: 'aql-1', enabled: true }],
    aqlFunctions: [{ id: 'aql-1', packageName: 'org.example', name: 'pulse' }],
    formSessions: [{ formId: 'sec-1', status: 'submitted', patientId: 'p1', updatedAt: at(3) }],
    compositionSessions: [
      { formId: 'comp-new', status: 'submitted', patientId: 'p1', updatedAt: at(4) },
      { formId: 'comp-new', status: 'in_progress', patientId: 'p2', updatedAt: at(5) },
      { formId: 'comp-old', status: 'submitted', patientId: 'p3', updatedAt: at(6) },
    ],
  });

  const live = overview.forms.find((form) => form.parentId === 'comp-line');
  assert.equal(live.id, 'comp-new', 'only the newest published version of a line is live');
  assert.equal(overview.forms.some((form) => form.id === 'comp-draft'), false, 'drafts are not live');
  assert.deepEqual(live.sections.map((s) => [s.id, s.kind]), [['sec-1', 'section']]);
  assert.deepEqual(live.templates, [{ templateId: 'test_Diagnosis.v1.2.0', version: '1.2.0' }], 'templates come from embedded sections');
  assert.deepEqual(live.widgets, [{ id: 'w-1', name: 'Pulsverlauf', enabled: true, aql: 'org.example::pulse' }]);
  assert.deepEqual(live.usage, { sessions: 2, submitted: 1, inProgress: 1, patients: 2, lastUsedAt: at(5).toISOString() });

  const sectionSummary = overview.forms.find((form) => form.id === 'sec-1');
  assert.equal(sectionSummary.kind, 'section');
  assert.deepEqual(sectionSummary.usedBy.map((form) => form.id), ['comp-new']);
  assert.equal(sectionSummary.usage.submitted, 1);

  assert.deepEqual(overview.totals, { liveForms: 1, liveSections: 1, sessions: 2, submitted: 1, patients: 2, templates: 1 });
});

test('templates are collected through nested compositions', () => {
  const overview = buildLiveFormOverview({
    forms: [section('sec-1'), composition('inner', [{ type: 'form', formId: 'sec-1' }]), composition('outer', [{ type: 'form', formId: 'inner' }])],
    widgets: [], aqlFunctions: [], formSessions: [], compositionSessions: [],
  });
  const outer = overview.forms.find((form) => form.id === 'outer');
  assert.deepEqual(outer.templates.map((t) => t.templateId), ['test_Diagnosis.v1.2.0']);
  assert.deepEqual(overview.forms.find((form) => form.id === 'inner').usedBy.map((form) => form.id), ['outer']);
});

test('unpublished parts: embedded blocks and forms opened by widgets, innermost first, each once', () => {
  const { unpublishedParts } = require('../dist/services/liveFormOverviewService');
  const composition = (...blocks) => ({ extensions: { 'watehr.composition': { pages: [{ blocks }] } } });
  const embed = (formId) => ({ type: 'form', formId });
  const forms = [
    { id: 'top', name: 'Diagnosen', status: 'draft', canonical_json: composition(embed('inner'), embed('done'), { type: 'data', widgetId: 'w' }) },
    { id: 'inner', name: 'Innen', status: 'draft', canonical_json: composition(embed('leaf'), embed('top')) },
    { id: 'leaf', name: 'Blatt', status: 'draft', canonical_json: {} },
    { id: 'done', name: 'Fertig', status: 'published', canonical_json: {} },
    { id: 'edit', name: 'Basisdiagnose', status: 'draft', canonical_json: {} },
  ];
  assert.deepEqual(unpublishedParts('top', forms, [{ id: 'w', configuration: { actions: { formId: 'edit', take: { formId: 'leaf' } } } }]).map((part) => part.id), ['leaf', 'inner', 'edit']);
  assert.deepEqual(unpublishedParts('unknown', forms, []), []);
});

test('a document counts as finished when its sections are, although its own row only says it was started', async (t) => {
  const prisma = require('../dist/db/prisma').default;
  const { currentStatuses } = require('../dist/services/compositionSessionService');
  const original = prisma.clinicalTransaction.findMany;
  t.after(() => { prisma.clinicalTransaction.findMany = original; });
  prisma.clinicalTransaction.findMany = async () => [{ compositionSessionId: 'skipped', skipped: [{ blockId: 'b', formSessionId: 's-open', revision: 3 }] }];
  const blocks = [{ id: 'a', type: 'form', formId: 'sec-1', title: 'A' }, { id: 'b', type: 'form', formId: 'sec-1', title: 'B', optional: true }];
  const row = (id, childSessions, extra = {}) => ({ id, compositionFormId: 'comp', status: 'in_progress', mode: 'create', childSessions, childSessionGroups: {}, ...extra });
  const statuses = await currentStatuses([
    row('done', { a: 's-1', b: 's-2' }), row('half', { a: 's-1', b: 's-open' }), row('skipped', { a: 's-1', b: 's-open' }),
    row('cancelled', { a: 's-1', b: 's-2' }, { status: 'cancelled' }), row('gone', { a: 's-1' }, { compositionFormId: 'deleted' }),
  ], new Map([['comp', { canonical_json: { extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{ id: 'p', title: 'P', blocks }] } } } }]]), [{ id: 's-1', status: 'submitted', revision: 1 }, { id: 's-2', status: 'submitted', revision: 1 }, { id: 's-open', status: 'in_progress', revision: 3 }]);
  assert.deepEqual(Object.fromEntries(statuses), { done: 'submitted', half: 'in_progress', skipped: 'submitted', cancelled: 'cancelled', gone: 'in_progress' });
});
