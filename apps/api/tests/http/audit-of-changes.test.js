const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const config = require('../../dist/services/configService');
const patientService = require('../../dist/services/patientService');
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');

/** The real settings in a folder of their own, and an audit log in memory. */
async function setUp(t) {
  const prior = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-audit-'));
  process.env.DATA_DIR = dir;
  const { getConfig } = config;
  const { create } = prisma.auditEvent;
  const state = { events: [], broken: false };
  prisma.auditEvent.create = async ({ data }) => { if (state.broken) throw new Error('geheim'); state.events.push(data); return data; };
  const server = await startTestServer();
  const auth = installTestAuth();
  config.getConfig = () => ({ ...getConfig(), userAuthMode: 'local' });
  t.after(async () => {
    auth.restore(); config.getConfig = getConfig; prisma.auditEvent.create = create;
    await server.close();
    if (prior === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  auth.asAdmin();
  const post = async (url, body) => (await fetch(server.baseUrl + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;
  /** What the log says about one request. */
  const logged = async (url, body, status = 200) => {
    state.events.length = 0;
    assert.equal(await post(url, body), status);
    assert.ok(!/geheim/i.test(JSON.stringify(state.events)), 'names only, never values');
    return state.events.map(({ actorUserId, action, resourceType, resourceId, metadata }) => [actorUserId, action, resourceType, resourceId, metadata]);
  };
  return { state, logged };
}

test('changed settings are in the audit log with the names of the fields', async (t) => {
  const { state, logged } = await setUp(t);
  const updated = (...fields) => [['test-admin', 'settings.updated', 'settings', undefined, { fields }]];
  const connection = { id: 'klinik', name: 'Klinik', url: 'https://geheim.example/rest', authPlugin: 'basic', username: 'geheim', password: 'geheim-1' };
  await logged('/api/config', { ehrbaseConnections: [connection], activeEhrbaseConnectionId: 'klinik' });
  assert.ok(state.events[0].metadata.fields.includes('activeEhrbaseConnectionId'));

  assert.deepEqual(await logged('/api/config', { sessionLifetimeMinutes: 61, scriptAiModel: 'geheim', autosaveEnabledByDefault: true }), updated('scriptAiModel', 'sessionLifetimeMinutes'), 'only what differs');
  assert.deepEqual(await logged('/api/config', { ehrbaseConnections: [{ ...connection, password: 'geheim-2' }] }), updated('ehrbaseConnections.password'));
  assert.deepEqual(await logged('/api/config', { ehrbaseConnections: [{ ...connection, password: '***', systemPurpose: 'test' }] }), updated('ehrbaseConnections.systemPurpose'));
  assert.deepEqual(await logged('/api/config', { ehrbaseConnections: [{ ...connection, password: '***', systemPurpose: 'test' }], sessionLifetimeMinutes: 61 }), [], 'saved without a change');
  assert.deepEqual(await logged('/api/config', { sessionLifetimeMinutes: 1 }, 400), []);

  // It is saved by then, so it must not look as if it had failed.
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
  state.broken = true;
  assert.deepEqual(await logged('/api/config', { sessionLifetimeMinutes: 62 }), []);
  assert.match(errors.join('\n'), /could not be written.*settings\.updated/);
  assert.ok(!errors.join('\n').includes('geheim'));
});

test('changed plugin settings are in the audit log with the names of the fields', async (t) => {
  const { logged } = await setUp(t);
  t.mock.method(pluginRegistry, 'getContributions', () => [{
    pluginId: 'ki', scope: 'global', extensionPoint: 'settings', secretKeys: ['apiKey'],
    propertySchema: { properties: { baseUrl: { type: 'string', format: 'uri' }, model: { type: 'string' }, apiKey: { type: 'string', boundTo: 'baseUrl' }, approved: { type: 'boolean', boundTo: 'baseUrl' } } },
  }]);
  const updated = (...fields) => [['test-admin', 'plugin.settings.updated', 'plugin', 'ki', { fields }]];
  const settings = { baseUrl: 'https://geheim.example/v1', model: 'a', apiKey: 'geheim-1', approved: true };
  assert.deepEqual(await logged('/api/plugins/settings/ki', settings), updated('apiKey', 'approved', 'baseUrl', 'model'));
  assert.deepEqual(await logged('/api/plugins/settings/ki', { ...settings, apiKey: '***' }), []);
  assert.deepEqual(await logged('/api/plugins/settings/ki', { ...settings, apiKey: 'geheim-2' }), updated('apiKey'));
  assert.deepEqual(await logged('/api/plugins/settings/ki', { baseUrl: 'https://geheim2.example/v1', apiKey: 'geheim-3' }), updated('apiKey', 'approved', 'baseUrl'), 'also a consent that was taken back with the address');
  assert.deepEqual(await logged('/api/plugins/settings/ki', { unknown: 1 }, 400), []);
});

test('a patient added by hand is in the audit log, without who it is', async (t) => {
  const { logged } = await setUp(t);
  const { createPatient } = patientService;
  t.after(() => { patientService.createPatient = createPatient; });
  patientService.createPatient = async (input) => ({ id: 'row-1', ...input });
  assert.deepEqual(await logged('/api/patients', { patientId: 'geheim-7', firstName: 'Geheim', lastName: 'Geheim', birthDate: '', personFormValues: { street: 'Geheim' } }, 201),
    [['test-admin', 'patient.created', 'patient', 'row-1', { source: 'manual', fields: ['patientId', 'firstName', 'lastName', 'personFormValues'] }]]);
  assert.deepEqual(await logged('/api/patients', { patientId: 'geheim-7' }, 400), []);
});
