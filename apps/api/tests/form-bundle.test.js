const assert = require('node:assert/strict');
const test = require('node:test');
const {
  exportFormBundle,
  planFormBundleImport,
  importFormBundle,
  publishImportedForms,
  validateFormBundle,
  defaultBundleDeps,
  BundleImportBlockedError,
  BUNDLE_ORIGIN_EXTENSION_KEY,
} = require('../dist/services/formBundleService');

const COMPOSITION = 'watehr.composition';
const IMPORTS = 'formbuilder.function-imports';

// ---------------------------------------------------------------------------
// In-memory onEHR instance: forms, templates, EHRbase stored queries, AQL
// function rows, widgets, code functions, one terminology provider.
// ---------------------------------------------------------------------------

function fakeTerminologyProvider(canonicalBase, initial = []) {
  const families = new Map(initial.map((entry) => [entry.terminologyId, { ...entry, concepts: [...entry.concepts] }]));
  const summary = (family) => ({
    terminologyId: family.terminologyId,
    bindingId: `${canonicalBase}:valueset:${family.terminologyId}`,
    namespace: `${canonicalBase}:codesystem:${family.terminologyId}`,
    bindingVersion: String(family.version),
    label: family.label,
    status: family.status,
    revision: `r${family.revision}`,
  });
  return {
    families,
    provider: {
      id: 'hapi-terminology',
      displayName: 'HAPI',
      capabilities: ['search', 'lookup', 'validate', 'discover', 'manage'],
      search: async () => [],
      lookup: async () => undefined,
      validate: async () => ({ status: 'invalid-code' }),
      discover: {
        searchBindings: async () => [],
        getBinding: async (bindingId) => (bindingId.includes('icd-10-gm') ? { bindingId, label: 'ICD-10-GM' } : undefined),
      },
      manage: {
        listTerminologies: async () => [...families.values()].map(summary),
        createTerminology: async ({ id, label }) => {
          const family = { terminologyId: id, label, status: 'draft', version: 1, revision: 0, concepts: [] };
          families.set(id, family);
          return summary(family);
        },
        listConcepts: async (id) => [...(families.get(id)?.concepts || [])],
        upsertConcept: async (id, concept, expectedRevision) => {
          const family = families.get(id);
          assert.equal(expectedRevision, `r${family.revision}`, 'optimistic locking revision must be threaded through');
          family.concepts = [...family.concepts.filter((c) => c.code !== concept.code), concept];
          family.revision += 1;
          return { revision: `r${family.revision}` };
        },
        removeConcept: async () => { throw new Error('not used'); },
        publishVersion: async (id) => { const family = families.get(id); family.status = 'published'; return summary(family); },
        retireVersion: async () => { throw new Error('not used'); },
      },
    },
  };
}

function makeInstance({ name, canonicalBase, terminologies = [], connectors = [] }) {
  let counter = 0;
  const state = {
    forms: new Map(),
    remoteTemplates: new Map(), // templateId -> { version, opt, webTemplate }
    localTemplates: new Map(),
    storedQueries: [], // { name, q, version }
    aqlFunctions: new Map(),
    widgets: new Map(),
    codeFunctions: [],
    writes: [],
    connectors: new Set(connectors),
  };
  const terminology = fakeTerminologyProvider(canonicalBase, terminologies);
  state.terminology = terminology;
  const deps = {
    sourceInstance: () => name,
    now: () => new Date('2026-12-21T10:00:00.000Z'),
    newId: () => `${name}-id-${++counter}`,
    findForm: async (id) => state.forms.get(id) || null,
    findFormsByOrigin: async (sourceFormId, sourceLineageId) => [...state.forms.values()].filter((row) => {
      const origin = row.canonical_json?.extensions?.[BUNDLE_ORIGIN_EXTENSION_KEY];
      return origin && (origin.sourceFormId === sourceFormId || origin.sourceLineageId === sourceLineageId);
    }).reverse(),
    nextDraftVersion: async (lineageId) => {
      const versions = [...state.forms.values()].filter((row) => row.parent_id === lineageId).map((row) => row.version);
      return `9.${versions.length}.0-draft`;
    },
    prepareDefinition: defaultBundleDeps.prepareDefinition,
    publishForm: async (id) => {
      const row = state.forms.get(id);
      const embedded = (row.canonical_json.extensions?.[COMPOSITION]?.pages || []).flatMap((page) => page.blocks).filter((block) => block.type === 'form');
      if (embedded.some((block) => state.forms.get(block.formId).status !== 'published')) throw new Error('A Composition can only include published forms');
      const published = { ...row, status: 'published', version: row.version.replace('-draft', '') };
      state.forms.set(id, published);
      return published;
    },
    createForm: async (row) => { state.writes.push(['form', row.id]); state.forms.set(row.id, { ...row }); return row; },
    getWebTemplate: async (id) => { const t = state.remoteTemplates.get(id); if (!t) throw new Error('404'); return t.webTemplate; },
    getTemplateOpt: async (id) => { const t = state.remoteTemplates.get(id); if (!t) throw new Error('404'); return t.opt; },
    listRemoteTemplates: async () => [...state.remoteTemplates.entries()].map(([template_id, t]) => ({ template_id, version: t.version })),
    findLocalTemplate: async (id) => state.localTemplates.get(id) || null,
    uploadTemplateOpt: async (opt) => {
      const templateId = /<template_id><value>([^<]+)<\/value>/.exec(opt)[1];
      state.writes.push(['opt', templateId]);
      state.remoteTemplates.set(templateId, { version: '1.0.0', opt, webTemplate: { templateId, semVer: '1.0.0', tree: {} } });
    },
    upsertLocalTemplate: async (webTemplate) => { state.writes.push(['template', webTemplate.templateId]); state.localTemplates.set(webTemplate.templateId, { template_id: webTemplate.templateId, version: webTemplate.semVer }); },
    findAqlFunction: async (id) => state.aqlFunctions.get(id) || null,
    findAqlFunctionByName: async (packageName, fnName) => [...state.aqlFunctions.values()].find((row) => row.packageName === packageName && row.name === fnName) || null,
    listStoredQueries: async () => state.storedQueries.map((q) => ({ ...q })),
    putStoredQuery: async (qualifiedName, q) => {
      state.writes.push(['stored-query', qualifiedName]);
      const version = `1.0.${state.storedQueries.filter((entry) => entry.name === qualifiedName).length}`;
      state.storedQueries.push({ name: qualifiedName, q, version });
      return { q, version };
    },
    createAqlFunctionRow: async (data) => { const row = { id: deps.newId(), ...data }; state.writes.push(['aql', row.id]); state.aqlFunctions.set(row.id, row); return row; },
    findWidget: async (id) => state.widgets.get(id) || null,
    findWidgetForm: async (id) => state.forms.get(id) || null,
    listWidgets: async () => [...state.widgets.values()],
    createWidget: async (data) => { const row = { id: deps.newId(), enabled: true, ...data }; state.writes.push(['widget', row.id]); state.widgets.set(row.id, row); return row; },
    listCodeFunctionsInPackages: async (packages) => state.codeFunctions.filter((fn) => packages.includes(fn.packageName)),
    findCodeFunction: async (packageName, fnName) => state.codeFunctions.find((fn) => fn.packageName === packageName && fn.name === fnName) || null,
    createCodeFunction: async (data) => { state.writes.push(['code', `${data.packageName}.${data.name}`]); state.codeFunctions.push({ id: deps.newId(), ...data }); },
    getTerminologyProvider: (id) => (id === 'hapi-terminology' ? terminology.provider : undefined),
    getScriptConnector: (id) => (state.connectors.has(id) ? { id, label: `Connector ${id}` } : undefined),
  };
  return { state, deps };
}

