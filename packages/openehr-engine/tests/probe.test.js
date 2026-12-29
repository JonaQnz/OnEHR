const assert = require('node:assert/strict');
const test = require('node:test');
const { buildProbe, matchProbe, runProbe, DOCUMENT_AUTHOR, DOCUMENT_TIME, ProbeRefusal } = require('../dist');

// A template with every situation the test run has to deal with.
const at = (id, rmType, extra = {}) => ({ id, rmType, min: 0, max: 1, aqlPath: `/x[${id}]/value`, ...extra });
const coded = (id, codes, extra = {}) => at(id, 'DV_CODED_TEXT', {
  inputs: [{ suffix: 'code', type: 'CODED_TEXT', terminology: 'local', list: codes.map((value) => ({ value, label: `Label ${value}`, localizedLabels: { de: `Text ${value}` } })) }], ...extra,
});
const quantity = (id, unit, validation) => at(id, 'DV_QUANTITY', {
  inputs: [{ suffix: 'magnitude', type: 'DECIMAL', ...(validation ? { validation } : {}) }, { suffix: 'unit', type: 'CODED_TEXT', list: [{ value: unit, ...(validation ? { validation } : {}) }] }],
});
const same = (path, node) => ({ ...node, min: 1, aqlPath: path });
const tree = {
  id: 'doc', rmType: 'COMPOSITION', min: 1, max: 1, children: [
    { id: 'main', rmType: 'EVALUATION', min: 0, max: 1, children: [
      { id: 'language', rmType: 'CODE_PHRASE', min: 1, max: 1, inContext: true },
      at('name', 'DV_TEXT', { min: 1 }),
      at('comment', 'DV_TEXT'),
      at('onset', 'DV_DATE_TIME'),
      at('date_of_resolution', 'DV_DATE'),
      at('last_seen', 'DV_DATE_TIME'),
      quantity('weight', 'kg', { precision: { min: 1, max: 1 }, range: { min: 0, minOp: '>=', max: 500, maxOp: '<' } }),
      at('score', 'DV_COUNT', { inputs: [{ type: 'INTEGER', validation: { range: { min: 3, minOp: '>=', max: 15, maxOp: '<=' } } }] }),
      coded('status', ['at1', 'at2', 'at3']),
      coded('side', ['at4', 'at5']),
      coded('kind', ['at6'], { min: 1 }),
      at('confirmed', 'DV_BOOLEAN', { inputs: [{ type: 'BOOLEAN', list: [{ value: 'true' }] }] }),
      at('state', 'DV_STATE'),
      { id: 'dose', rmType: 'ELEMENT', min: 0, max: 1, children: [
        same('/dose', quantity('quantity_value', 'mg')),
        same('/dose', at('text_value', 'DV_TEXT')),
        same('/dose', { id: 'interval<dv_quantity>_value', rmType: 'DV_INTERVAL<DV_QUANTITY>', max: 1, children: [quantity('lower', 'mg'), quantity('upper', 'mg')] }),
      ] },
    ] },
    { id: 'extra', rmType: 'EVALUATION', min: 0, max: 1, children: [at('reason', 'DV_TEXT', { min: 1 }), at('note', 'DV_TEXT')] },
  ],
};
const under = (section, ...names) => names.map((name) => `doc/${section}/${name}`);
const fields = [
  ...under('main', 'name', 'comment', 'onset', 'date_of_resolution', 'last_seen', 'weight', 'score', 'status', 'side', 'kind', 'confirmed', 'state',
    'dose/quantity_value', 'dose/text_value', 'dose/interval<dv_quantity>_value', 'dose/interval<dv_quantity>_value/lower', 'dose/interval<dv_quantity>_value/upper'),
  ...under('extra', 'reason', 'note'),
];
const probe = (extra = {}) => buildProbe({ tree, fields, maxDocuments: 12, round: 1, ...extra });

