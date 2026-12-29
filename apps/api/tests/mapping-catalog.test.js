const assert = require('node:assert/strict');
const test = require('node:test');
const { AxiosError } = require('axios');
const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
const { loadMappingCatalog } = require('../dist/services/mappingCatalogService');
const { checkSetting } = require('../dist/services/settingsChecks');
const config = require('../dist/services/configService');

const mapping = (id) => ({ id, name: id, active: true, source: { protocol: 'FHIR', type: 'Condition' }, target: { protocol: 'openEHR', type: 'Composition' }, conditions: [] });
const connection = (id, authPlugin = 'demo-mapping') => ({ id, name: 'Demo', url: 'https://ehr.invalid', authPlugin });

function provide(t, listMappings) {
  const lookup = pluginRegistry.getConnectionAuthProvider;
  t.mock.method(pluginRegistry, 'getConnectionAuthProvider', (id) => (id === 'demo-mapping'
    ? { id, displayName: 'Demo', createRequestConfig: async () => ({ headers: {} }), ...(listMappings ? { listMappings } : {}) } : lookup.call(pluginRegistry, id)));
}

test('the list is read once, also when several pages ask at the same time, and again on request', async (t) => {
  let reads = 0;
  provide(t, async () => { reads += 1; await new Promise((done) => setImmediate(done)); return [mapping(`m${reads}`)]; });
  const both = await Promise.all([loadMappingCatalog({ connection: connection('once') }), loadMappingCatalog({ connection: connection('once') })]);
  assert.deepEqual(both.map(({ mappings }) => mappings[0].id), ['m1', 'm1']);
  assert.equal((await loadMappingCatalog({ connection: connection('once') })).mappings[0].id, 'm1');
  assert.equal(reads, 1);
  assert.equal((await loadMappingCatalog({ connection: connection('once'), refresh: true })).mappings[0].id, 'm2');
  assert.equal((await loadMappingCatalog({ connection: { ...connection('once'), mappingBaseUrl: 'https://new.invalid' } })).mappings[0].id, 'm3', 'another address is another list');
});

test('every reason for a missing list has its own message, and the last good list stays', async (t) => {
  let problem;
  provide(t, async () => { if (problem) throw problem; return [mapping('good')]; });
  const read = () => loadMappingCatalog({ connection: connection('reasons'), refresh: true });
  assert.equal((await read()).unavailable, undefined);

  problem = Object.assign(new Error('missing'), { code: 'NOT_CONFIGURED' });
  assert.equal((await read()).unavailable.code, 'not-configured');
  problem = new AxiosError('private details', 'ERR', {}, {}, { status: 401, data: {}, headers: {}, config: {}, statusText: '' });
  assert.match((await read()).unavailable.message, /abgelehnt \(HTTP 401\)/);
  problem = new Error('private details');
  t.mock.method(console, 'warn', () => {});
  const failed = await read();
  assert.equal(failed.unavailable.code, 'unreachable');
  assert.doesNotMatch(JSON.stringify(failed), /private details/);
  assert.equal(failed.mappings[0].id, 'good');
  assert.ok(failed.loadedAt);
});

test('a connection without a list says so, and the check in the settings reports it', async (t) => {
  provide(t);
  assert.equal((await loadMappingCatalog({ connection: connection('none', 'none') })).unavailable.code, 'not-supported');
  assert.equal((await loadMappingCatalog({ connection: connection('plugin') })).unavailable.code, 'not-supported');
  t.mock.method(config, 'getActiveEhrbaseConnection', () => connection('check'));
  provide(t, async () => [mapping('a'), mapping('b')]);
  assert.deepEqual(await checkSetting('mapping'), { state: 'ok', message: 'Erreichbar · 2 Mappings' });
  provide(t, async () => { throw Object.assign(new Error(), { code: 'NOT_CONFIGURED' }); });
  assert.equal((await checkSetting('mapping')).state, 'warning');
});