function baseForm(id, name, extra = {}) {
  return {
    id,
    parent_id: id,
    name,
    version: '1.0.0',
    status: 'published',
    canonical_json: {
      name,
      version: '1.0.0',
      sourceTemplates: [],
      layout: { type: 'form', children: [{ type: 'input-number', id: 'weight', options: [] }] },
      bindings: {},
      locales: { de: {} },
      ...extra,
    },
  };
}

function composition(id, name, blocks) {
  return baseForm(id, name, {
    extensions: {
      [COMPOSITION]: {
        schemaVersion: '1.0',
        pages: [{ id: 'p1', title: 'Seite 1', blocks, layout: blocks.map((block) => ({ id: `l-${block.id}`, element: 'block', blockId: block.id })) }],
      },
    },
  });
}

const OPT = '<?xml version="1.0"?><template xmlns="http://schemas.openehr.org/v1"><template_id><value>vitals.v1</value></template_id></template>';

/** Source instance: composition -> (sub-form, nested composition -> sub-form, widget). */
function seedSource() {
  const source = makeInstance({
    name: 'quelle',
    canonicalBase: 'urn:quelle',
    connectors: [],
    terminologies: [{ terminologyId: 'diagnosetyp', label: 'Diagnosetyp', status: 'published', version: 2, revision: 3, concepts: [{ namespace: 'urn:quelle:codesystem:diagnosetyp', code: 'H', display: 'Hauptdiagnose' }, { namespace: 'urn:quelle:codesystem:diagnosetyp', code: 'N', display: 'Nebendiagnose' }] }],
  });
  const { state } = source;
  state.remoteTemplates.set('vitals.v1', { version: '1.0.0', opt: OPT, webTemplate: { templateId: 'vitals.v1', semVer: '1.0.0', tree: { id: 'vitals' } } });
  state.storedQueries.push({ name: 'org.example::weights', q: 'SELECT c/uid/value AS uid FROM COMPOSITION c', version: '1.0.0' });
  state.storedQueries.push({ name: 'org.example::trend', q: 'SELECT o/time AS t, o/value AS v FROM OBSERVATION o', version: '1.0.2' });
  state.aqlFunctions.set('aql-weights', { id: 'aql-weights', packageName: 'org.example', name: 'weights', description: 'Gewichte', query: 'stale cache', ehrbaseVersion: '0.9.0', parameters: { ehrId: { required: true } }, autoload: true, enabled: true });
  state.aqlFunctions.set('aql-trend', { id: 'aql-trend', packageName: 'org.example', name: 'trend', description: '', query: 'SELECT o/time AS t, o/value AS v FROM OBSERVATION o', ehrbaseVersion: '1.0.2', parameters: {}, autoload: false, enabled: true });
  state.widgets.set('widget-trend', { id: 'widget-trend', name: 'Gewichtsverlauf', description: '', aqlFunctionId: 'aql-trend', configuration: { display: 'line', valueColumn: 'v', timeColumn: 't', limit: 100 }, enabled: true });
  state.codeFunctions.push({ id: 'code-1', packageName: 'scores', name: 'bmi', description: 'BMI', source: 'export function bmi(w, h) { return w / (h * h); }', enabled: true });

  const sub = baseForm('form-sub', 'Vitalwerte', {
    sourceTemplates: [{ id: 'vitals.v1', version: '1.0.0', alias: 'vitals', type: 'openEhrWebTemplate' }],
    layout: {
      type: 'form',
      children: [{
        type: 'input-text', id: 'diagnose', options: [],
        codeMappings: {
          enabled: true,
          terminologies: [
            { id: 'diagnosetyp', label: 'Diagnosetyp', providerId: 'hapi-terminology', bindingId: 'urn:quelle:valueset:diagnosetyp', bindingVersion: '2' },
            { id: 'icd', label: 'ICD-10-GM', providerId: 'hapi-terminology', bindingId: 'http://fhir.de/ValueSet/bfarm/icd-10-gm', bindingVersion: '2025', namespace: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm' },
            { id: 'local-text', label: 'Freitext-Katalog' },
          ],
        },
      }],
    },
    extensions: { [IMPORTS]: { codePackages: ['scores'], aqlFunctionIds: ['aql-weights'] } },
  });
  const nested = composition('comp-nested', 'Verlauf', [
    { id: 'n1', type: 'form', formId: 'form-sub' },
    { id: 'n2', type: 'data', title: 'Gewicht', widgetId: 'widget-trend', display: 'trend' },
  ]);
  const root = composition('comp-root', 'Aufnahme', [
    { id: 'b1', type: 'form', formId: 'form-sub' },
    { id: 'b2', type: 'form', formId: 'comp-nested' },
    { id: 'b3', type: 'data', title: 'Gewicht', widgetId: 'widget-trend', display: 'trend' },
  ]);
  root.canonical_json.settings = { description: 'Aufnahme-Paket' };
  for (const form of [sub, nested, root]) state.forms.set(form.id, form);
  return source;
}

/** Widget actions need the document reference as a column of the query. */
function withReferenceColumn(state) {
  const query = 'SELECT c/uid/value AS uid, o/time AS t, o/value AS v FROM COMPOSITION c CONTAINS OBSERVATION o';
  state.aqlFunctions.get('aql-trend').query = query;
  state.storedQueries.find((entry) => entry.name === 'org.example::trend').q = query;
}

const blocksOf = (row) => row.canonical_json.extensions[COMPOSITION].pages[0].blocks;

// ---------------------------------------------------------------------------

test('exports a composition with nested sub-forms, widget, stored queries, template and terminologies', async () => {
  const { deps } = seedSource();
  const bundle = await exportFormBundle('comp-root', deps);

  assert.equal(bundle.bundleVersion, '2.0');
  const { manifest, content } = bundle;
  assert.equal(manifest.format, 'onehr.form-bundle');
  assert.equal(manifest.name, 'Aufnahme');
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.description, 'Aufnahme-Paket');
  assert.equal(manifest.source.instance, 'quelle');
  assert.equal(manifest.root, 'form:comp-root');
  assert.equal(manifest.createdAt, '2026-12-21T10:00:00.000Z');

  const types = manifest.items.map((item) => `${item.type}:${item.id}`).sort();
  assert.deepEqual(types, [
    'code-function:scores.bmi',
    'composition:comp-nested',
    'composition:comp-root',
    'form:form-sub',
    'stored-query:org.example::trend',
    'stored-query:org.example::weights',
    'template:vitals.v1',
    'terminology-reference:http://fhir.de/ValueSet/bfarm/icd-10-gm',
    'terminology:diagnosetyp',
    'widget:widget-trend',
  ]);
  // Sub-form embedded twice (root + nested) is exported exactly once.
  assert.equal(content.forms.length, 3);

  const template = content.templates[0];
  assert.equal(template.opt, OPT);
  assert.equal(template.webTemplate.templateId, 'vitals.v1');

  // EHRbase is the source of truth for the AQL text, not the stale local cache.
  const weights = content.storedQueries.find((q) => q.qualifiedName === 'org.example::weights');
  assert.equal(weights.query, 'SELECT c/uid/value AS uid FROM COMPOSITION c');
  assert.equal(weights.version, '1.0.0');

  assert.equal(content.widgets[0].storedQuery, 'stored-query:org.example::trend');
  assert.equal(content.codeFunctions[0].source, 'export function bmi(w, h) { return w / (h * h); }');

  // Local terminology: full content. Reference terminology: no concepts, not embedded.
  assert.deepEqual(content.terminologies[0].concepts.map((c) => c.code).sort(), ['H', 'N']);
  const reference = content.terminologyReferences[0];
  assert.equal(reference.namespace, 'http://fhir.de/CodeSystem/bfarm/icd-10-gm');
  assert.equal(reference.bindingVersion, '2025');
  assert.equal(reference.concepts, undefined);
  assert.equal(manifest.items.find((item) => item.type === 'terminology-reference').embedded, false);
  assert.deepEqual(manifest.requirements.externalTerminologies, [{ providerId: 'hapi-terminology', system: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm', valueSet: 'http://fhir.de/ValueSet/bfarm/icd-10-gm', version: '2025' }]);

  const edges = manifest.dependencies.map((edge) => `${edge.from} -> ${edge.to}`);
  for (const expected of [
    'form:comp-root -> form:form-sub',
    'form:comp-root -> form:comp-nested',
    'form:comp-nested -> form:form-sub',
    'form:comp-root -> widget:widget-trend',
    'widget:widget-trend -> stored-query:org.example::trend',
    'form:form-sub -> template:vitals.v1',
    'form:form-sub -> stored-query:org.example::weights',
    'form:form-sub -> code-function:scores.bmi',
    'form:form-sub -> terminology:hapi-terminology:diagnosetyp',
  ]) assert.ok(edges.includes(expected), `missing dependency ${expected}`);

  for (const item of manifest.items) assert.match(item.checksum, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(validateFormBundle(JSON.parse(JSON.stringify(bundle))).errors, []);
  assert.deepEqual(bundle.warnings, []);
});

test('dry run into an empty instance plans creates in dependency order and writes nothing', async () => {
  const { deps: sourceDeps } = seedSource();
  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('comp-root', sourceDeps)));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });

  const plan = await planFormBundleImport(bundle, target.deps);
  assert.equal(plan.valid, true);
  assert.deepEqual(target.state.writes, []);
  assert.equal(target.state.terminology.families.size, 0);

  const byKey = Object.fromEntries(plan.entries.map((entry) => [entry.key, entry.action]));
  assert.equal(byKey['terminology:hapi-terminology:diagnosetyp'], 'create');
  assert.equal(byKey['template:vitals.v1'], 'create');
  assert.equal(byKey['stored-query:org.example::trend'], 'create');
  assert.equal(byKey['widget:widget-trend'], 'create');
  assert.equal(byKey['code-function:scores.bmi'], 'create');
  assert.equal(byKey['form:form-sub'], 'create');
  assert.equal(byKey['form:comp-root'], 'create');
  assert.equal(plan.entries.find((entry) => entry.type === 'terminology-reference').action, 'reference');
  assert.deepEqual(plan.summary, { create: 9, reuse: 0, conflict: 0, reference: 1, blocking: 0 });

  const position = (key) => plan.order.indexOf(key);
  assert.ok(position('terminology:hapi-terminology:diagnosetyp') < position('template:vitals.v1'));
  assert.ok(position('template:vitals.v1') < position('stored-query:org.example::trend'));
  assert.ok(position('stored-query:org.example::trend') < position('widget:widget-trend'));
  assert.ok(position('widget:widget-trend') < position('code-function:scores.bmi'));
  assert.ok(position('code-function:scores.bmi') < position('form:form-sub'));
  assert.ok(position('form:form-sub') < position('form:comp-nested'));
  assert.equal(plan.order.at(-1), 'form:comp-root');
});