/** The other system: what it knows, it copies or translates. Everything else gets lost. */
function convert(document, index) {
  const get = (name) => document[`doc/main/${name}`];
  const clinical = { at1: 'active', at2: 'active', at3: 'inactive' }[get('status|code')];
  return {
    resourceType: 'Condition', id: `id-${index}`, meta: { lastUpdated: `2026-01-01T00:00:${10 + index}Z`, versionId: '1' },
    identifier: [{ system: 'urn:documents', value: `document-${index}` }],
    code: { coding: [{ system: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', code: 'X' }], text: get('name') },
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: clinical }] },
    onsetDateTime: get('onset').replace('T12:00:00Z', 'T14:00:00+02:00'),
    // Only filled for inactive problems.
    ...(clinical === 'inactive' ? { abatementDateTime: get('date_of_resolution') } : {}),
    recordedDate: document[DOCUMENT_TIME],
    component: [{ code: { coding: [{ code: '29463-7' }] }, valueQuantity: { value: get('weight|magnitude'), unit: 'kg' } }],
    stage: [{ summary: { text: `${get('score')} Punkte` }, type: { coding: [{ code: String(get('score')) }] } }],
    ...(get('confirmed') ? { verificationStatus: { coding: [{ code: 'confirmed' }] } } : {}),
    // Depends on two fields at once.
    category: [{ coding: [{ code: `${get('side|code')}-${clinical}` }] }],
  };
}

test('every document is complete, within the limits of the template, and different from the others', () => {
  const { documents, fields: planned } = probe();
  assert.ok(documents.length >= 4 && documents.length <= 12);
  for (const document of documents) {
    assert.equal(document['doc/main/kind|code'], 'at6');
    assert.equal(document['doc/main/kind|value'], 'Label at6', 'EHRbase wants the label of the original language');
    assert.ok(document['doc/main/weight|magnitude'] >= 0 && document['doc/main/weight|magnitude'] < 500);
    assert.equal(document['doc/main/weight|unit'], 'kg');
    assert.ok([3, 7, 11, 15].includes(document['doc/main/score']));
    assert.ok(document['doc/main/date_of_resolution'] > document['doc/main/onset'].slice(0, 10), 'an end never lies before its beginning');
    assert.match(document['doc/main/date_of_resolution'], /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!('doc/main/language|code' in document), 'technical nodes are left to EHRbase');
    assert.ok(!('doc/main/dose/text_value' in document), 'only one alternative fits into a document');
  }
  const names = documents.map((document) => document['doc/main/name']);
  assert.equal(new Set(names).size, documents.length);
  assert.equal(planned.find(({ flatPath }) => flatPath === 'doc/main/kind').reason, 'one-value');
  assert.equal(planned.find(({ flatPath }) => flatPath === 'doc/main/state').reason, 'unsupported');
  assert.deepEqual(probe(), probe(), 'the same template always leads to the same documents');
});

test('values, translated codes and losses are told apart', () => {
  const plan = probe();
  const { results, unexplained } = matchProbe(plan, plan.documents.map(convert));
  const of = (name) => results.find(({ flatPath }) => flatPath === name || flatPath === `doc/main/${name}`);
  const paths = (name) => of(name).targets.map(({ path }) => path);

  assert.deepEqual(paths('name'), ['code.text']);
  assert.deepEqual(paths('onset'), ['onsetDateTime'], 'a different time zone is still the same moment');
  assert.deepEqual(paths('weight'), ['component(29463-7).valueQuantity.value']);
  assert.deepEqual(paths(DOCUMENT_TIME), ['recordedDate']);
  assert.deepEqual(paths('score'), ['stage.summary.text', 'stage.type.coding.code']);
  assert.deepEqual(paths('confirmed'), ['verificationStatus.coding.code'], 'a single permitted value shows by its absence');

  assert.equal(of('status').outcome, 'arrives');
  assert.deepEqual(of('status').targets[0].translations, [
    { code: 'at1', text: 'Text at1', values: ['active'] },
    { code: 'at2', text: 'Text at2', values: ['active'] },
    { code: 'at3', text: 'Text at3', values: ['inactive'] },
  ]);
  assert.deepEqual(of('date_of_resolution').targets, [{ path: 'abatementDateTime', when: { flatPath: 'doc/main/status', options: ['at3'] } }]);

  for (const lost of ['comment', 'last_seen', 'side', DOCUMENT_AUTHOR, 'dose/quantity_value', 'doc/extra/reason']) assert.equal(of(lost).outcome, 'lost', lost);
  assert.equal(of('kind').outcome, 'unclear');
  assert.equal(of('state').outcome, 'untested');
  assert.deepEqual(unexplained, ['category.coding.code'], 'identifiers that are new every time are not worth mentioning');
});

