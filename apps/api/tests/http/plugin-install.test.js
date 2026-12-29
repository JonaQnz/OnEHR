const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const { pluginRegistry, unloadPluginPackage } = require('../../dist/plugins/pluginRegistry');
const { fitsRange, newerVersion } = require('../../dist/plugins/pluginVersions');

const NAME = 'formbuilder-plugin-labor';
const metadata = { author: 'Klinik', license: 'MIT', language: 'DE' };
const code = (version, start = '') => `import { greet } from './text';
import type { FormBuilderPlugin } from 'plugin-api';
import * as api from 'plugin-api';
const plugin: FormBuilderPlugin = { manifest: { id: 'org.klinik.labor', name: 'Labor', version: '${version}', apiVersion: '1.0', extensionPoints: ['runtime'], permissions: ['network:request'], description: greet(typeof api.PluginRegistry) } as any,
  activate() { ${start} } };
export default plugin;`;
const plugin = (version, { start = '', over = {}, index } = {}) => ({ format: 'onehr.plugin', formatVersion: 1, files: [
  { path: 'package.json', content: JSON.stringify({ name: NAME, version, main: 'dist/index.js', displayName: 'Labor', description: 'Laborwerte', dependencies: { 'plugin-api': '*' },
    onehr: { category: 'Daten', permissions: ['network:request'] }, ...over }) },
  { path: 'src/text.ts', content: 'export const greet = (kind: string): string => `api:${kind}`;' },
  { path: 'src/index.ts', content: index ?? code(version, start) }] });