test('imports into an empty instance, remaps ids and reuses everything on a second import', async () => {
  const { deps: sourceDeps } = seedSource();
  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('comp-root', sourceDeps)));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });

  const result = await importFormBundle(bundle, target.deps);
  const { state } = target;

  // Every form is a new draft; nothing kept the source ids.
  assert.equal(state.forms.size, 3);
  for (const row of state.forms.values()) {
    assert.equal(row.status, 'draft');
    assert.equal(row.version, '1.0.0-draft');
    assert.ok(!['comp-root', 'comp-nested', 'form-sub'].includes(row.id));
    assert.equal(row.canonical_json.extensions[BUNDLE_ORIGIN_EXTENSION_KEY].sourceInstance, 'quelle');
  }
  const root = state.forms.get(result.rootFormId);
  assert.equal(root.name, 'Aufnahme');
  const subId = result.created.find((entry) => entry.key === 'form:form-sub').targetId;
  const nestedId = result.created.find((entry) => entry.key === 'form:comp-nested').targetId;
  const widgetId = result.created.find((entry) => entry.key === 'widget:widget-trend').targetId;
  assert.deepEqual(blocksOf(root).map((block) => block.formId || block.widgetId), [subId, nestedId, widgetId]);
  assert.deepEqual(blocksOf(state.forms.get(nestedId)).map((block) => block.formId || block.widgetId), [subId, widgetId]);

  // Stored queries defined on EHRbase, local rows referenced by the new ids.
  assert.deepEqual(state.storedQueries.map((q) => q.name).sort(), ['org.example::trend', 'org.example::weights']);
  const weightsRow = [...state.aqlFunctions.values()].find((row) => row.name === 'weights');
  assert.deepEqual(state.forms.get(subId).canonical_json.extensions[IMPORTS].aqlFunctionIds, [weightsRow.id]);
  assert.equal(state.widgets.get(widgetId).aqlFunctionId, [...state.aqlFunctions.values()].find((row) => row.name === 'trend').id);

  // Template: OPT uploaded, WebTemplate registered locally.
  assert.ok(state.remoteTemplates.has('vitals.v1'));
  assert.ok(state.localTemplates.has('vitals.v1'));
  assert.equal(state.codeFunctions[0].source, 'export function bmi(w, h) { return w / (h * h); }');

  // Local terminology recreated with full content + published, form re-bound
  // onto the target's own binding id; the reference terminology is untouched.
  const family = state.terminology.families.get('diagnosetyp');
  assert.equal(family.status, 'published');
  assert.deepEqual(family.concepts.map((c) => c.code).sort(), ['H', 'N']);
  const options = state.forms.get(subId).canonical_json.layout.children[0].codeMappings.terminologies;
  assert.equal(options[0].bindingId, 'urn:ziel:valueset:diagnosetyp');
  assert.equal(options[1].bindingId, 'http://fhir.de/ValueSet/bfarm/icd-10-gm');
  assert.equal(options[2].providerId, undefined);

  // Second import of the very same bundle: everything is reused, nothing new.
  const writesBefore = state.writes.length;
  const again = await planFormBundleImport(bundle, target.deps);
  assert.equal(again.summary.create, 0, JSON.stringify(again.entries.filter((e) => e.action === 'create')));
  assert.equal(again.summary.conflict, 0);
  const second = await importFormBundle(bundle, target.deps);
  assert.equal(second.rootFormId, result.rootFormId);
  assert.equal(state.writes.length, writesBefore);
});