test('documents that never turned up are no evidence of a loss', () => {
  const plan = probe();
  const nothing = matchProbe(plan, plan.documents.map(() => undefined));
  assert.ok(nothing.results.every(({ outcome, reason }) => outcome === 'untested' && reason === 'not-converted'));

  const one = matchProbe(plan, plan.documents.map((document, index) => (index === 0 ? convert(document, index) : undefined)));
  const of = (name) => one.results.find(({ flatPath }) => flatPath === `doc/main/${name}`);
  assert.equal(of('name').outcome, 'arrives');
  assert.equal(of('comment').outcome, 'lost');
  assert.equal(of('status').outcome, 'untested', 'one document shows no rhythm');
});

test('a second part can fill in single fields, with whatever the template demands around them', () => {
  const { documents, fields: planned } = probe({ round: 2, only: new Set(['doc/main/comment', 'doc/extra/note']) });
  const [document] = documents;
  assert.match(document['doc/main/comment'], /^Testwert T2/);
  assert.deepEqual(Object.keys(document).filter((key) => key.startsWith('doc/')).sort(),
    ['doc/extra/note', 'doc/extra/reason', 'doc/main/comment', 'doc/main/kind|code', 'doc/main/kind|terminology', 'doc/main/kind|value', 'doc/main/name']);
  assert.ok(!planned.some(({ flatPath }) => flatPath === 'doc/main/status'));
});

test('the preferred alternative is written, and an interval arrives with its bounds', () => {
  const text = probe({ prefer: new Set(['doc/main/dose/text_value']) }).documents[0];
  assert.ok(text['doc/main/dose/text_value'] && !text['doc/main/dose/quantity_value|magnitude']);

  const interval = 'doc/main/dose/interval<dv_quantity>_value';
  const plan = probe({ prefer: new Set([interval]) });
  assert.ok(plan.documents[0][`${interval}/lower|magnitude`] && plan.documents[0][`${interval}/upper|magnitude`]);
  const { results } = matchProbe(plan, plan.documents.map((document) => ({ low: document[`${interval}/lower|magnitude`] })));
  assert.deepEqual(results.find(({ flatPath }) => flatPath === interval), { flatPath: interval, outcome: 'arrives', targets: [{ path: 'low' }] });
});

test('text that forms save with a code is tested with a code', () => {
  const document = probe({ coded: new Set(['doc/main/name']) }).documents[0];
  assert.equal(document['doc/main/name'], `Testwert ${document['doc/main/name/_mapping:0/target|code']}`);
  assert.equal(document['doc/main/name/_mapping:0|match'], '=');
});

