const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const { getPluginPackageStatuses } = require('../../dist/plugins/pluginRegistry');

const ICD = 'formbuilder-plugin-icd10gm';
const metadata = { author: 'Klinik', license: 'MIT', language: 'DE' };
const file = (over = {}, code = 'throw new Error("must never run");') => ({ format: 'onehr.plugin', formatVersion: 1, extra: 'dropped', files: [
  { path: 'package.json', content: JSON.stringify({ name: 'formbuilder-plugin-labor', version: '1.0.0', displayName: 'Labor', description: 'Laborwerte', dependencies: { 'plugin-api': '*' },
    onehr: { category: 'Daten', permissions: ['ehrbase:read'] }, ...over }) },
  { path: 'src/index.ts', content: code }] });

test('local plugin hub: submit, review and list without installing anything', async t => {
  const prior = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(join(__dirname, 'plugin-hub-test-'));
  process.env.DATA_DIR = dir;
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => {
    await server.close(); auth.restore();
    if (prior === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = (path = '', body) => fetch(server.baseUrl + '/api/plugin-hub' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const status = async (...args) => (await call(...args)).status;

  auth.asAnonymous();
  assert.equal(await status(), 401);
  auth.asUser(['form.design']);
  assert.equal(await status('', { metadata, packageName: ICD }), 403);

  auth.asUser(['plugin.configure']);
  assert.equal(await status('', { metadata, packageName: 'express' }), 404);
  assert.equal(await status('', { packageName: ICD }), 422, 'author, license and language are required');
  assert.equal(await status('', { metadata, plugin: file({ scripts: { postinstall: 'x' } }) }), 422);
  assert.equal(await status('', { metadata }), 422);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(24)]).toString('base64');
  assert.equal(await status('', { metadata, packageName: ICD, screenshots: ['PHN2Zy8+'] }), 422);
  assert.equal(await status('', { metadata, packageName: ICD, screenshots: Array(5).fill(png) }), 400);
  const withPictures = await call('', { metadata, packageName: ICD, screenshots: [png, png] });
  assert.equal(withPictures.status, 201);
  const sent = (await (await call('/' + (await withPictures.json()).id)).json()).plugin.files.filter((entry) => entry.encoding);
  assert.deepEqual(sent.map((entry) => [entry.path, entry.content]), [['screenshots/1.png', png], ['screenshots/2.png', png]]);
  assert.equal(await status('', { metadata, packageName: ICD }), 409);
  const { id } = await (await call('', { metadata, plugin: file() })).json();
  assert.equal((await (await call()).json()).items.length, 2);

  auth.asUser(['plugin.configure'], { userId: 'other' });
  assert.equal((await (await call()).json()).items.length, 0);
  assert.equal(await status('/' + id), 403);
  assert.equal(await status(`/${id}/decision`, { status: 'approved', reason: '' }), 403);

  auth.asUser(['plugin.configure', 'system.configure']);
  assert.equal(await status(`/${id}/decision`, { status: 'rejected', reason: '' }), 400);
  assert.equal(await status(`/${id}/decision`, { status: 'rejected', reason: 'Bitte kürzen' }), 200);
  const second = await (await call('', { metadata, plugin: file() })).json();
  assert.notEqual(second.id, id);
  const decisions = await Promise.all([1, 2].map(() => status(`/${second.id}/decision`, { status: 'approved', reason: '' })));
  assert.deepEqual(decisions.sort(), [200, 409]);

  auth.asUser(['plugin.configure'], { userId: 'other' });
  const { items } = await (await call()).json();
  assert.deepEqual(items.map((item) => [item.packageName, item.status, item.permissions, item.owner]), [['formbuilder-plugin-labor', 'approved', ['ehrbase:read'], undefined]]);
  const { plugin } = await (await call('/' + second.id)).json();
  assert.deepEqual(Object.keys(plugin), ['format', 'formatVersion', 'files']);
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(plugin)).digest('hex');
  assert.equal(digest, items[0].sha256, 'add-plugin.mjs compares this checksum');

  // Approved is not installed: the server neither lists nor loads it.
  assert.ok(!getPluginPackageStatuses().some((item) => item.packageName === 'formbuilder-plugin-labor'));

  const stored = join(dir, 'plugin-hub', second.id, 'package.json');
  fs.writeFileSync(stored, fs.readFileSync(stored, 'utf8').replace('must never run', 'changed'));
  assert.equal(await status('/' + second.id), 409);
});