test('a changed form is imported as a new draft in its existing lineage, published rows stay untouched', async () => {
  const source = seedSource();
  const first = JSON.parse(JSON.stringify(await exportFormBundle('form-sub', source.deps)));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const imported = await importFormBundle(first, target.deps);
  const row = target.state.forms.get(imported.rootFormId);
  row.status = 'published';
  const publishedSnapshot = JSON.stringify(row);

  source.state.forms.get('form-sub').canonical_json.layout.children.push({ type: 'input-number', id: 'height', options: [] });
  const second = JSON.parse(JSON.stringify(await exportFormBundle('form-sub', source.deps)));
  const plan = await planFormBundleImport(second, target.deps);
  const entry = plan.entries.find((e) => e.key === 'form:form-sub');
  assert.equal(entry.action, 'create');
  assert.equal(entry.targetLineageId, imported.rootFormId);

  const result = await importFormBundle(second, target.deps);
  assert.notEqual(result.rootFormId, imported.rootFormId);
  const draft = target.state.forms.get(result.rootFormId);
  assert.equal(draft.parent_id, imported.rootFormId);
  assert.equal(draft.status, 'draft');
  assert.match(draft.version, /-draft$/);
  assert.equal(JSON.stringify(target.state.forms.get(imported.rootFormId)), publishedSnapshot);
});