test('a real template with many selections stays within a dozen documents and finds every one of them', () => {
  const webTemplate = require('./fixtures/test_Diagnosis.v1.1.1.webtemplate.json');
  const root = (webTemplate.webTemplate ?? webTemplate).tree;
  const all = [];
  const visit = (node, parent) => {
    if (node.inContext) return;
    const path = parent ? `${parent}/${node.id}` : node.id;
    if (/^DV_/.test(node.rmType)) all.push(path);
    (node.children ?? []).forEach((child) => visit(child, path));
  };
  visit(root, '');
  const plan = buildProbe({ tree: root, fields: all, maxDocuments: 12, round: 1 });
  const selections = plan.fields.filter(({ kind }) => kind === 'choice');
  assert.ok(selections.length >= 30, `only ${selections.length} selections`);
  assert.ok(plan.documents.length <= 12);

  // Every selection arrives somewhere, always with its first two options merged into one code.
  const resources = plan.documents.map((_, document) => Object.fromEntries(selections.map(({ choice }, index) =>
    [`field${index}`, choice[document] < 0 ? undefined : `code-${Math.max(1, choice[document])}`])));
  const expected = selections.map(({ choice, options }, index) => (new Set(choice.map((option) => (option < 0 ? option : Math.max(1, option)))).size > 1 ? [`field${index}`] : []));
  const { results, unexplained } = matchProbe(plan, resources);
  assert.deepEqual(selections.map(({ flatPath }) => results.find((result) => result.flatPath === flatPath).targets.map(({ path }) => path)), expected);
  assert.deepEqual(unexplained, []);
});

test('an interval gets both bounds in the right order, an observation at least one result', () => {
  const interval = 'doc/main/dose/interval<dv_quantity>_value';
  for (const wish of [interval, `${interval}/upper`]) {
    for (const document of probe({ only: new Set([wish]), prefer: new Set([wish]) }).documents) {
      assert.ok(document[`${interval}/lower|magnitude`] < document[`${interval}/upper|magnitude`]);
    }
  }
  const inEvent = (id, part, node) => ({ ...node, id, aqlPath: `/content[a]/data[at1]/events[at2]/${part}[at3]/items[${id}]/value` });
  const observation = { id: 'doc', rmType: 'COMPOSITION', min: 1, max: 1, children: [{ id: 'pulse', rmType: 'OBSERVATION', min: 0, max: 1, children: [
    { id: 'any_event', rmType: 'EVENT', min: 0, max: -1, children: [inEvent('position', 'state', at('position', 'DV_TEXT')), inEvent('rate', 'data', at('rate', 'DV_COUNT'))] },
  ] }] };
  const paths = ['doc/pulse/any_event/position', 'doc/pulse/any_event/rate'];
  const [document] = buildProbe({ tree: observation, fields: paths, only: new Set([paths[0]]), maxDocuments: 1, round: 1 }).documents;
  assert.ok(paths.every((path) => path in document));
});

test('a data type without test values is passed over for one that has them', () => {
  const place = (id, rmType) => ({ id, rmType, min: 1, max: 1, aqlPath: '/finding' });
  const picture = { id: 'doc', rmType: 'COMPOSITION', min: 1, max: 1, children: [{ id: 'finding', rmType: 'ELEMENT', min: 1, max: 1, children: [place('multimedia_value', 'DV_MULTIMEDIA'), place('text_value', 'DV_TEXT')] }] };
  const paths = ['doc/finding/multimedia_value', 'doc/finding/text_value'];
  const plan = buildProbe({ tree: picture, fields: paths, prefer: new Set([paths[0]]), maxDocuments: 2, round: 1 });
  assert.match(plan.documents[0][paths[1]], /^Testwert/);
  assert.deepEqual(plan.fields.find(({ flatPath }) => flatPath === paths[0]), { flatPath: paths[0], kind: 'none', reason: 'unsupported' });
});