test('installs, updates and removes an approved plugin in the running server', async t => {
  // Outside the repository, so the plugin only finds plugin-api through the link.
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'plugin-install-'));
  const prior = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  const server = await startTestServer();
  const auth = installTestAuth();
  const original = { create: prisma.auditEvent.create, save: configService.saveConfig };
  let events = [];
  prisma.auditEvent.create = async ({ data }) => { events.push([data.action, data.resourceId, data.metadata.version]); return data; };
  configService.saveConfig = () => {};
  t.after(async () => {
    unloadPluginPackage(NAME);
    prisma.auditEvent.create = original.create; configService.saveConfig = original.save;
    await server.close(); auth.restore();
    if (prior === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(server.baseUrl + '/api' + path, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const submit = async (source, status = 'approved') => {
    const sent = await call('/plugin-hub', { metadata, plugin: source });
    assert.equal(sent.status, 201, sent.body.error);
    if (status !== 'pending') await call(`/plugin-hub/${sent.body.id}/decision`, { status, reason: 'x' });
    return `/plugin-hub/${sent.body.id}/install`;
  };
  const listed = async () => (await call('/plugins')).body.packages.find((item) => item.packageName === NAME);
  const folders = () => fs.readdirSync(join(dir, 'plugin-packages')).sort();

  auth.asAdmin();
  const pending = await submit(plugin('0.9.0'), 'pending');
  assert.equal((await call(pending, {})).status, 409, 'not reviewed yet');
  const rejected = await submit(plugin('0.8.0'), 'rejected');
  assert.equal((await call(rejected, {})).status, 409);
  const first = await submit(plugin('1.0.0'));
  auth.asUser(['form.design']);
  assert.equal((await call(first, {})).status, 403);
  auth.asUser(['plugin.configure', 'form.execute']);
  assert.equal((await call('/plugin-hub/' + 'a'.repeat(64) + '/install', {})).status, 404);

  // Nothing happens without a trace of it.
  const working = prisma.auditEvent.create;
  prisma.auditEvent.create = async () => { throw new Error('database down'); };
  assert.equal((await call(first, {})).status, 503);
  assert.equal(await listed(), undefined);
  prisma.auditEvent.create = working;

  const installed = await call(first, { plugin: plugin('6.6.6') });
  assert.equal(installed.status, 201, installed.body.error);
  let status = await listed();
  assert.deepEqual([status.version, status.fromHub, status.enabled], ['1.0.0', true, false], 'what was reviewed, and still off');
  assert.equal((await call(first, {})).status, 409, 'already here');
  const on = await call('/plugins/load', { packageName: NAME });
  assert.equal(on.status, 201, on.body.error);
  assert.equal(on.body.manifest.description, 'api:function', 'uses the server\'s own plugin-api');
  assert.deepEqual((await call(`/plugins/packages/${NAME}/source`)).body.files.map((file) => file.path), ['package.json', 'src/index.ts', 'src/text.ts']);
  assert.deepEqual(events, [['plugin.installed', NAME, '1.0.0'], ['plugin.enabled', NAME, '1.0.0']]);

  // Plugins keep their own files in data/plugins/<id>, and the id may be the package name (as with the iframe plugin).
  const kept = join(dir, 'plugins', NAME, 'outbox.json');
  fs.mkdirSync(join(dir, 'plugins', NAME), { recursive: true });
  fs.writeFileSync(kept, '[1]');

  // An update replaces the running code. One that does not start brings the old version back.
  auth.asAdmin();
  assert.equal((await call(await submit(plugin('1.1.0')), {})).status, 201);
  const version = () => pluginRegistry.getManifests().find((entry) => entry.id === 'org.klinik.labor')?.version;
  assert.equal(version(), '1.1.0');
  const broken = await call(await submit(plugin('1.2.0', { start: 'throw new Error("kaputt");' })), {});
  assert.equal(broken.status, 422);
  assert.match(broken.body.error, /die bisherige läuft weiter.*kaputt/);
  assert.equal(version(), '1.1.0');
  assert.deepEqual([(await listed()).version, (await listed()).enabled], ['1.1.0', true]);

  // What cannot work here is refused, with the reason and without leftovers.
  for (const [source, reason] of [
    [plugin('2.0.0', { over: { dependencies: { 'plugin-api': '*', 'left-pad': '^1.0.0' } } }), /fehlt: left-pad \^1\.0\.0/],
    [plugin('2.0.1', { over: { dependencies: { 'plugin-api': '*', axios: '^99.0.0' } } }), /axios \^99\.0\.0 \(vorhanden: /],
    [plugin('2.0.2', { over: { exports: { './frontend': './src/frontend.tsx' } } }), /eigene Oberfläche/],
    [plugin('2.0.3', { over: { main: '../../../etc/passwd' } }), /main/],
    [plugin('2.0.4', { index: 'const = ;' }), /src\/index\.ts lässt sich nicht übersetzen/],
    [plugin('2.0.5', { over: { name: 'formbuilder-plugin-clinical-scores' } }), /fest eingebaut/],
  ]) {
    const refused = await call(await submit(source), {});
    assert.ok(refused.status >= 400, refused.body.error);
    assert.match(refused.body.error, reason);
  }
  assert.deepEqual(folders(), [NAME, 'node_modules']);

  // Changed after the review: not installed.
  const tampered = await submit(plugin('3.0.0'));
  const stored = join(dir, 'plugin-hub', tampered.split('/')[2], 'package.json');
  fs.writeFileSync(stored, fs.readFileSync(stored, 'utf8').replace('api:', 'evil:'));
  assert.equal((await call(tampered, {})).status, 409);

  assert.equal((await call(`/plugins/packages/${NAME}`, undefined, 'DELETE')).status, 409, 'still on');
  await call('/plugins/unload', { packageName: NAME });
  auth.asUser(['form.design']);
  assert.equal((await call(`/plugins/packages/${NAME}`, undefined, 'DELETE')).status, 403);
  auth.asAdmin();
  assert.equal((await call('/plugins/packages/formbuilder-plugin-icd10gm', undefined, 'DELETE')).status, 404, 'part of the image');
  assert.equal((await call(`/plugins/packages/${NAME}`, undefined, 'DELETE')).status, 200);
  assert.equal(await listed(), undefined);
  assert.deepEqual(folders(), ['node_modules']);
  assert.equal(fs.readFileSync(kept, 'utf8'), '[1]', 'updating and removing the code leaves what the plugin stored');
  assert.ok(fs.existsSync(join(dir, 'plugin-packages', 'node_modules', 'plugin-api')), 'the libraries behind the link stay');
  assert.deepEqual(events.at(-1).slice(0, 2), ['plugin.removed', NAME]);
});

test('the newer of image and hub version wins', () => {
  for (const [version, range, fits] of [['1.7.9', '^1.7.9', true], ['1.13.2', '^1.7.9', true], ['2.0.0', '^1.7.9', false], ['1.7.8', '^1.7.9', false], ['1.8.0', '~1.7.9', false],
    ['0.41.2', '^0.41.1', true], ['0.42.0', '^0.41.1', false], ['9.0.0', '*', true], ['9.0.0', '>=8.1', true], ['1.0.0', '1.0.0', true], ['1.0.1', '1.0.0', false], ['1.0.0', '1 || 2', false]]) {
    assert.equal(fitsRange(version, range), fits, `${version} ${range}`);
  }
  assert.ok(newerVersion('1.10.0', '1.9.9') && !newerVersion('1.0.0', '1.0.0'));
});