/** The next version of a form on the source: a row of its own, as publishing a new draft creates it. */
function nextVersion(state, id, version) {
  const row = state.forms.get(id);
  const next = JSON.parse(JSON.stringify({ ...row, id: `${id}-${version}`, version, canonical_json: { ...row.canonical_json, version } }));
  next.canonical_json.layout.children.push({ type: 'input-number', id: 'height', options: [] });
  state.forms.set(next.id, next);
  row.status = 'archived';
  return next;
}
const copyOf = (value) => JSON.parse(JSON.stringify(value));

test('the next version of a source form joins the lineage of the imported one', async () => {
  const source = seedSource();
  const first = copyOf(await exportFormBundle('form-sub', source.deps));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const { rootFormId } = await importFormBundle(first, target.deps);
  const next = nextVersion(source.state, 'form-sub', '1.1.0');
  const second = copyOf(await exportFormBundle(next.id, source.deps));

  const result = await importFormBundle(second, target.deps);
  assert.notEqual(result.rootFormId, rootFormId);
  assert.equal(target.state.forms.get(result.rootFormId).parent_id, rootFormId);
  // Going back to the older package is possible, but never unnoticed.
  target.state.forms.get(rootFormId).status = 'archived';
  const entry = (await planFormBundleImport(first, target.deps)).entries.find((item) => item.type === 'form');
  assert.equal(entry.targetLineageId, rootFormId);
  assert.match(entry.message, /neuere Version 1\.1\.0/);
});

test('two versions of one form in a package never share a lineage', async () => {
  const source = seedSource();
  const next = nextVersion(source.state, 'form-sub', '1.1.0');
  source.state.forms.set('comp-both', composition('comp-both', 'Beide', [{ id: 'a', type: 'form', formId: 'form-sub' }, { id: 'b', type: 'form', formId: next.id }]));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  // The older one is known already.
  const { rootFormId } = await importFormBundle(copyOf(await exportFormBundle('form-sub', source.deps)), target.deps);
  const result = await importFormBundle(copyOf(await exportFormBundle('comp-both', source.deps)), target.deps);
  const [older, newer] = blocksOf(target.state.forms.get(result.rootFormId)).map((block) => target.state.forms.get(block.formId));
  assert.equal(older.id, rootFormId);
  assert.notEqual(newer.parent_id, older.parent_id);
});

test('reimport matches a widget after storage removed a disabled action', async () => {
  const source = seedSource();
  withReferenceColumn(source.state);
  source.state.widgets.get('widget-trend').configuration.actions = { formId: 'form-sub', referenceColumn: 'uid', open: true, create: false };
  const bundle = copyOf(await exportFormBundle('comp-root', source.deps));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  await importFormBundle(bundle, target.deps);
  delete [...target.state.widgets.values()][0].configuration.actions.create;
  await importFormBundle(bundle, target.deps);
  assert.equal(target.state.widgets.size, 1);
});

test('an updated package keeps the widget whose actions follow the updated form', async () => {
  const source = seedSource();
  source.state.forms.set('form-target', { ...copyOf(source.state.forms.get('form-sub')), id: 'form-target', parent_id: 'form-target', name: 'Gewicht erfassen' });
  withReferenceColumn(source.state);
  source.state.widgets.get('widget-trend').configuration.actions = { formId: 'form-target', referenceColumn: 'uid', create: true };
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  await importFormBundle(copyOf(await exportFormBundle('comp-root', source.deps)), target.deps);
  const next = nextVersion(source.state, 'form-target', '1.1.0');
  source.deps.findWidgetForm = async () => next;
  await importFormBundle(copyOf(await exportFormBundle('comp-root', source.deps)), target.deps);
  assert.equal(target.state.widgets.size, 1);
});

test('whatever would stop the import halfway is found before anything is written', async () => {
  const bundle = copyOf(await exportFormBundle('comp-root', seedSource().deps));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const local = { id: 't-trend', packageName: 'org.example', name: 'trend', description: '', query: 'SELECT 1 AS other FROM EHR e', ehrbaseVersion: '3.0.0', parameters: {}, autoload: false, enabled: true };
  target.state.storedQueries.push({ name: 'org.example::trend', q: local.query, version: '3.0.0' });
  const widget = async () => (await planFormBundleImport(bundle, target.deps)).entries.find((entry) => entry.type === 'widget');
  // The existing query is used and lacks the columns, known here or only to EHRbase.
  for (const known of [false, true]) {
    if (known) target.state.aqlFunctions.set(local.id, local);
    const entry = await widget();
    assert.equal(entry.blocking, true);
    assert.match(entry.message, /Spalten|columns/);
  }
  await assert.rejects(importFormBundle(bundle, target.deps), BundleImportBlockedError);
  assert.deepEqual(target.state.writes, []);

  local.query = target.state.storedQueries[0].q = 'SELECT o/time AS t, o/value AS v FROM OBSERVATION o';
  assert.equal((await widget()).blocking, false);
  local.enabled = false;
  assert.equal((await widget()).blocking, true);
  assert.match((await widget()).message, /deaktiviert/);

  delete bundle.manifest.dependencies;
  assert.match((await planFormBundleImport(bundle, target.deps)).errors.join(), /dependencies/);
});

