const assert = require('node:assert/strict');
const test = require('node:test');
const {
  EhrbaseDataProvider,
  EhrbaseProviderError,
} = require('../dist/services/ehrbaseDataProvider');
const {
  buildCanonicalComposition,
  fromOpenEhrFlatComposition,
  toOpenEhrFlatComposition,
} = require('openehr-engine');

function definition() {
  return {
    id: 'vitals-form',
    name: 'Vitals',
    version: '1.0.0',
    sourceTemplates: [{ alias: 'vitals', id: 'vitals.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
    layout: { type: 'form', children: [] },
    locales: { en: {} },
    bindings: {
      name: { openehr: { flatPath: 'vitals/name', rmType: 'DV_TEXT' } },
      weight: { openehr: { flatPath: 'vitals/weight', rmType: 'DV_QUANTITY' } },
      status: { openehr: { flatPath: 'vitals/status', rmType: 'DV_CODED_TEXT' } },
      active: { openehr: { flatPath: 'vitals/active', rmType: 'DV_BOOLEAN' } },
    },
  };
}

const remote = require('../dist/services/ehrbaseService');
const VITALS_TREE = {
  id: 'vitals', name: 'vitals', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.report.v1', min: 1, max: 1,
  children: [{
    id: 'name', name: 'Name', rmType: 'DV_TEXT', nodeId: 'at0002', min: 0, max: 1,
    aqlPath: '/content[openEHR-EHR-EVALUATION.x.v1]/data[at0001]/items[at0002]/value',
  }],
};
// What the canonical format says about a document, next to its content.
const stored = (flat, uid, options) => (options?.params?.format === 'FLAT' ? flat
  : { uid: { value: uid }, archetype_details: { template_id: { value: 'vitals.v1' } }, composer: { name: 'bob' } });
const withVitalsTemplate = (t) => t.mock.method(remote, 'getRemoteWebTemplate', async () => ({ templateId: 'vitals.v1', tree: VITALS_TREE }));

test('uses the transport-independent openEHR mapping implementation', () => {
  const values = { name: 'Ada', weight: { magnitude: 63, unit: 'kg' }, status: 'ok', active: true };
  const flat = toOpenEhrFlatComposition(definition(), values, { composerName: 'alice', time: '2026-01-01T00:00:00.000Z' });
  assert.equal(flat['vitals/name'], 'Ada');
  assert.equal(flat['vitals/weight|magnitude'], 63);
  assert.equal(flat['vitals/weight|unit'], 'kg');
  assert.equal(flat['vitals/status|code'], 'ok');
  assert.equal(flat['vitals/active'], true);
  assert.equal(flat['ctx/composer_name'], 'alice');
  assert.equal(flat['ctx/template_id'], 'vitals.v1');

  assert.deepEqual(fromOpenEhrFlatComposition(definition(), flat), values);
});

test('edit loads the template composition and creates a new version with PUT', async (t) => {
  withVitalsTemplate(t);
  const calls = [];
  const versionOne = '11111111-1111-1111-1111-111111111111::vitals.v1::1';
  const versionTwo = '11111111-1111-1111-1111-111111111111::vitals.v1::2';
  const http = {
    async get(url, options) {
      calls.push({ method: 'GET', url, options });
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: 'ehr-1' } } };
      return { data: stored([{ 'vitals/name': 'Ada' }], versionOne, options) };
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      if (url.endsWith('/query/aql')) return { data: { rows: [[versionOne]] } };
      throw new Error(`unexpected POST ${url}`);
    },
    async put(url, body, options) {
      calls.push({ method: 'PUT', url, body, options });
      return { data: {}, headers: { location: `/ehr/ehr-1/composition/${versionTwo}` } };
    },
  };
  const provider = new EhrbaseDataProvider({
    http,
    config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' },
  });
  const input = { context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'edit' }, form: { id: 'form-1', version: '1.0.0', definition: definition() } };
  const loaded = await provider.load(input);
  assert.equal(loaded.values.name, 'Ada');
  assert.equal(loaded.reference, versionOne);
  assert.match(calls[1].url, /\/query\/aql$/);
  assert.match(calls[1].body.q, /vitals\.v1/);

  const submitted = await provider.submit({ ...input, reference: loaded.reference, values: { name: 'Grace' } });
  const update = calls.find((call) => call.method === 'PUT');
  assert.equal(submitted.reference, `/ehr/ehr-1/composition/${versionTwo}`);
  assert.match(update.url, /\/composition\/11111111-1111-1111-1111-111111111111$/);
  assert.equal(update.options.headers['If-Match'], versionOne);
  assert.equal(update.options.params.templateId, 'vitals.v1');
  assert.equal(update.body['vitals/name'], 'Grace');
  assert.equal(calls.filter((call) => call.method === 'POST' && /\/composition$/.test(call.url)).length, 0);
});

test('edit resolves a missing reference before updating and never creates a composition', async (t) => {
  withVitalsTemplate(t);
  const calls = [];
  const versionUid = '22222222-2222-2222-2222-222222222222::vitals.v1::3';
  const http = {
    async get(url, options) {
      calls.push({ method: 'GET', url, options });
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: 'ehr-1' } } };
      if (url.includes('/composition/')) return { data: stored({ 'vitals/name': 'Ada' }, versionUid, options) };
      throw new Error(`unexpected GET ${url}`);
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      if (url.endsWith('/query/aql')) return { data: { rows: [[versionUid]] } };
      throw new Error(`unexpected POST ${url}`);
    },
    async put(url, body, options) {
      calls.push({ method: 'PUT', url, body, options });
      return { data: {}, headers: { location: `/ehr/ehr-1/composition/${versionUid.replace(/::3$/, '::4')}` } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });

  await provider.submit({
    context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'edit' },
    form: { id: 'form-1', version: '1.0.0', definition: definition() },
    values: { name: 'Grace' },
  });

  assert.equal(calls.filter((call) => call.method === 'POST' && /\/query\/aql$/.test(call.url)).length, 1);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1);
  assert.equal(calls.filter((call) => call.method === 'POST' && /\/composition$/.test(call.url)).length, 0);
});

