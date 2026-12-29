const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const registryModule = require('../../dist/services/terminologyProviderRegistry');
const auditService = require('../../dist/services/auditService');

// terminologyRoutes.ts (apps/api/src/routes/terminologyRoutes.ts) is a thin,
// provider-agnostic dispatcher - these tests exercise it exactly the same
// way auth-middleware.test.js exercises compositionSessionRoutes: a real
// Express request against the real app, with the one service-module
// function it touches (terminologyProviderRegistry.get) monkeypatched, per
// this suite's own established convention (see that file's own comment).

function fakeProvider(overrides = {}) {
  return {
    id: 'fake-terminology',
    displayName: 'Fake Terminology',
    capabilities: ['search', 'lookup', 'validate', 'discover', 'manage'],
    search: async () => [{ namespace: 'urn:test', code: 'A01', display: 'Test concept' }],
    lookup: async () => ({ namespace: 'urn:test', code: 'A01', display: 'Test concept' }),
    validate: async () => ({ status: 'unreachable', message: 'boom' }),
    discover: { searchBindings: async () => [{ bindingId: 'b1', label: 'Binding 1' }], getBinding: async () => undefined },
    manage: {
      listTerminologies: async () => [],
      createTerminology: async (input) => ({ bindingId: input.id, label: input.label, status: 'draft' }),
      listConcepts: async () => [],
      upsertConcept: async () => ({ revision: 'rev-2' }),
      removeConcept: async () => ({ revision: 'rev-3' }),
      publishVersion: async () => ({ bindingId: 't1', label: 'T1', status: 'published', bindingVersion: 'v1' }),
      retireVersion: async () => ({ bindingId: 't1', label: 'T1', status: 'retired', bindingVersion: 'v1' }),
    },
    ...overrides,
  };
}

function withProvider(provider, run) {
  const originalGet = registryModule.terminologyProviderRegistry.get;
  const originalList = registryModule.terminologyProviderRegistry.list;
  registryModule.terminologyProviderRegistry.get = (id) => (id === provider.id ? provider : undefined);
  registryModule.terminologyProviderRegistry.list = () => [{ id: provider.id, displayName: provider.displayName, capabilities: provider.capabilities }];
  return run().finally(() => {
    registryModule.terminologyProviderRegistry.get = originalGet;
    registryModule.terminologyProviderRegistry.list = originalList;
  });
}