test('cyclic compositions are exported once each and imported with cross-remapped ids', async () => {
  const source = makeInstance({ name: 'quelle', canonicalBase: 'urn:quelle' });
  source.state.forms.set('comp-a', composition('comp-a', 'A', [{ id: 'a1', type: 'form', formId: 'comp-b' }]));
  source.state.forms.set('comp-b', composition('comp-b', 'B', [{ id: 'b1', type: 'form', formId: 'comp-a' }, { id: 'b2', type: 'form', formId: 'comp-b' }]));

  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('comp-a', source.deps)));
  assert.deepEqual(bundle.content.forms.map((form) => form.id).sort(), ['comp-a', 'comp-b']);
  assert.equal(bundle.manifest.items.length, 2);

  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const plan = await planFormBundleImport(bundle, target.deps);
  assert.deepEqual(plan.order, ['form:comp-b', 'form:comp-a']);
  const result = await importFormBundle(bundle, target.deps);
  const aId = result.rootFormId;
  const bId = result.created.find((entry) => entry.key === 'form:comp-b').targetId;
  assert.equal(blocksOf(target.state.forms.get(aId))[0].formId, bId);
  assert.deepEqual(blocksOf(target.state.forms.get(bId)).map((block) => block.formId), [aId, bId]);
});

test('a tampered bundle is rejected before anything is written', async () => {
  const { deps: sourceDeps } = seedSource();
  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('comp-root', sourceDeps)));
  bundle.content.codeFunctions[0].source = 'export function bmi() { return 42; }';
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });

  const plan = await planFormBundleImport(bundle, target.deps);
  assert.equal(plan.valid, false);
  assert.ok(plan.errors.some((error) => error.includes('Prüfsumme von code-function:scores.bmi')));
  await assert.rejects(() => importFormBundle(bundle, target.deps), (error) => {
    assert.ok(error instanceof BundleImportBlockedError);
    assert.equal(error.status, 400);
    return true;
  });
  assert.deepEqual(target.state.writes, []);
  assert.equal((await planFormBundleImport({ exportVersion: '1.0', form: {} }, target.deps)).valid, false);
});

test('conflicts never overwrite: different stored query / code reuse the existing, missing script connector blocks', async () => {
  const { deps: sourceDeps } = seedSource();
  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('form-sub', sourceDeps)));
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  target.state.storedQueries.push({ name: 'org.example::weights', q: 'SELECT 1 AS other FROM EHR e', version: '3.0.0' });
  target.state.aqlFunctions.set('t-aql', { id: 't-aql', packageName: 'org.example', name: 'weights', description: '', query: 'SELECT 1 AS other FROM EHR e', ehrbaseVersion: '3.0.0', parameters: {}, autoload: false, enabled: true });
  target.state.codeFunctions.push({ id: 't-code', packageName: 'scores', name: 'bmi', description: '', source: 'export function bmi() { return 0; }', enabled: true });

  const plan = await planFormBundleImport(bundle, target.deps);
  const byKey = Object.fromEntries(plan.entries.map((entry) => [entry.key, entry]));
  assert.equal(byKey['stored-query:org.example::weights'].action, 'conflict');
  assert.equal(byKey['stored-query:org.example::weights'].blocking, false);
  assert.equal(byKey['code-function:scores.bmi'].action, 'conflict');
  assert.equal(plan.valid, true);

  const result = await importFormBundle(bundle, target.deps);
  assert.equal(target.state.storedQueries.length, 1, 'existing stored query must not get a new version');
  assert.equal(target.state.codeFunctions[0].source, 'export function bmi() { return 0; }');
  assert.deepEqual(target.state.forms.get(result.rootFormId).canonical_json.extensions[IMPORTS].aqlFunctionIds, ['t-aql']);

  // A bundle needing a script connector the target lacks is blocked.
  bundle.content.scriptConnectors.push({ key: 'script-connector:lab.order', operationId: 'lab.order', label: 'Laborauftrag' });
  const { checksumOf } = require('../dist/services/formBundleService');
  bundle.manifest.items.push({ key: 'script-connector:lab.order', type: 'script-connector', id: 'lab.order', name: 'Laborauftrag', version: '', checksum: checksumOf(bundle.content.scriptConnectors.at(-1)), embedded: false });
  const blocked = await planFormBundleImport(bundle, target.deps);
  assert.equal(blocked.valid, false);
  assert.equal(blocked.entries.find((entry) => entry.type === 'script-connector').blocking, true);
});