test('edit turns a stale version into a conflict instead of creating a second composition', async (t) => {
  withVitalsTemplate(t);
  const calls = [];
  const versionUid = '33333333-3333-3333-3333-333333333333::vitals.v1::1';
  const http = {
    async get(url, options) {
      calls.push({ method: 'GET', url });
      return { data: url.includes('/composition/') ? stored({ 'vitals/name': 'Ada' }, versionUid, options) : { ehr_id: { value: 'ehr-1' } } };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      if (url.endsWith('/query/aql')) return { data: { rows: [[versionUid]] } };
      throw new Error(`unexpected POST ${url}`);
    },
    async put(url) {
      calls.push({ method: 'PUT', url });
      const error = new Error('stale composition');
      error.response = { status: 412 };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });

  await assert.rejects(
    provider.submit({ context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'edit' }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, values: { name: 'Grace' } }),
    (error) => error instanceof EhrbaseProviderError && error.code === 'COMPOSITION_VERSION_CONFLICT' && error.status === 409,
  );
  assert.equal(calls.filter((call) => call.method === 'POST' && /\/composition$/.test(call.url)).length, 0);
});

test('create and prefill submit new compositions even when given an old reference', async t => {
  const logged = [];
  for (const level of ['debug', 'info', 'log', 'warn', 'error']) {
    t.mock.method(console, level, (...args) => logged.push(JSON.stringify(args)));
  }
  for (const mode of ['create', 'prefill']) {
    const calls = [];
    const http = {
      async get(url) {
        calls.push({ method: 'GET', url });
        return { data: { ehr_id: { value: 'ehr-1' } } };
      },
      async post(url, body, options) {
        calls.push({ method: 'POST', url, body, options });
        return { data: {}, headers: { location: '/ehr/ehr-1/composition/new-version' } };
      },
      async put() {
        throw new Error('PUT must not be used outside edit mode');
      },
    };
    const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });

    await provider.submit({ context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, reference: '44444444-4444-4444-4444-444444444444::vitals.v1::1', values: { name: 'Grace' } });
    assert.equal(calls.filter((call) => call.method === 'POST' && /\/composition$/.test(call.url)).length, 1, `${mode} creates a composition`);
  }
  assert.ok(logged.some(line => line.includes('Composition accepted')));
  assert.doesNotMatch(logged.join(' '), /Grace|patient-1|ehr-1|new-version|alice/);
});

test('submit reuses a session\'s own draft reference in create mode when continuesDraft is set', async () => {
  const calls = [];
  const versionOne = '66666666-6666-6666-6666-666666666666::vitals.v1::1';
  const versionTwo = '66666666-6666-6666-6666-666666666666::vitals.v1::2';
  const http = {
    async get(url) {
      calls.push({ method: 'GET', url });
      return { data: { ehr_id: { value: 'ehr-1' } } };
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      throw new Error('unexpected POST - final submit should update the drafted composition, not create a new one');
    },
    async put(url, body, options) {
      calls.push({ method: 'PUT', url, body, options });
      return { data: {}, headers: { location: `/ehr/ehr-1/composition/${versionTwo}` } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });

  const submitted = await provider.submit({
    context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'create' },
    form: { id: 'form-1', version: '1.0.0', definition: definition() },
    values: { name: 'Grace' },
    reference: `/ehr/ehr-1/composition/${versionOne}`,
    continuesDraft: true,
  });
  assert.equal(submitted.reference, `/ehr/ehr-1/composition/${versionTwo}`);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1);
});

test('view mode cannot submit a composition', async () => {
  const provider = new EhrbaseDataProvider();
  await assert.rejects(
    provider.submit({ context: { patientId: 'patient-1', userId: 'alice', mode: 'view' }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, values: {} }),
    (error) => error instanceof EhrbaseProviderError && error.code === 'FORM_MODE_READ_ONLY' && error.status === 403,
  );
});

test('prefers the trusted patient-registry EHR ID over subject lookup', async () => {
  const calls = [];
  const http = {
    async get(url, options) {
      calls.push({ method: 'GET', url, options });
      return { data: [] };
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      return { data: { rows: [] } };
    },
  };
  const provider = new EhrbaseDataProvider({
    http,
    config: {
      ehrbaseUrl: 'http://ehrbase/rest/openehr/v1',
      ehrbaseUser: 'admin',
      ehrbasePass: 'secret',
      authMode: 'basic',
      defaultEhrId: 'wrong-default-ehr',
    },
  });

  const loaded = await provider.load({
    context: {
      patientId: 'asdas',
      patientNamespace: 'default',
      ehrId: '3bfb00d8-62f0-4fd5-abbc-a37c9cd4fc5a',
      userId: 'alice',
      mode: 'edit',
    },
    form: { id: 'form-1', version: '1.0.0', definition: definition() },
  });

  assert.equal(loaded.metadata.ehrId, '3bfb00d8-62f0-4fd5-abbc-a37c9cd4fc5a');
  assert.match(calls[0].url, /\/query\/aql$/);
  assert.match(calls[0].body.q, /3bfb00d8-62f0-4fd5-abbc-a37c9cd4fc5a/);
});

test('referenceFrom prefers the etag header (full versioned uid) over location (base uid only)', async () => {
  const calls = [];
  const versionUid = '77777777-7777-7777-7777-777777777777::vitals.v1::1';
  const http = {
    async get(url) {
      calls.push({ method: 'GET', url });
      return { data: { ehr_id: { value: 'ehr-1' } } };
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      // EHRbase's real Location header only ever carries the base
      // (unversioned) uid on this CDR - confirmed live. etag carries the
      // full `{uid}::{system}::{version}` form, quoted.
      return { data: {}, headers: { location: '/ehr/ehr-1/composition/77777777-7777-7777-7777-777777777777', etag: `"${versionUid}"` } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });
  const result = await provider.submit({ context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'create' }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, values: { name: 'Ada' } });
  assert.equal(result.reference, versionUid);
});