test('GET /api/terminology/providers requires terminology.read, then lists registered providers', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  try {
    await withProvider(fakeProvider(), async () => {
      auth.asAnonymous();
      const anon = await fetch(`${server.baseUrl}/api/terminology/providers`);
      assert.equal(anon.status, 401);

      auth.asUser(['patient.read']); // authenticated, missing terminology.read
      const forbidden = await fetch(`${server.baseUrl}/api/terminology/providers`);
      assert.equal(forbidden.status, 403);

      auth.asUser(['terminology.read']);
      const ok = await fetch(`${server.baseUrl}/api/terminology/providers`);
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.deepEqual(body, [{ id: 'fake-terminology', displayName: 'Fake Terminology', capabilities: ['search', 'lookup', 'validate', 'discover', 'manage'] }]);
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('GET /api/terminology/search: missing provider is 400, unknown provider is 404, a capability the provider lacks is 404', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  try {
    auth.asUser(['terminology.read']);
    const noProvider = await fetch(`${server.baseUrl}/api/terminology/search?query=x`);
    assert.equal(noProvider.status, 400);

    const unknown = await fetch(`${server.baseUrl}/api/terminology/search?provider=nope&query=x`);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error, 'Unknown or unavailable terminology provider: nope');

    await withProvider(fakeProvider({ capabilities: ['lookup'] }), async () => {
      const noSearch = await fetch(`${server.baseUrl}/api/terminology/search?provider=fake-terminology&query=x`);
      assert.equal(noSearch.status, 404);
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('GET /api/terminology/search lists the codes for an empty query but still wants the parameter', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const asked = [];
  try {
    await withProvider(fakeProvider({ search: async (input) => { asked.push(input.query); return [{ namespace: 'urn:x', code: 'A' }]; } }), async () => {
      auth.asUser(['terminology.read']);
      const url = `${server.baseUrl}/api/terminology/search?provider=fake-terminology&bindingId=b`;
      assert.equal((await fetch(url)).status, 400);
      assert.deepEqual(await (await fetch(`${url}&query=`)).json(), [{ namespace: 'urn:x', code: 'A' }]);
      assert.deepEqual(asked, ['']);
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('GET /api/terminology/search dispatches query params through to the resolved provider and returns its concepts', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  try {
    auth.asUser(['terminology.read']);
    const seen = [];
    const provider = fakeProvider({ search: async (input) => { seen.push(input); return [{ namespace: 'urn:test', code: 'A01', display: 'Test' }]; } });
    await withProvider(provider, async () => {
      const response = await fetch(`${server.baseUrl}/api/terminology/search?provider=fake-terminology&query=diabetes&bindingId=b1&limit=5&activeOnly=false`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), [{ namespace: 'urn:test', code: 'A01', display: 'Test' }]);
      assert.deepEqual(seen[0], { bindingId: 'b1', bindingVersion: undefined, namespace: undefined, namespaceVersion: undefined, query: 'diabetes', limit: 5, activeOnly: false });
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('GET /api/terminology/validate passes the typed outcome through structurally - "unreachable" is never collapsed into a boolean', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  try {
    auth.asUser(['terminology.read']);
    await withProvider(fakeProvider(), async () => {
      const response = await fetch(`${server.baseUrl}/api/terminology/validate?provider=fake-terminology&code=A01`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body, { status: 'unreachable', message: 'boom' });
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('manage routes require terminology.manage (search-level terminology.read is not enough)', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  try {
    await withProvider(fakeProvider(), async () => {
      auth.asUser(['terminology.read']);
      const forbidden = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies?provider=fake-terminology`);
      assert.equal(forbidden.status, 403);

      auth.asUser(['terminology.read', 'terminology.manage']);
      const ok = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies?provider=fake-terminology`);
      assert.equal(ok.status, 200);
    });
  } finally {
    auth.restore();
    await server.close();
  }
});

test('publish/retire require terminology.publish specifically - terminology.manage alone is not enough', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const originalWrite = auditService.writeAuditEvent;
  auditService.writeAuditEvent = async () => {};
  try {
    await withProvider(fakeProvider(), async () => {
      auth.asUser(['terminology.manage']);
      const forbidden = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies/t1/publish?provider=fake-terminology`, { method: 'POST' });
      assert.equal(forbidden.status, 403);

      auth.asUser(['terminology.manage', 'terminology.publish']);
      const ok = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies/t1/publish?provider=fake-terminology`, { method: 'POST' });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { bindingId: 't1', label: 'T1', status: 'published', bindingVersion: 'v1' });
    });
  } finally {
    auditService.writeAuditEvent = originalWrite;
    auth.restore();
    await server.close();
  }
});

test('creating a custom terminology writes an audit event with actor/provider/label', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const originalWrite = auditService.writeAuditEvent;
  const events = [];
  auditService.writeAuditEvent = async (event) => { events.push(event); };
  try {
    await withProvider(fakeProvider(), async () => {
      auth.asUser(['terminology.manage'], { userId: 'admin-1' });
      const response = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies?provider=fake-terminology`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'internal-list', label: 'Interne Liste' }),
      });
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { bindingId: 'internal-list', label: 'Interne Liste', status: 'draft' });
      assert.equal(events.length, 1);
      assert.equal(events[0].action, 'terminology.created');
      assert.equal(events[0].actorUserId, 'admin-1');
      assert.equal(events[0].resourceId, 'internal-list');
      assert.equal(events[0].metadata.provider, 'fake-terminology');
    });
  } finally {
    auditService.writeAuditEvent = originalWrite;
    auth.restore();
    await server.close();
  }
});

test('PUT .../concepts requires expectedRevision (optimistic locking) - rejected 400 without it', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const originalWrite = auditService.writeAuditEvent;
  auditService.writeAuditEvent = async () => {};
  try {
    auth.asUser(['terminology.manage']);
    await withProvider(fakeProvider(), async () => {
      const missingRevision = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies/t1/concepts?provider=fake-terminology`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ concept: { namespace: 'urn:test', code: 'A01', display: 'Test' } }),
      });
      assert.equal(missingRevision.status, 400);

      const withRevision = await fetch(`${server.baseUrl}/api/terminology/manage/terminologies/t1/concepts?provider=fake-terminology`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ concept: { namespace: 'urn:test', code: 'A01', display: 'Test' }, expectedRevision: 'rev-1' }),
      });
      assert.equal(withRevision.status, 200);
      assert.deepEqual(await withRevision.json(), { revision: 'rev-2' });
    });
  } finally {
    auditService.writeAuditEvent = originalWrite;
    auth.restore();
    await server.close();
  }
});

test('external terminologies: shows what is missing and takes a large upload from those who may publish', async () => {
  const prisma = require('../../dist/db/prisma').default;
  const server = await startTestServer();
  const auth = installTestAuth();
  const { findMany } = prisma.form;
  const { writeAuditEvent } = auditService;
  const option = (id, extra = {}) => ({ id, label: id, providerId: 'fake-terminology', namespace: `urn:${id}`, bindingId: `vs:${id}`, ...extra });
  const form = (name, ...terminologies) => ({ name, canonical_json: { layout: { type: 'form', children: [{ id: 'x', type: 'input-text', codeMappings: { enabled: true, terminologies } }] } } });
  const uploads = [];
  const audits = [];
  prisma.form.findMany = async () => [form('A', option('icd'), option('own')), form('B', option('icd'), option('ops'), option('snomed', { bindingId: undefined }))];
  auditService.writeAuditEvent = async (event) => { audits.push(event); };
  const provider = fakeProvider({
    capabilities: ['discover', 'manage', 'import'],
    discover: { getBinding: async (id) => (id === 'vs:ops' ? { bindingId: id, label: 'OPS', bindingVersion: '2026' } : undefined) },
    validate: async () => ({ status: 'unknown-namespace' }),
    import: async (input) => { uploads.push(input); return { conceptCount: input.concepts.length }; },
  });
  provider.manage.listTerminologies = async () => [{ bindingId: 'vs:own', label: 'own', status: 'published' }];
  const upload = (body) => fetch(`${server.baseUrl}/api/terminology/import?provider=fake-terminology`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const icd = { namespace: 'urn:icd', bindingId: 'vs:icd', label: 'icd', version: '2026', concepts: Array.from({ length: 16500 }, (_, index) => ({ code: `Q${index}`, display: `Krankheit Nummer ${index}` })) };
  try {
    await withProvider(provider, async () => {
      auth.asUser(['terminology.read']);
      assert.equal((await fetch(`${server.baseUrl}/api/terminology/references`)).status, 403);
      auth.asUser(['terminology.manage']);
      const references = await (await fetch(`${server.baseUrl}/api/terminology/references`)).json();
      assert.deepEqual(references.map(({ label, state, version, usedBy, canImport }) => [label, state, version, usedBy, canImport]), [
        ['icd', 'missing', undefined, ['A', 'B'], true], ['ops', 'available', '2026', ['B'], true], ['snomed', 'missing', undefined, ['B'], true],
      ]);
      assert.equal((await upload(icd)).status, 403);

      auth.asUser(['terminology.manage', 'terminology.publish']);
      const done = await upload(icd);
      assert.equal(done.status, 201);
      assert.deepEqual(await done.json(), { conceptCount: 16500, version: '2026' });
      assert.equal(uploads.length, 1);
      assert.deepEqual([audits[0].action, audits[0].metadata.conceptCount], ['terminology.imported', 16500]);

      for (const wrong of [{ version: '' }, { version: '../x' }, { concepts: [] }, { concepts: [{ code: 'A' }, { code: 'A' }] }, { concepts: [{ display: 'ohne Code' }] }, { namespace: undefined }]) {
        assert.equal((await upload({ ...icd, ...wrong })).status, 400, JSON.stringify(Object.keys(wrong)));
      }
      assert.equal(uploads.length, 1);
    });
  } finally {
    prisma.form.findMany = findMany;
    auditService.writeAuditEvent = writeAuditEvent;
    auth.restore();
    await server.close();
  }
});

test('catalogues from plugins: listed, only downloaded after consent, stored through the provider', async () => {
  const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');
  const server = await startTestServer();
  const auth = installTestAuth();
  const writeAuditEvent = auditService.writeAuditEvent;
  const audits = []; const stored = []; const downloads = [];
  auditService.writeAuditEvent = async (event) => { audits.push(event); };
  const content = (version) => ({ version, concepts: [{ code: 'I10.90', display: 'Hypertonie' }], copyright: 'BfArM', notes: ['Hinweis'] });
  const source = {
    id: 'icd', label: 'ICD', namespace: 'urn:icd', bindingId: 'vs:icd', terms: { label: 'Bedingungen', url: 'https://example.org/terms' }, manual: { url: 'https://example.org', hint: 'ICD (ZIP)' },
    listVersions: async () => [{ version: '2026', label: '2026' }, { version: '2025', label: '2025' }],
    download: async (version) => { downloads.push(version); if (version === '1999') throw new Error('Das BfArM ist nicht erreichbar.'); return content(version); },
    read: async (file) => { if (Buffer.from(file).toString() !== 'PK-Datei') throw new Error('Keine ZIP-Datei.'); return content('2024'); },
  };
  await pluginRegistry.register({ manifest: { id: 'test.icd', version: '1.0.0', apiVersion: '1.0', name: 'ICD', extensionPoints: ['terminology'] }, activate: (context) => context.registerTerminologySource(source) });
  const provider = fakeProvider({
    capabilities: ['search', 'discover', 'import'],
    discover: { searchBindings: async () => [], getBinding: async (_id, version) => (version === '2025' ? { bindingId: 'vs:icd', label: 'ICD', bindingVersion: '2025' } : undefined) },
    import: async (input) => { stored.push(input); return { conceptCount: input.concepts.length }; },
  });
  const base = `${server.baseUrl}/api/terminology/sources`;
  const post = (body, type = 'application/json') => fetch(`${base}/icd/import?provider=fake-terminology`, { method: 'POST', headers: { 'Content-Type': type }, body });
  try {
    await withProvider(provider, async () => {
      auth.asUser(['terminology.read']);
      assert.equal((await fetch(base)).status, 403);
      auth.asUser(['terminology.manage']);
      const list = await (await fetch(base)).json();
      assert.deepEqual(list.sources, [{ id: 'icd', label: 'ICD', terms: source.terms, manual: source.manual }]);
      assert.deepEqual(list.providers.map(({ id }) => id), ['fake-terminology']);
      assert.deepEqual(await (await fetch(`${base}/icd/versions?provider=fake-terminology`)).json(), [{ version: '2026', label: '2026', stored: false }, { version: '2025', label: '2025', stored: true }]);
      assert.equal((await fetch(`${base}/ops/versions?provider=fake-terminology`)).status, 404);
      assert.equal((await post(JSON.stringify({ version: '2026', acceptTerms: true }))).status, 403);

      auth.asUser(['terminology.manage', 'terminology.publish']);
      for (const body of [{ version: '2026' }, { version: '2026', acceptTerms: 'true' }, { acceptTerms: true }]) assert.equal((await post(JSON.stringify(body))).status, 400);
      assert.deepEqual(downloads, []);

      const done = await post(JSON.stringify({ version: '2026', acceptTerms: true }));
      assert.equal(done.status, 201);
      assert.deepEqual(await done.json(), { conceptCount: 1, version: '2026', notes: ['Hinweis'] });
      assert.deepEqual(stored, [{ namespace: 'urn:icd', bindingId: 'vs:icd', label: 'ICD', version: '2026', copyright: 'BfArM', concepts: [{ code: 'I10.90', display: 'Hypertonie' }] }]);
      assert.equal(audits[0].metadata.acceptedTerms, 'https://example.org/terms');

      const failed = await post(JSON.stringify({ version: '1999', acceptTerms: true }));
      assert.deepEqual([failed.status, (await failed.json()).error], [502, 'Das BfArM ist nicht erreichbar.']);

      // A file someone fetched themselves needs no consent here: they gave it at the publisher.
      assert.equal((await post('PK-Datei', 'application/octet-stream')).status, 201);
      assert.deepEqual([stored[1].version, audits[1].metadata.uploaded], ['2024', true]);
      const wrong = await post('etwas anderes', 'application/octet-stream');
      assert.deepEqual([wrong.status, (await wrong.json()).error], [400, 'Keine ZIP-Datei.']);

      pluginRegistry.unregister('test.icd');
      assert.deepEqual((await (await fetch(base)).json()).sources, []);
      assert.equal((await post(JSON.stringify({ version: '2026', acceptTerms: true }))).status, 404);
    });
  } finally {
    pluginRegistry.unregister('test.icd');
    auditService.writeAuditEvent = writeAuditEvent;
    auth.restore();
    await server.close();
  }
});

test('a terminology server that is down is reported as 503 with the reason, on every read', async () => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const { FhirClient } = require('formbuilder-plugin-hapi-terminology/dist/fhirClient');
  const client = new FhirClient('http://127.0.0.1:1/fhir', { warn() {}, error() {}, info() {}, debug() {} });
  const down = () => client.get('/metadata');
  try {
    auth.asUser(['terminology.read', 'terminology.manage']);
    await withProvider(fakeProvider({ search: down, lookup: down, discover: { searchBindings: down, getBinding: down }, manage: { listTerminologies: down } }), async () => {
      for (const path of ['search?query=x&', 'lookup?namespace=urn:test&code=A01&', 'bindings?', 'bindings/b1?', 'manage/terminologies?']) {
        const response = await fetch(`${server.baseUrl}/api/terminology/${path}provider=fake-terminology`);
        assert.equal(response.status, 503, path);
        assert.deepEqual(await response.json(), { error: 'Der Terminologieserver ist gerade nicht erreichbar.', code: 'terminology-unavailable' });
      }
    });
  } finally {
    auth.restore();
    await server.close();
  }
});