test('a widget with actions brings its target form along and points to the imported one', async () => {
  const { deps, state: source } = seedSource();
  source.forms.set('form-target', { ...source.forms.get('form-sub'), id: 'form-target', parent_id: null, name: 'Gewicht erfassen' });
  source.forms.set('form-taken', { ...source.forms.get('form-sub'), id: 'form-taken', parent_id: null, name: 'Aufnahmegewicht' });
  withReferenceColumn(source);
  const take = { formId: 'form-taken', fields: [{ to: 'weight', from: 'weight' }] };
  source.widgets.get('widget-trend').configuration.actions = { formId: 'form-target', referenceColumn: 'uid', create: true, take };
  const bundle = JSON.parse(JSON.stringify(await exportFormBundle('comp-root', deps)));
  assert.ok(bundle.content.forms.some((form) => form.id === 'form-target'));
  assert.ok(bundle.manifest.dependencies.some((edge) => edge.from === 'widget:widget-trend' && edge.to === 'form:form-target'));

  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const { order } = await planFormBundleImport(bundle, target.deps);
  const at = (key) => order.indexOf(key);
  assert.ok(at('form:form-target') < at('widget:widget-trend') && at('widget:widget-trend') < at('form:comp-nested'));
  const result = await importFormBundle(bundle, target.deps);
  const id = (key) => result.created.find((entry) => entry.key === key).targetId;
  assert.equal(target.state.widgets.get(id('widget:widget-trend')).configuration.actions.formId, id('form:form-target'));
  assert.deepEqual(target.state.widgets.get(id('widget:widget-trend')).configuration.actions.take, { ...take, formId: id('form:form-taken') });
  assert.ok(at('form:form-taken') < at('widget:widget-trend'));
  assert.ok(blocksOf(target.state.forms.get(result.rootFormId)).some((block) => block.widgetId === id('widget:widget-trend')));

  const again = await importFormBundle(bundle, target.deps);
  assert.deepEqual(again.created, []);
  assert.equal(target.state.widgets.size, 1);

  bundle.content.forms = bundle.content.forms.filter((form) => form.id !== 'form-target');
  bundle.manifest.items = bundle.manifest.items.filter((item) => item.key !== 'form:form-target');
  assert.match((await planFormBundleImport(bundle, target.deps)).errors.join(), /fehlendes Formular/);
});

test('publishing an import goes from the sections to the form around them and stops at an edited draft', async () => {
  const bundle = await exportFormBundle('comp-root', seedSource().deps);
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const publication = await publishImportedForms(await importFormBundle(bundle, target.deps), target.deps);
  assert.deepEqual(publication.published.map((form) => form.name), ['Vitalwerte', 'Verlauf', 'Aufnahme']);
  assert.equal(publication.failed, undefined);
  // Nothing is left to publish the second time.
  assert.deepEqual(await publishImportedForms(await importFormBundle(bundle, target.deps), target.deps), { published: [] });

  const other = makeInstance({ name: 'anderes', canonicalBase: 'urn:anderes' });
  const result = await importFormBundle(bundle, other.deps);
  const nested = [...other.state.forms.values()].find((row) => row.name === 'Verlauf');
  nested.canonical_json.revision = 3;
  const partial = await publishImportedForms(result, other.deps);
  assert.deepEqual(partial.published.map((form) => form.name), ['Vitalwerte']);
  assert.equal(partial.failed.name, 'Verlauf');
  assert.match(partial.failed.message, /bereits bearbeitet/);
});

test('a second import never falls back to deleted or archived versions and prefers the published one', async () => {
  const bundle = await exportFormBundle('form-sub', seedSource().deps);
  const target = makeInstance({ name: 'ziel', canonicalBase: 'urn:ziel' });
  const { rootFormId } = await importFormBundle(bundle, target.deps);
  const row = target.state.forms.get(rootFormId);
  const planned = async () => { const { action, targetId, targetLineageId } = (await planFormBundleImport(bundle, target.deps)).entries.find((entry) => entry.type === 'form'); return [action, targetId || targetLineageId]; };

  row.status = 'published';
  target.state.forms.set('local-draft', { ...row, id: 'local-draft', status: 'draft' });
  assert.deepEqual(await planned(), ['reuse', rootFormId]);
  target.state.forms.delete('local-draft');
  row.status = 'archived';
  assert.deepEqual(await planned(), ['create', row.parent_id]);
  row.status = 'deleted';
  assert.deepEqual(await planned(), ['create', undefined]);
});

test('the shipped bundle "Basisdiagnosen" is valid and matches its definition', async () => {
  const { buildBasisdiagnosenBundle, cardOf, target, cardTarget } = require('../scripts/basisdiagnosen-bundle');
  const raw = require('node:fs').readFileSync(target, 'utf8');
  const shipped = JSON.parse(raw);
  assert.deepEqual(require(cardTarget), cardOf(shipped, raw));
  assert.deepEqual(validateFormBundle(shipped).errors, []);
  assert.deepEqual(shipped.warnings, []);
  assert.deepEqual(shipped, JSON.parse(JSON.stringify(await buildBasisdiagnosenBundle())), 'run: npm run bundle:basisdiagnosen --workspace=api');

  const { normalizeWidgetActions, widgetTakeProblems } = require('core');
  const [{ configuration }] = shipped.content.widgets;
  assert.deepEqual(normalizeWidgetActions(configuration.actions), configuration.actions);
  const form = (id) => shipped.content.forms.find((entry) => entry.id === id).definition;
  assert.deepEqual(widgetTakeProblems(form(configuration.actions.formId), form(configuration.actions.take.formId), configuration.actions.take), []);
});