test('commitWithLifecycle attempts the audit headers, verifies via readback, and reports confirmation honestly', async () => {
  const calls = [];
  const versionUid = '88888888-8888-8888-8888-888888888888::vitals.v1::1';
  const http = {
    async get(url) {
      calls.push({ method: 'GET', url });
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: 'ehr-1' } } };
      // Readback of the committed version - this CDR (confirmed live)
      // silently ignores the requested lifecycle_state/change_type and
      // always reports its own defaults.
      if (url.includes('/versioned_composition/')) {
        return { data: { lifecycle_state: { value: 'complete' }, commit_audit: { change_type: { value: 'creation' } } } };
      }
      throw new Error(`unexpected GET ${url}`);
    },
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      return { data: {}, headers: { etag: `"${versionUid}"` } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });
  const input = { context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'create' }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, values: { name: 'Ada' }, desiredLifecycleState: 'incomplete' };

  const first = await provider.commitWithLifecycle(input);
  assert.equal(first.lifecycleState, 'incomplete');
  assert.equal(first.lifecycleConfirmed, false, 'the CDR did not actually apply incomplete, so this must be false, not assumed true');
  const postCall = calls.find((call) => call.method === 'POST');
  assert.ok(postCall.options.headers['openEHR-AUDIT_DETAILS'], 'the real mechanism is attempted, not skipped, on the first call');
  assert.ok(postCall.options.headers['openEHR-VERSION']);
  const readbackCallsAfterFirst = calls.filter((call) => call.method === 'GET' && call.url.includes('/versioned_composition/')).length;
  assert.equal(readbackCallsAfterFirst, 1);

  // A second commit on the SAME connection should skip both the header
  // attempt and the pointless readback round-trip - the capability is now
  // known to be unsupported here.
  const second = await provider.commitWithLifecycle(input);
  assert.equal(second.lifecycleConfirmed, false);
  const postCalls = calls.filter((call) => call.method === 'POST');
  assert.equal(postCalls[1].options.headers['openEHR-AUDIT_DETAILS'], undefined, 'a connection known to ignore the headers should not keep re-attempting them');
  const readbackCallsAfterSecond = calls.filter((call) => call.method === 'GET' && call.url.includes('/versioned_composition/')).length;
  assert.equal(readbackCallsAfterSecond, 1, 'no additional readback once the capability is cached as unsupported');
});

