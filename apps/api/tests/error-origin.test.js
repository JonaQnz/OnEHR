const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios').default || require('axios');
const { errorOrigin, startupError } = require('../dist/middleware/diagnostics');
const { listRemoteTemplates } = require('../dist/services/ehrbaseService');
const { loadConfiguredPlugins, pluginLogLine, pluginRegistry } = require('../dist/plugins/pluginRegistry');

const SECRET = 'Max Muster, geb. 1.2.1970';
const failure = (over = {}) => Object.assign(new TypeError(SECRET), over);

test('an error is traced to its place without repeating what it says', () => {
  const error = failure({ code: 'ECONNREFUSED' });
  error.stack = `TypeError: ${SECRET}\n    at get (/app/node_modules/axios/dist/a.js:1:2)\n    at sync (/app/packages/formbuilder-plugin-x/dist/client.js:12:7)`;
  assert.deepEqual(errorOrigin(error), { type: 'TypeError', errorCode: 'ECONNREFUSED', at: 'formbuilder-plugin-x/dist/client.js:12' });
  assert.deepEqual(errorOrigin(SECRET), {});
  assert.ok(!JSON.stringify(errorOrigin(failure({ code: SECRET }))).includes('Muster'));
});

test('an answer of another system is named by its status', () => {
  const error = Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status: 502, data: SECRET } });
  assert.equal(errorOrigin(error).upstreamStatus, 502);
  assert.ok(!JSON.stringify(errorOrigin(error)).includes('Muster'));
});

test('an unreachable EHRbase is named as the reason in the log', async (t) => {
  const lines = [];
  const original = { error: console.error, get: axios.get };
  console.error = (...parts) => lines.push(parts.join(' '));
  axios.get = async () => { throw Object.assign(new Error(SECRET), { isAxiosError: true, name: 'AxiosError', code: 'ECONNREFUSED' }); };
  t.after(() => { console.error = original.error; axios.get = original.get; });
  await assert.rejects(listRemoteTemplates());
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[ehrbaseService\] Failed to list templates \{"type":"AxiosError","errorCode":"ECONNREFUSED"/);
  assert.ok(!lines[0].includes('Muster'));
});

test('a failed start says why, without a password', () => {
  assert.match(startupError(new Error("Can't reach database server at\n `db:5432`")).message, /^Can't reach database server at `db:5432`$/);
  assert.equal(startupError(new Error('postgresql://onehr:changeme@db:5432/onehr failed')).message, 'postgresql://***@db:5432/onehr failed');
  let broken;
  try { JSON.parse('{"password": geheim}'); } catch (error) { broken = error; }
  assert.deepEqual(Object.keys(startupError(broken)).includes('message'), false, 'it would quote the file');
  assert.ok(!JSON.stringify(startupError(broken)).includes('geheim'));
});

test('a plugin that does not load is named with the reason, not with the place that loads plugins', async (t) => {
  const lines = [];
  const original = console.error;
  console.error = (...parts) => lines.push(parts.join(' '));
  t.after(() => { console.error = original; });
  await loadConfiguredPlugins('formbuilder-plugin-does-not-exist');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[PLUGIN\] Configuration load failed \{"packageName":"formbuilder-plugin-does-not-exist","type":"Error","errorCode":"MODULE_NOT_FOUND"/);
});

test('a failing plugin is named in the log, what it was working on is not', async (t) => {
  const lines = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (...parts) => lines.push(parts.join(' ')); console.warn = console.error;
  t.after(async () => { Object.assign(console, original); await pluginRegistry.unregister('org.test.failing'); });
  await pluginRegistry.register({
    manifest: { id: 'org.test.failing', version: '1.0.0', apiVersion: '1.0', name: 'Failing', extensionPoints: ['lifecycle'] },
    activate(context) {
      context.logger.warn(`Cannot read ${SECRET}`, { name: SECRET, cause: failure() });
      context.registerAction('go', () => { throw failure(); });
    },
  });
  await pluginRegistry.runAction('org.test.failing', 'go', {});
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\[PLUGIN\] Plugin message \{"pluginId":"org.test.failing","type":"TypeError"/);
  assert.match(lines[1], /^\[PLUGIN\] Plugin action failed \{"pluginId":"org.test.failing","actionId":"go","type":"TypeError"/);
  assert.ok(!lines.join().includes('Muster'));
  assert.equal(pluginLogLine('Plugin message', { pluginId: 7, text: SECRET }), '[PLUGIN] Plugin message {}');
});
