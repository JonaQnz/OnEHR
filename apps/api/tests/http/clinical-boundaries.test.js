const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const widgets = require('../../dist/services/dataWidgetService');
const sessions = require('../../dist/services/formSessionService');
const aql = require('../../dist/services/aqlFunctionService');
const { HttpError } = require('../../dist/middleware/errorHandler');

async function serve(t) {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  auth.asUser(['form.execute']);
  return server.baseUrl + '/api';
}

test('logs correlate requests without copying patient identifiers, credentials or upstream errors', async t => {
  const base = await serve(t);
  const logs = [];
  for (const level of ['debug', 'info', 'log', 'warn', 'error']) {
    t.mock.method(console, level, (...args) => logs.push(JSON.stringify(args)));
  }
  const marker = 'synthetic-private-marker';
  t.mock.method(sessions, 'getFormSession', async () => {
    throw new HttpError(409, marker, { code: marker, messages: [{ severity: 'error', message: marker }] });
  });
  const response = await fetch(base + '/form-sessions/' + marker + '?patientId=' + marker, {
    headers: { 'X-Request-Id': marker, 'X-Integration-Key': marker },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, marker);
  const id = response.headers.get('x-request-id');
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(logs.filter(line => line.includes(id)).length, 2);
  assert.ok(logs.some(line => line.includes('form-sessions') && line.includes('409')));
  assert.ok(logs.some(line => line.includes('request_failed')));
  assert.ok(logs.every(line => !line.includes(marker)));
});

test('both dashboard routes and direct AQL use only an unambiguous registered patient', async t => {
  const base = await serve(t);
  const registry = { patientId: 'patient', patientNamespace: 'clinic', ehrId: 'registered' };
  let matches = [];
  const original = [prisma.patient.findMany, prisma.form.findUnique, prisma.aqlFunction.findFirst];
  t.after(() => {
    [prisma.patient.findMany, prisma.form.findUnique, prisma.aqlFunction.findFirst] = original;
  });
  prisma.patient.findMany = async ({ where, take }) => {
    assert.equal(take, 2);
    assert.equal(where.patientNamespace, 'clinic');
    assert.ok(where.OR.some(item => item.patientId === 'alias'));
    return matches;
  };
  prisma.form.findUnique = async () => ({
    id: 'host', status: 'published', canonical_json: {
      name: 'Dashboard', version: '1', layout: { type: 'form', children: [] },
      extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{
        id: 'page', title: 'Page', blocks: [
          { type: 'data', id: 'lab', title: 'Lab', display: 'list', widgetId: 'widget' },
          { type: 'data', id: 'trend', title: 'Trend', display: 'list', aqlFunctionId: 'function' },
        ],
      }] } },
    },
  });
  prisma.aqlFunction.findFirst = async () => ({ parameters: { ehrId: { default: 'untrusted' } } });
  const contexts = [];
  t.mock.method(widgets, 'executeDataWidget', async (_, patient) => {
    contexts.push(patient);
    return { rows: [] };
  });
  t.mock.method(aql, 'executeStoredAqlFunctionRecord', async (_, patient) => {
    contexts.push(patient);
    return [];
  });
  for (const blockId of [null, 'lab', 'trend']) {
    const post = async () => {
      const url = base + (blockId ? '/forms/host/composition-data' : '/widgets/widget/query');
      const body = blockId ? { blockId, patient: { id: 'alias', namespace: 'clinic' } }
        : { patientId: 'alias', patientNamespace: 'clinic' };
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, ehrId: 'untrusted' }),
      });
      await response.json();
      return response.status;
    };
    matches = [];
    assert.equal(await post(), 404);
    matches = [registry, registry];
    assert.equal(await post(), 409);
    matches = [{ ...registry, ehrId: null }];
    assert.equal(await post(), 422);
    matches = [registry];
    assert.equal(await post(), 200);
  }
  assert.deepEqual(contexts, [registry, registry, { ...registry, ehr_id: 'registered' }]);
});