test('withdraw logically deletes via DELETE and never touches other HTTP verbs', async () => {
  const calls = [];
  const versionUid = '99999999-9999-9999-9999-999999999999::vitals.v1::1';
  const nextVersionUid = '99999999-9999-9999-9999-999999999999::vitals.v1::2';
  const http = {
    async get(url) {
      calls.push({ method: 'GET', url });
      return { data: { ehr_id: { value: 'ehr-1' } } };
    },
    async delete(url, options) {
      calls.push({ method: 'DELETE', url, options });
      // Confirmed live against the real sandbox: this CDR's DELETE response
      // headers (etag AND location) echo back the version that was just
      // withdrawn, not the new "deleted" tombstone - the opposite of
      // POST/PUT. The mock reproduces that misleading-but-real behavior;
      // the assertion below checks the code does NOT trust it.
      return { data: {}, status: 204, headers: { etag: `"${versionUid}"`, location: `/ehr/ehr-1/composition/${versionUid}` } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });

  const result = await provider.withdraw({
    context: { patientId: 'patient-1', patientNamespace: 'demo', userId: 'alice', mode: 'edit' },
    reference: versionUid,
    reason: 'Falscher Patient dokumentiert',
  });
  assert.equal(result.versionUid, nextVersionUid, 'must increment the version number itself, never trust the misleading DELETE response headers on this CDR');
  const del = calls.find((call) => call.method === 'DELETE');
  assert.match(del.url, new RegExp(`/composition/${encodeURIComponent(versionUid)}$`));
  assert.ok(del.options.headers['openEHR-AUDIT_DETAILS']);
});

// EHRbase answers 409 here, other servers 412.
for (const status of [409, 412]) test(`withdraw turns a ${status} into the same conflict error as a normal update`, async () => {
  const http = {
    async get() { return { data: { ehr_id: { value: 'ehr-1' } } }; },
    async delete() {
      const error = new Error('stale composition');
      error.response = { status };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });
  await assert.rejects(
    provider.withdraw({ context: { patientId: 'patient-1', userId: 'alice', mode: 'edit' }, reference: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa::vitals.v1::1' }),
    (error) => error instanceof EhrbaseProviderError && error.code === 'COMPOSITION_VERSION_CONFLICT' && error.status === 409,
  );
});

// An earlier save arrived without an answer, so the ID of the session is taken.
// EHRbase 2.30.0 says so with 412, 2.38.0 with 409.
for (const status of [409, 412]) test(`a document that is already stored is recognised when the CDR answers ${status}`, async (t) => {
  withVitalsTemplate(t);
  const sessionId = '77777777-7777-4777-8777-777777777777';
  const save = async (name, version) => {
    const versionUid = `${sessionId}::cdr.example::${version}`;
    const writes = [];
    const http = {
      async get(url, options) {
        if (!url.includes('/composition/')) return { data: { ehr_id: { value: 'ehr-1' }, system_id: { value: 'cdr.example' } } };
        const document = buildCanonicalComposition(definition(), { name: 'Ada' }, VITALS_TREE, { composerName: 'alice', time: '2026-03-01T10:15:00Z' });
        return { data: options?.params?.format === 'FLAT' ? { 'vitals/name': 'Ada' } : { ...document, uid: { value: versionUid } } };
      },
      async post(url, body) {
        writes.push(['POST', body['vitals/_uid']]);
        const error = new Error('already exists');
        error.response = { status, data: { message: `Provided Id ${sessionId}::cdr.example::1 already exists` } };
        throw error;
      },
      async put(url, body, options) {
        writes.push(['PUT', options.headers['If-Match']]);
        return { data: {}, headers: { etag: `"${sessionId}::cdr.example::2"` } };
      },
    };
    const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://cdr.example/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
    const result = await provider.submit({ context: { ehrId: 'ehr-1', userId: 'alice', mode: 'create', sessionId }, form: { id: 'form-1', version: '1.0.0', definition: definition() }, values: { name } })
      .catch((error) => ({ refused: [error.code, error.status] }));
    return { writes, result: result.refused ?? result.reference };
  };
  const first = `${sessionId}::cdr.example::1`;
  // The same values: it is saved already.
  assert.deepEqual(await save('Ada', 1), { writes: [['POST', first]], result: first });
  // Changed since: the next version of the same document, never a second one.
  assert.deepEqual(await save('Grace', 1), { writes: [['POST', first], ['PUT', first]], result: `${sessionId}::cdr.example::2` });
  // Changed by someone else as well: nothing is overwritten.
  assert.deepEqual(await save('Grace', 2), { writes: [['POST', first]], result: ['COMPOSITION_VERSION_CONFLICT', 409] });
});

test('does not silently submit a known patient to the configured default EHR', async () => {
  const provider = new EhrbaseDataProvider({
    http: {
      async get() {
        const error = new Error('not found');
        error.response = { status: 404 };
        throw error;
      },
      async post() {
        throw new Error('not used');
      },
    },
    config: {
      ehrbaseUrl: 'http://ehrbase/rest/openehr/v1',
      ehrbaseUser: 'admin',
      ehrbasePass: 'secret',
      authMode: 'basic',
      defaultEhrId: 'default-ehr',
    },
  });

  await assert.rejects(
    provider.load({
      context: { patientId: 'missing-patient', userId: 'alice' },
      form: { id: 'form-1', version: '1.0.0', definition: definition() },
    }),
    (error) => error instanceof EhrbaseProviderError && error.code === 'PATIENT_EHR_NOT_FOUND',
  );
});

// Epic 3 - Version History. Shapes below are exactly what the real sandbox
// EHRbase returned live for these two endpoints (snake_case canonical RM
// JSON, despite the OpenAPI schema documenting camelCase) - not invented.
test('getVersionHistory maps the real revision_history shape, oldest CDR default tagging preserved as-is', async () => {
  const ehrId = 'ehr-1';
  const baseUid = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const sys = 'system-1';
  const http = {
    async get(url) {
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: ehrId } } };
      if (url.endsWith('/revision_history')) {
        return {
          data: {
            _type: 'REVISION_HISTORY',
            items: [
              {
                _type: 'REVISION_HISTORY_ITEM',
                version_id: { _type: 'OBJECT_VERSION_ID', value: `${baseUid}::${sys}::1` },
                audits: [{ _type: 'AUDIT_DETAILS', system_id: sys, time_committed: { value: '2026-08-25T18:49:48Z' }, change_type: { value: 'creation', defining_code: { code_string: '249' } }, description: { _type: 'DV_TEXT' }, committer: { _type: 'PARTY_IDENTIFIED', name: 'EHRbase Internal tech-account' } }],
              },
              {
                _type: 'REVISION_HISTORY_ITEM',
                version_id: { _type: 'OBJECT_VERSION_ID', value: `${baseUid}::${sys}::2` },
                audits: [{ _type: 'AUDIT_DETAILS', system_id: sys, time_committed: { value: '2026-08-25T18:50:12Z' }, change_type: { value: 'modification', defining_code: { code_string: '251' } }, committer: { _type: 'PARTY_IDENTIFIED', name: 'EHRbase Internal tech-account' } }],
              },
            ],
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  const versions = await provider.getVersionHistory({ patientId: 'p1', ehrId, userId: 'alice', mode: 'view' }, baseUid);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].versionUid, `${baseUid}::${sys}::1`);
  assert.equal(versions[0].versionNumber, 1);
  assert.equal(versions[0].changeType, 'creation');
  assert.equal(versions[0].changeTypeConfirmed, true);
  assert.equal(versions[0].committer.name, 'EHRbase Internal tech-account');
  // Not present on this endpoint at all (confirmed live) - never guessed.
  assert.equal(versions[0].lifecycleState, 'unknown');
  assert.equal(versions[0].lifecycleConfirmed, false);
  assert.equal(versions[1].changeType, 'modification');
});

test('getVersionHistory returns an empty list, not an error, when the CDR has nothing for this composition', async () => {
  const http = {
    async get(url) {
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: 'ehr-1' } } };
      const error = new Error('not found');
      error.response = { status: 404 };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  const versions = await provider.getVersionHistory({ patientId: 'p1', ehrId: 'ehr-1', userId: 'alice', mode: 'view' }, 'missing-uid');
  assert.deepEqual(versions, []);
});

test('getVersionContent combines the canonical audit endpoint and the FLAT content endpoint, keeping composer and committer distinct', async () => {
  const ehrId = 'ehr-1';
  const baseUid = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const sys = 'system-1';
  const versionUid = `${baseUid}::${sys}::4`;
  const calls = [];
  const http = {
    async get(url, options) {
      calls.push(url);
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: ehrId } } };
      if (url.includes('/versioned_composition/')) {
        return {
          data: {
            uid: { value: versionUid },
            lifecycle_state: { value: 'complete', defining_code: { code_string: '532' } },
            commit_audit: {
              time_committed: { value: '2026-08-25T18:52:00Z' },
              change_type: { value: 'amendment', defining_code: { code_string: '250' } },
              description: { value: 'Falsches Körpergewicht korrigiert' },
              committer: { _type: 'PARTY_IDENTIFIED', name: 'M. Meyer' },
            },
            contribution: { id: { value: 'contribution-xyz' } },
            preceding_version_uid: { value: `${baseUid}::${sys}::3` },
            data: { composer: { _type: 'PARTY_IDENTIFIED', name: 'Dr. Schmidt' } },
          },
        };
      }
      if (url.includes('/composition/') && decodeURIComponent(url).endsWith(`/composition/${versionUid}`)) {
        assert.equal(options.params.format, 'FLAT');
        return { data: { 'vitals/weight|magnitude': 78, 'vitals/weight|unit': 'kg' } };
      }
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  const result = await provider.getVersionContent({ patientId: 'p1', ehrId, userId: 'alice', mode: 'view' }, versionUid);
  assert.equal(result.version.lifecycleState, 'complete');
  assert.equal(result.version.changeType, 'amendment');
  assert.equal(result.version.committer.name, 'M. Meyer');
  assert.equal(result.version.composer.name, 'Dr. Schmidt');
  assert.notEqual(result.version.committer.name, result.version.composer.name);
  assert.equal(result.version.contributionUid, 'contribution-xyz');
  assert.equal(result.version.precedingVersionUid, `${baseUid}::${sys}::3`);
  assert.equal(result.flat['vitals/weight|magnitude'], 78);
});

test('getVersionContent returns undefined, not an error, for a version that no longer resolves', async () => {
  const http = {
    async get(url) {
      if (url.endsWith('/ehr')) return { data: { ehr_id: { value: 'ehr-1' } } };
      const error = new Error('not found');
      error.response = { status: 404 };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  const result = await provider.getVersionContent({ patientId: 'p1', ehrId: 'ehr-1', userId: 'alice', mode: 'view' }, 'missing::sys::1');
  assert.equal(result, undefined);
});

test('commitContribution posts one Contribution for multiple operations and correlates results back by real identity, not array order', async () => {
  const sys = 'ehrbase-live';
  const compA = '11111111-1111-1111-1111-111111111111';
  const compB = '22222222-2222-2222-2222-222222222222';
  const calls = [];
  const http = {
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body, options });
      if (url.endsWith('/contribution')) {
        // Confirmed live behaviour: bare 204, no body - contributionUid only
        // comes back via etag.
        return { data: '', status: 204, headers: { etag: '"contribution-uid-1"' } };
      }
      throw new Error(`unexpected POST ${url}`);
    },
    async get(url) {
      calls.push({ method: 'GET', url });
      if (url.endsWith('/contribution/contribution-uid-1')) {
        return {
          data: {
            uid: { value: 'contribution-uid-1' },
            // Deliberately NOT in operation order, to prove correlation
            // doesn't just trust array position for modification/amendment.
            versions: [
              { id: { value: `${compB}::${sys}::4` } },
              { id: { value: `${compA}::${sys}::1` } },
            ],
            audit: { time_committed: { value: '2026-08-26T10:00:00Z' }, committer: { name: 'Dr. Müller' }, description: { value: 'Stationäre Entlassung' } },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });

  const result = await provider.commitContribution({
    context: { ehrId: 'ehr-1', userId: 'Dr. Müller', mode: 'edit' },
    transactionDescription: 'Stationäre Entlassung',
    operations: [
      { operationIndex: 0, data: { _type: 'COMPOSITION', name: { value: 'New Composition' } }, desiredChangeType: 'creation' },
      { operationIndex: 1, data: { _type: 'COMPOSITION', name: { value: 'Modified Composition' } }, precedingVersionUid: `${compB}::${sys}::3`, desiredChangeType: 'amendment', changeDescription: 'Updated dose' },
    ],
  });

  assert.equal(result.contributionUid, 'contribution-uid-1');
  // Operation 1 (amendment) must match compB by real identity, not position.
  assert.deepEqual(result.versions.find((v) => v.operationIndex === 1), { operationIndex: 1, versionUid: `${compB}::${sys}::4` });
  // Operation 0 (pure creation) has no prior identity - gets whatever's left.
  assert.deepEqual(result.versions.find((v) => v.operationIndex === 0), { operationIndex: 0, versionUid: `${compA}::${sys}::1` });

  const postCall = calls.find((call) => call.method === 'POST');
  assert.equal(postCall.body.versions.length, 2);
  assert.equal(postCall.body.versions[0].commit_audit.change_type.value, 'creation');
  assert.equal(postCall.body.versions[1].commit_audit.change_type.value, 'amendment');
  assert.equal(postCall.body.versions[1].preceding_version_uid.value, `${compB}::${sys}::3`);
  assert.equal(postCall.body.versions[1].commit_audit.description.value, 'Updated dose');
  assert.equal(postCall.body.audit.description.value, 'Stationäre Entlassung');
  assert.equal(postCall.body.audit.committer._type, 'PARTY_IDENTIFIED');
  // Mixed creation+amendment operations -> overall transaction change_type
  // is reported as 'modification', not a bare 'creation'.
  assert.equal(postCall.body.audit.change_type.value, 'modification');
});

// 412: an outdated version. A document that is already stored: 412 from EHRbase 2.30.0, 409 from 2.38.0.
for (const status of [409, 412]) test(`commitContribution turns a refused version (${status}) into a structured error, never a partial commit`, async () => {
  const http = {
    async post(url) {
      if (url.endsWith('/contribution')) {
        const error = new Error('refused');
        error.response = { status };
        throw error;
      }
      throw new Error(`unexpected POST ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.commitContribution({
      context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' },
      operations: [{ operationIndex: 0, data: {}, precedingVersionUid: 'x::sys::1', desiredChangeType: 'modification' }],
    }),
    (error) => {
      assert.ok(error instanceof EhrbaseProviderError);
      assert.equal(error.code, 'CONTRIBUTION_VERSION_CONFLICT');
      assert.equal(error.status, 409);
      return true;
    },
  );
});

test('postContribution performs only the Contribution POST and returns the confirmed UID without an implicit readback GET', async () => {
  const calls = [];
  const http = {
    async post(url, body, options) {
      calls.push({ method: 'POST', url, body });
      assert.equal(options.headers.Prefer, 'return=representation');
      return { data: '', status: 204, headers: { etag: '"contribution-uid-post-1"' } };
    },
    async get(url) {
      calls.push({ method: 'GET', url });
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });

  const result = await provider.postContribution({
    context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' },
    operations: [{ operationIndex: 0, data: { _type: 'COMPOSITION' }, desiredChangeType: 'creation' }],
  });

  assert.equal(result.contributionUid, 'contribution-uid-post-1');
  assert.deepEqual(calls.map((call) => call.method), ['POST'], 'the POST step must never be followed by an implicit readback GET');
});

test('postContribution reports a missing Contribution UID after an accepted POST without guessing or reading back', async () => {
  const calls = [];
  const http = {
    async post(url) {
      calls.push({ method: 'POST', url });
      return { data: '', status: 204, headers: {} };
    },
    async get(url) {
      calls.push({ method: 'GET', url });
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.postContribution({
      context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' },
      operations: [{ operationIndex: 0, data: { _type: 'COMPOSITION' }, desiredChangeType: 'creation' }],
    }),
    (error) => {
      assert.equal(error.code, 'CONTRIBUTION_UID_MISSING');
      return true;
    },
  );
  assert.deepEqual(calls.map((call) => call.method), ['POST'], 'a missing UID must not trigger an implicit readback GET');
});

test('postContribution reports 5xx, gateway errors and timeouts as CONTRIBUTION_OUTCOME_UNKNOWN, never as a proven rejection', async () => {
  const config = { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' };
  for (const status of [500, 502, 504]) {
    const http = {
      async post() {
        const error = new Error(`upstream ${status}`);
        error.response = { status };
        throw error;
      },
    };
    const provider = new EhrbaseDataProvider({ http, config });
    await assert.rejects(
      provider.postContribution({ context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' }, operations: [{ operationIndex: 0, data: {}, desiredChangeType: 'creation' }] }),
      (error) => {
        assert.equal(error.code, 'CONTRIBUTION_OUTCOME_UNKNOWN', `status ${status} must not be reported as a proven rejection`);
        assert.equal(error.status, status);
        return true;
      },
    );
  }

  // No response at all (timeout / connection loss): the CDR may still have
  // committed, so this is unknown too - matching the transport-error contract.
  const timeoutHttp = {
    async post() {
      const error = new Error('timeout of 10000ms exceeded');
      error.code = 'ECONNABORTED';
      throw error;
    },
  };
  const timeoutProvider = new EhrbaseDataProvider({ http: timeoutHttp, config });
  await assert.rejects(
    timeoutProvider.postContribution({ context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' }, operations: [{ operationIndex: 0, data: {}, desiredChangeType: 'creation' }] }),
    (error) => {
      assert.equal(error.code, 'CONTRIBUTION_OUTCOME_UNKNOWN');
      assert.equal(error.status, 502);
      return true;
    },
  );
});

test('postContribution still reports a demonstrable 4xx rejection as a request failure', async () => {
  const http = {
    async post() {
      const error = new Error('Unprocessable Entity');
      error.response = { status: 422, data: { message: 'Invalid composition' } };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.postContribution({ context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' }, operations: [{ operationIndex: 0, data: {}, desiredChangeType: 'creation' }] }),
    (error) => {
      assert.equal(error.code, 'EHRBASE_REQUEST_FAILED');
      assert.equal(error.status, 422);
      return true;
    },
  );
});

test('readBackContribution correlates an already accepted Contribution\'s versions to operations, separately from the POST', async () => {
  const sys = 'ehrbase-live';
  const compA = '11111111-1111-1111-1111-111111111111';
  const compB = '22222222-2222-2222-2222-222222222222';
  let posted = false;
  const http = {
    async post() {
      posted = true;
      throw new Error('readback must not post');
    },
    async get(url) {
      if (url.endsWith('/contribution/contribution-uid-rb')) {
        return {
          data: {
            uid: { value: 'contribution-uid-rb' },
            versions: [
              { id: { value: `${compB}::${sys}::4` } },
              { id: { value: `${compA}::${sys}::1` } },
            ],
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });

  const result = await provider.readBackContribution({
    context: { ehrId: 'ehr-1', userId: 'Dr. Müller', mode: 'edit' },
    operations: [
      { operationIndex: 0, data: {}, desiredChangeType: 'creation' },
      { operationIndex: 1, data: {}, precedingVersionUid: `${compB}::${sys}::3`, desiredChangeType: 'amendment' },
    ],
  }, 'contribution-uid-rb', 'ehr-1');

  assert.equal(result.contributionUid, 'contribution-uid-rb');
  assert.deepEqual(result.versions.find((v) => v.operationIndex === 1), { operationIndex: 1, versionUid: `${compB}::${sys}::4` });
  assert.deepEqual(result.versions.find((v) => v.operationIndex === 0), { operationIndex: 0, versionUid: `${compA}::${sys}::1` });
  assert.equal(posted, false);
});

test('readBackContribution reports a readback failure after an accepted POST separately, keeping the Contribution UID', async () => {
  const http = {
    async get() {
      const error = new Error('upstream 500');
      error.response = { status: 500 };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.readBackContribution({
      context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' },
      operations: [{ operationIndex: 0, data: {}, desiredChangeType: 'creation' }],
    }, 'contribution-uid-accepted', 'ehr-1'),
    (error) => {
      assert.equal(error.code, 'CONTRIBUTION_READBACK_FAILED');
      assert.equal(error.status, 500);
      assert.match(error.message, /contribution-uid-accepted/);
      return true;
    },
  );
});

test('commitContribution rejects an empty operation list before making any request', async () => {
  const http = { async post() { throw new Error('should not be called'); } };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.commitContribution({ context: { ehrId: 'ehr-1', userId: 'alice', mode: 'edit' }, operations: [] }),
    (error) => { assert.equal(error.code, 'CONTRIBUTION_EMPTY'); return true; },
  );
});

test('getContribution maps a Contribution\'s versions and audit for the Contribution Detail view', async () => {
  const sys = 'ehrbase-live';
  const http = {
    async get(url) {
      if (url.endsWith('/contribution/contribution-uid-2')) {
        return {
          data: {
            uid: { value: 'contribution-uid-2' },
            versions: [{ id: { value: `abc::${sys}::1` } }, { id: { value: `def::${sys}::7` } }],
            audit: { time_committed: { value: '2026-08-26T10:32:00Z' }, committer: { name: 'Dr. Müller' }, description: { value: 'Stationäre Entlassung' } },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  const details = await provider.getContribution({ ehrId: 'ehr-1', userId: 'alice', mode: 'view' }, 'contribution-uid-2');
  assert.equal(details.contributionUid, 'contribution-uid-2');
  assert.equal(details.committer.name, 'Dr. Müller');
  assert.equal(details.description, 'Stationäre Entlassung');
  assert.deepEqual(details.versions, [
    { versionUid: `abc::${sys}::1`, compositionUid: 'abc' },
    { versionUid: `def::${sys}::7`, compositionUid: 'def' },
  ]);
});

test('getContribution turns a 404 into a clear not-found error', async () => {
  const http = {
    async get() {
      const error = new Error('not found');
      error.response = { status: 404 };
      throw error;
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic' } });
  await assert.rejects(
    provider.getContribution({ ehrId: 'ehr-1', userId: 'alice', mode: 'view' }, 'missing'),
    (error) => { assert.equal(error.code, 'CONTRIBUTION_NOT_FOUND'); return true; },
  );
});

test('multiple creations follow their own version audits even when the CDR reverses the order', async () => {
  const versions = ['b::sys::1', 'a::sys::1'];
  const context = { ehrId: 'ehr-1', mode: 'create', userId: 'user' };
  const operations = ['alpha', 'beta'].map((correlationId, operationIndex) => ({
    operationIndex, correlationId, desiredChangeType: 'creation', data: {}, changeDescription: 'reason',
  }));
  let posted;
  const http = {
    async post(url, body) {
      posted = body.versions;
      return { data: '', status: 204, headers: { etag: '"contribution-1"' } };
    },
    async get(url) {
      if (url.endsWith('/contribution/contribution-1')) return { data: {
        uid: { value: 'contribution-1' }, versions: versions.map(value => ({ id: { value } })),
      } };
      const uid = decodeURIComponent(url.split('/').pop());
      return { data: { uid: { value: uid }, contribution: { id: { value: 'contribution-1' } },
        commit_audit: posted[uid === 'a::sys::1' ? 0 : 1].commit_audit } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://mock/rest/openehr/v1', authMode: 'none' } });
  const result = await provider.commitContribution({ context, operations });
  assert.equal(posted[0].commit_audit.description.value, 'reason [OnEHR:alpha]');
  assert.deepEqual(result.versions, [
    { operationIndex: 0, versionUid: 'a::sys::1' }, { operationIndex: 1, versionUid: 'b::sys::1' },
  ]);
  const checkFailure = ops => assert.rejects(provider.readBackContribution({ context, operations: ops }, 'contribution-1', 'ehr-1'),
    { code: 'CONTRIBUTION_CORRELATION_FAILED' });
  delete posted[0].commit_audit.description;
  await checkFailure(operations);
  posted[0].commit_audit.description = posted[1].commit_audit.description;
  await checkFailure(operations);
  await checkFailure([{ ...operations[0], precedingVersionUid: 'missing::sys::1' }, operations[1]]);
});

test('new documents stored under our own ID are told apart by it, without a note in their audit', async () => {
  const [a, b] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const context = { ehrId: 'ehr-1', mode: 'create', userId: 'user' };
  const operations = [
    { operationIndex: 0, correlationId: 'alpha', documentId: a, desiredChangeType: 'creation', data: {} },
    { operationIndex: 1, correlationId: 'beta', precedingVersionUid: 'known::sys::1', desiredChangeType: 'modification', data: {} },
    { operationIndex: 2, correlationId: 'gamma', documentId: b, desiredChangeType: 'creation', data: {} },
  ];
  let posted;
  const requests = [];
  const http = {
    async post(_url, body) { posted = body.versions; return { data: '', status: 204, headers: { etag: '"contribution-1"' } }; },
    async get(url) {
      requests.push(url.split('/v1')[1]);
      if (url.endsWith('/ehr/ehr-1')) return { data: { system_id: { value: 'sys' } } };
      return { data: { uid: { value: 'contribution-1' }, versions: [`${b}::sys::1`, 'known::sys::2', `${a}::sys::1`].map((value) => ({ id: { value } })) } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://own-ids/rest/openehr/v1', authMode: 'none' } });
  assert.equal(await provider.nextVersionUid(context, { documentId: a }), `${a}::sys::1`);
  assert.equal(await provider.nextVersionUid(context, { precedingVersionUid: 'known::sys::9' }), 'known::sys::10');
  // A guess would make the form point to a document that does not exist.
  await assert.rejects(provider.nextVersionUid(context, { documentId: 'no-uuid' }), { code: 'DOCUMENT_VERSION_UNKNOWN' });

  const result = await provider.commitContribution({ context, operations });
  assert.deepEqual(posted.map((version) => version.commit_audit.description), [undefined, undefined, undefined]);
  assert.deepEqual(result.versions.map((version) => version.versionUid), [`${a}::sys::1`, 'known::sys::2', `${b}::sys::1`]);
  assert.deepEqual(requests, ['/ehr/ehr-1', '/ehr/ehr-1/contribution/contribution-1']);
});

test('single submit writes the oximetry proportion type and rejects an invalid count before POST', async t => {
  const remote = require('../dist/services/ehrbaseService');
  const path = '/content[openEHR-EHR-OBSERVATION.indirect_oximetry.v1]/data[at0001]/events[at0002]/data[at0001]/items[at0004]/value';
  const base = 'vitals/indirect_oximetry/any_event/spo2';
  t.mock.method(remote, 'getRemoteWebTemplate', async () => ({ templateId: 'vitals.v1', tree: {
    id: 'vitals', rmType: 'COMPOSITION', children: [{ id: 'indirect_oximetry', children: [
      { id: 'any_event', children: [{ id: 'spo2', rmType: 'DV_PROPORTION', aqlPath: path, proportionTypes: ['percent'] }] },
    ] }],
  } }));
  const post = t.mock.fn(async () => ({ data: {}, status: 201, headers: { etag: '"comp::sys::1"' } }));
  const provider = new EhrbaseDataProvider({ http: { post }, config: { ehrbaseUrl: 'http://mock/rest/openehr/v1', authMode: 'none' } });
  const form = definition();
  form.layout.children.push({
    id: 'spo2', type: 'input-proportion', binding: { path, flatPath: base, rmType: 'DV_PROPORTION' },
  }, {
    id: 'count', type: 'input-number', binding: { flatPath: 'vitals/count', rmType: 'DV_COUNT' },
  });
  const input = {
    context: { ehrId: 'ehr-1', mode: 'create', userId: 'user' },
    form: { id: form.id, version: form.version, definition: form },
    values: { spo2: { numerator: 97 }, count: 2 },
  };
  await provider.submit(input);
  const [, body] = post.mock.calls[0].arguments;
  assert.equal(body[base + '|numerator'], 97);
  assert.equal(body[base + '|denominator'], 100);
  assert.equal(body[base + '|type'], 2);
  assert.equal(body['vitals/count'], 2);
  await assert.rejects(provider.submit({ ...input, values: { ...input.values, count: { magnitude: 2, unit: 'kg' } } }),
    { status: 422, code: 'INVALID_OPEN_EHR_VALUE' });
  assert.equal(post.mock.callCount(), 1);
});

function editProvider(content, { rows, onPut } = {}) {
  const calls = [];
  const http = {
    async get(url, options) {
      calls.push({ method: 'GET', url });
      if (url.includes('/composition/')) {
        if (content instanceof Error) throw content;
        return { data: typeof content === 'function' ? content(options?.params?.format, url) : stored(content, 'doc::sys::1', options) };
      }
      return { data: { ehr_id: { value: 'ehr-1' } } };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      if (url.endsWith('/query/aql')) return { data: { rows: rows ?? [] } };
      throw new Error(`unexpected POST ${url}`);
    },
    async put(url, body) {
      calls.push({ method: 'PUT', url, body });
      return onPut ? onPut() : { data: {}, headers: { etag: '"doc::sys::2"' } };
    },
  };
  const provider = new EhrbaseDataProvider({ http, config: { ehrbaseUrl: 'http://ehrbase/rest/openehr/v1', ehrbaseUser: 'admin', ehrbasePass: 'secret', authMode: 'basic', ehrbaseSubjectNamespace: 'demo' } });
  const input = (mode) => ({ context: { patientId: 'patient-1', ehrId: 'ehr-1', userId: 'alice', mode }, form: { id: 'form-1', version: '1.0.0', definition: definition() } });
  return { provider, calls, input };
}

test('a change is refused where the original has content the form does not show', async (t) => {
  withVitalsTemplate(t);
  // Bindings without a layout are written as FLAT, which would drop the allergy.
  const { provider, calls, input } = editProvider({ 'vitals/name': 'Ada', 'vitals/allergy|code': 'Z88', 'vitals/allergy|terminology': 'icd-10-gm' });
  const loaded = await provider.load({ ...input('edit'), reference: 'doc::sys::1' });
  assert.equal(loaded.values.name, 'Ada');
  await assert.rejects(provider.submit({ ...input('edit'), reference: 'doc::sys::1', values: { name: 'Grace' } }), { code: 'COMPOSITION_NOT_PRESERVABLE', status: 409 });
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 0);
});

test('an edit sends the original document with only the change applied', async (t) => {
  withVitalsTemplate(t);
  const element = (id, value) => ({ _type: 'ELEMENT', name: { _type: 'DV_TEXT', value: id }, archetype_node_id: id, value: { _type: 'DV_TEXT', value } });
  const original = {
    _type: 'COMPOSITION', uid: { value: 'doc::sys::1' }, archetype_details: { template_id: { value: 'vitals.v1' } }, archetype_node_id: 'openEHR-EHR-COMPOSITION.report.v1', name: { _type: 'DV_TEXT', value: 'vitals' },
    context: { _type: 'EVENT_CONTEXT', start_time: { _type: 'DV_DATE_TIME', value: '2024-03-01T10:00:00+01:00' } },
    composer: { _type: 'PARTY_IDENTIFIED', name: 'bob' }, content: [element('at0002', 'Ada'), element('at0009', 'fremd')],
  };
  const { provider, calls, input } = editProvider((format) => (format === 'FLAT' ? { 'vitals/name': 'Ada' } : original));
  const edit = input('edit');
  edit.form.definition.layout.children = [{ id: 'name', type: 'input-text', binding: { path: VITALS_TREE.children[0].aqlPath, flatPath: 'vitals/name', rmType: 'DV_TEXT' } }];
  await provider.submit({ ...edit, reference: 'doc::sys::1', values: { name: 'Grace' } });
  const [put] = calls.filter((call) => call.method === 'PUT');
  const { uid, ...unchanged } = original;
  assert.deepEqual(put.body, { ...unchanged, composer: { _type: 'PARTY_IDENTIFIED', name: 'alice' }, content: [element('at0002', 'Grace'), original.content[1]] });
});

test('"no data yet" is only reported when the query found nothing, never for a missing document', async () => {
  const empty = editProvider({}, { rows: [] });
  const loaded = await empty.provider.load(empty.input('view'));
  assert.deepEqual(loaded.values, {});
  assert.equal(loaded.metadata.noExistingData, true);

  const gone = Object.assign(new Error('gone'), { response: { status: 404 } });
  const missing = editProvider(gone);
  await assert.rejects(missing.provider.load({ ...missing.input('view'), reference: 'doc::sys::1' }), { code: 'COMPOSITION_NOT_FOUND', status: 404 });
});

test('several persistent documents are never resolved to an arbitrary one', async () => {
  const several = editProvider({ 'vitals/name': 'Ada' }, { rows: [['a::sys::1', null], ['b::sys::1', null]] });
  await assert.rejects(several.provider.load(several.input('edit')), { code: 'COMPOSITION_AMBIGUOUS', status: 409 });
  // Only optional script context: it must not stop a form from opening.
  assert.equal(await several.provider.loadLatestCompositionContext(several.input('create')), undefined);

  const events = editProvider({ 'vitals/name': 'Ada' }, { rows: [['b::sys::1', '2026-02-01T10:00:00Z'], ['a::sys::1', '2026-01-01T10:00:00Z']] });
  assert.equal((await events.provider.load(events.input('edit'))).reference, 'b::sys::1');
});

test('a reference is only a pointer: patient, template and version are checked before opening', async (t) => {
  withVitalsTemplate(t);
  const uid = '66666666-6666-6666-6666-666666666666';
  const open = (mode, canonical) => {
    const fake = editProvider((format) => (format === 'FLAT' ? { 'vitals/name': 'Ada' } : canonical));
    return { ...fake, loaded: fake.provider.load({ ...fake.input(mode), reference: `${uid}::sys::1` }) };
  };
  const current = { uid: { value: `${uid}::sys::3` }, archetype_details: { template_id: { value: 'vitals.v1' } }, composer: { name: 'bob' } };

  const editing = open('edit', current);
  const loaded = await editing.loaded;
  assert.equal(loaded.reference, `${uid}::sys::3`);
  assert.deepEqual(loaded.metadata, { ehrId: 'ehr-1', templateId: 'vitals.v1', author: 'bob', newerVersion: true });
  assert.match(editing.calls[0].url, new RegExp(`/ehr/ehr-1/composition/${uid}$`));

  // Viewing shows exactly the version that was asked for.
  const viewing = open('view', { ...current, uid: { value: `${uid}::sys::1` } });
  assert.equal((await viewing.loaded).reference, `${uid}::sys::1`);
  assert.match(decodeURIComponent(viewing.calls[0].url), /::sys::1$/);

  await assert.rejects(open('edit', { ...current, archetype_details: { template_id: { value: 'other.v1' } } }).loaded, { code: 'COMPOSITION_TEMPLATE_MISMATCH', status: 409 });
  await assert.rejects(open('edit', '').loaded, { code: 'COMPOSITION_WITHDRAWN', status: 409 });
});

test('several matching documents are offered for selection, if asked for', async (t) => {
  withVitalsTemplate(t);
  const rows = [['a::sys::1', '2024-03-01T10:00:00Z', 'bob'], ['b::sys::2', '2024-01-01T10:00:00Z', null]];
  const { provider, input } = editProvider((format, url) => (format === 'FLAT' ? { 'vitals/name': url.includes('/a') ? 'Ada' : 'Grace' } : {}), { rows });
  const edit = input('edit');
  edit.form.definition.layout.children = [{ id: 'name', type: 'input-text', label: 'Name' }];
  assert.equal((await provider.load(edit)).reference, 'a::sys::1');
  await assert.rejects(provider.load({ ...edit, onMultiple: 'ask' }), (error) => {
    assert.equal(error.code, 'COMPOSITION_AMBIGUOUS');
    assert.deepEqual(error.candidates, [
      { reference: 'a::sys::1', summary: 'Name: Ada', time: '2024-03-01T10:00:00Z', author: 'bob' },
      { reference: 'b::sys::2', summary: 'Name: Grace', time: '2024-01-01T10:00:00Z' },
    ]);
    return true;
  });
  const single = editProvider({ 'vitals/name': 'Ada' }, { rows: rows.slice(0, 1) });
  assert.equal((await single.provider.load({ ...single.input('edit'), onMultiple: 'ask' })).reference, 'a::sys::1');
});