/** The other side of a run: saves, converts after a while and tells what is there. */
function otherSystem(change, { refuse = () => false, takes = 0 } = {}) {
  const documents = []; const resources = new Map(); let now = 0;
  return {
    documents,
    get waited() { return now; },
    save: async (document) => {
      if (refuse(document)) throw new ProbeRefusal('value out of range');
      documents.push(document);
      const id = `id-${documents.length}`;
      resources.set(id, { from: now + takes, resource: change(document) });
      return id;
    },
    find: async (ids) => new Map(ids.flatMap((id) => { const { from, resource } = resources.get(id); return resource && now >= from ? [[id, resource]] : []; })),
    wait: async (milliseconds) => { now += milliseconds; },
  };
}
/** Knows name, status and two moments, of which it can only keep one. */
const simple = (document) => ({
  resourceType: 'Condition',
  code: { text: document['doc/main/name'] },
  ...(document['doc/main/status|code'] ? { clinicalStatus: { coding: [{ code: document['doc/main/status|code'] === 'at3' ? 'inactive' : 'active' }] } } : {}),
  onsetDateTime: document['doc/main/onset'] ?? document['doc/main/last_seen'],
  ...(document['doc/main/dose/text_value'] ? { note: [{ text: document['doc/main/dose/text_value'] }] } : {}),
});
const request = { tree, fields };
const finder = ({ results }) => (name) => results.find(({ flatPath }) => flatPath === `doc/main/${name}`);

test('a run tests everything, then the lost fields alone, then the other data types', async () => {
  const system = otherSystem(simple, { takes: 1500 });
  const steps = [];
  const outcome = await runProbe(request, system, (progress) => steps.push(progress));
  const of = finder(outcome);
  assert.deepEqual(of('name').targets, [{ path: 'code.text' }]);
  assert.equal(of('status').outcome, 'arrives');
  assert.equal(of('onset').outcome, 'arrives');
  assert.deepEqual(of('last_seen'), { flatPath: 'doc/main/last_seen', outcome: 'arrives', targets: [{ path: 'onsetDateTime' }], onlyAlone: true });
  assert.equal(of('comment').outcome, 'lost');
  assert.deepEqual(of('dose/text_value').targets, [{ path: 'note.text' }]);
  assert.equal(of('dose/interval<dv_quantity>_value').outcome, 'lost');
  assert.deepEqual(new Set(outcome.results.map(({ flatPath }) => flatPath)), new Set([...fields, DOCUMENT_TIME, DOCUMENT_AUTHOR]), 'every field has a result');
  assert.ok(system.documents.length <= 20, `${system.documents.length} documents`);
  assert.equal(outcome.sample.resource.code.text, outcome.sample.document['doc/main/name']);
  assert.deepEqual([...new Set(steps.map(({ part }) => part))], ['first', 'all', 'alone', 'alternatives']);
  assert.deepEqual({ saved: steps.at(-1).saved, arrived: steps.at(-1).arrived }, { saved: system.documents.length, arrived: system.documents.length });
});

test('a field that keeps the whole document from arriving is found, and the others are still tested', async () => {
  const system = otherSystem((document) => (document['doc/main/comment'] ? undefined : simple(document)));
  const outcome = await runProbe(request, system);
  const of = finder(outcome);
  assert.deepEqual(of('comment'), { flatPath: 'doc/main/comment', outcome: 'lost', targets: [], reason: 'blocks' });
  assert.equal(of('name').outcome, 'arrives');
  assert.equal(of('status').outcome, 'arrives');
  assert.ok(system.documents.length <= 40);
});

test('a value EHRbase refuses costs no document and is named', async () => {
  const system = otherSystem(simple, { refuse: (document) => 'doc/main/weight|magnitude' in document });
  const outcome = await runProbe(request, system);
  const of = finder(outcome);
  assert.deepEqual([of('weight').outcome, of('weight').reason], ['untested', 'refused']);
  assert.equal(of('name').outcome, 'arrives');
  assert.equal(outcome.refusal, 'value out of range');
});

test('where nothing arrives at all, the run ends after two documents and claims no loss', async () => {
  const system = otherSystem(() => undefined);
  const outcome = await runProbe(request, system);
  assert.equal(system.documents.length, 2);
  assert.equal(outcome.sample, undefined);
  assert.ok(outcome.results.every(({ outcome: state, reason }) => state === 'untested' && reason === 'not-converted'));
  assert.ok(system.waited >= 60_000 && system.waited < 70_000);
});

test('any other failure ends the run', async () => {
  await assert.rejects(runProbe(request, { ...otherSystem(simple), save: async () => { throw new Error('offline'); } }), /offline/);
});