test('the diagnosis package can be installed without ICD-10-GM and says so', async () => {
  const shipped = require('../../../examples/bundles/basisdiagnosen.json');
  const names = shipped.content.forms.filter((form) => !form.isComposition).map((form) => form.name).sort();
  assert.deepEqual(names, ['Aufnahmediagnose', 'Basisdiagnose', 'Dauerdiagnose', 'Frühere Erkrankung', 'Hauptdiagnose', 'Komplikation', 'Nebendiagnose', 'Verdachtsdiagnose']);
  const { deps } = makeInstance({ name: 'ohne ICD', canonicalBase: 'urn:ohne' });
  const reference = async (dependencies, bundle = shipped) => (await planFormBundleImport(bundle, dependencies)).entries.find((entry) => entry.type === 'terminology-reference');
  const provider = { ...deps.getTerminologyProvider('hapi-terminology'), discover: { getBinding: async () => undefined } };
  const missing = await reference({ ...deps, getTerminologyProvider: () => provider });
  assert.equal(missing.action, 'reference');
  assert.match(missing.message, /Optional.*Terminologien.*hochladen/);
  const without = await reference({ ...deps, getTerminologyProvider: () => undefined });
  assert.equal(without.action, 'reference');
  assert.match(without.message, /Optional.*nicht installiert/);

  // As soon as one field insists on a valid code, the package needs it.
  const strict = JSON.parse(JSON.stringify(shipped));
  const { checksumOf } = require('../dist/services/formBundleService');
  delete strict.content.terminologyReferences[0].optional;
  strict.manifest.items.find((item) => item.type === 'terminology-reference').checksum = checksumOf(strict.content.terminologyReferences[0]);
  assert.equal((await reference({ ...deps, getTerminologyProvider: () => undefined }, strict)).action, 'conflict');
});

test('the Hub mobility starter is reproducible and self-contained', async () => {
  const { buildMobilityBundle, target } = require('../scripts/mobilitaet-bundle');
  const raw = require('node:fs').readFileSync(target, 'utf8');
  assert.doesNotMatch(raw, /vg_/i);
  const shipped = JSON.parse(raw);
  assert.deepEqual(validateFormBundle(shipped).errors, []);
  assert.deepEqual(shipped, JSON.parse(JSON.stringify(await buildMobilityBundle())));
  assert.deepEqual(shipped.warnings, []);
  assert.deepEqual(shipped.content.templates.map(t => t.templateId), ['onehr_mobilitaet.v1']);
  assert.equal(shipped.content.widgets.length, 2);
  assert.equal(shipped.content.storedQueries.length, 2);
  for (const q of shipped.content.storedQueries) {
    assert.match(q.query, /e\/ehr_id\/value = \$ehr_id/);
    assert.match(q.query, /onehr_mobilitaet\.v1/);
  }
});

test('both scripted diary packages are reproducible and carry their own codes, queries and templates', async () => {
  const {buildDiary,diaries} = require('../scripts/diary-bundles');
  for (const slug of Object.keys(diaries)) {
    const bundle = require('../../../examples/bundles/'+slug+'/'+slug+'.json');
    assert.deepEqual(validateFormBundle(bundle).errors,[]);
    assert.deepEqual(bundle,JSON.parse(JSON.stringify(await buildDiary(slug))));
    assert.doesNotMatch(JSON.stringify(bundle),/vg_/i);
    const {templates,storedQueries,terminologies,widgets,forms} = bundle.content;
    assert.equal(terminologies[0].concepts.length,6);
    assert.equal(storedQueries.length,2);
    assert.equal(widgets.length,2);
    const nodeId = templates[0].webTemplate.tree.children.find(c=>c.rmType==='EVALUATION').nodeId;
    for (const q of storedQueries) assert.ok(q.query.includes(nodeId) && q.query.includes('$ehr_id'));
    assert.deepEqual(forms.find(f=>!f.isComposition).definition.formScript.diagnostics,[]);
  }
});

test('all diagnosis sections have the same optional detail bindings without duplicate fields', () => {
  const bundle = require('../../../examples/bundles/basisdiagnosen.json');
  for (const form of bundle.content.forms.filter(f => !f.isComposition)) {
    const groups = form.definition.layout.children.filter(n => n.type === 'container');
    assert.deepEqual(groups.map(g => g.id), ['befund', 'entwicklung', 'fallbezug']);
    assert.ok(groups.every(g => g.collapsible && g.initiallyCollapsed));
    const fields = n => n.binding ? [n] : n.children.flatMap(fields);
    assert.ok(groups.flatMap(fields).every(f => !f.required && !f.defaultValue));
    const entries = fields(form.definition.layout);
    assert.equal(entries.length, 25);
    assert.equal(new Set(entries.map(f => f.id)).size, entries.length);
    assert.equal(new Set(entries.map(f => f.binding.flatPath)).size, entries.length);
    assert.ok(form.definition.formScript.compiled);
  }
});

test('each history bundle ships its own template, terminology, script and matching Hub card', async () => {
  const { build, catalogue, card } = require('../scripts/basis');
  for (const slug of Object.keys(catalogue)) {
    const dir = require('node:path').resolve(__dirname, '../../../examples/bundles', slug);
    const raw = require('node:fs').readFileSync(dir + '/' + slug + '.json', 'utf8');
    const bundle = JSON.parse(raw);
    assert.deepEqual(bundle, JSON.parse(JSON.stringify(await build(slug))), slug);
    assert.deepEqual(require(dir + '/card.json'), card(slug, bundle, raw));
    assert.deepEqual(validateFormBundle(bundle).errors, []);
    assert.deepEqual(bundle.warnings, []);
    const entry = bundle.content.forms.find(f => !f.isComposition).definition;
    assert.equal(entry.sourceTemplates[0].id, 'onehr_' + slug + '.v1');
    assert.ok(entry.formScript.compiled);
    assert.equal(entry.layout.children.filter(n => n.collapsible && n.initiallyCollapsed).length, 2);
    assert.deepEqual(bundle.content.terminologies[0].concepts.map(c => c.code).sort(), Object.keys(catalogue[slug].codes).sort());
  }
});
