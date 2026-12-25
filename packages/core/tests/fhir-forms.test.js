const assert = require('node:assert/strict');
const test = require('node:test');
const { boundTemplateFields, fieldFindings } = require('../dist');

const input = (name, flatPath, extra = {}) => ({ type: 'input', name, id: name, binding: { templateAlias: 'demo', path: `/${name}`, rmType: 'DV_TEXT', flatPath, ...extra.binding }, ...extra.node });
const form = (children, templates = [{ id: 'demo.v1', alias: 'demo' }]) => ({ sourceTemplates: templates, layout: { type: 'form', children }, bindings: {}, locales: { en: {} } });

test('a form tells which fields of which template it shows', () => {
  const bound = boundTemplateFields(form([
    input('a', 'demo.v1/entry:0/note:1'), input('b', 'demo.v1/entry/note'),
    input('c', 'demo.v1/entry/side', { node: { codeMappings: { enabled: true } } }),
    input('d', undefined),
  ]));
  assert.deepEqual([...bound], [['demo.v1', { fields: ['demo.v1/entry/note', 'demo.v1/entry/side'], coded: ['demo.v1/entry/side'] }]]);
  const two = boundTemplateFields(form([input('a', 'x/one', { binding: { templateId: 'x' } }), input('b', 'y/two')], [{ id: 'x' }, { id: 'y' }]));
  assert.deepEqual([...two.values()].map(({ fields }) => fields), [['x/one'], []], 'with two templates a field must say which one it means');
});

test('of a field in a form it is known whether it arrives, where, and what is planned', () => {
  const result = (flatPath, outcome, path, reason) => ({ flatPath, outcome, targets: path ? [{ path }] : [], ...(reason ? { reason } : {}) });
  const findings = {
    run: { resourceType: 'Condition', startedAt: '2026-01-01T00:00:00Z', results: [
      result('t/note', 'arrives', 'note.text'), result('t/side', 'lost'), result('t/mood', 'untested', undefined, 'blocks'),
      result('t/period/lower', 'arrives', 'onsetPeriod.start'), result('t/period/upper', 'lost'),
    ] },
    plan: [{ flatPath: 't/side', resourceType: 'Condition', targetPath: 'bodySite', updatedAt: '2026-01-01T00:00:00Z' }],
  };
  const findingOf = fieldFindings(findings);
  assert.deepEqual(findingOf('t/note:2'), { outcome: 'arrives', blocks: false, targets: ['note.text'] });
  assert.equal(findingOf('t/side').plan.targetPath, 'bodySite');
  assert.equal(findingOf('t/mood').blocks, true);
  assert.deepEqual(findingOf('t/period'), { outcome: 'partly', blocks: false, targets: ['onsetPeriod.start'] }, 'only the beginning arrives');
  assert.equal(findingOf('t/new').outcome, 'untested');
  assert.equal(fieldFindings({ plan: [] })('t/note').outcome, 'untested');
});
