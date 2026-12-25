const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const page = require('../../dist/services/mappingPageService');
const probe = require('../../dist/services/mappingProbeService');
const verification = require('../../dist/services/fhirVerificationService');

test('mapping pages are for people who design forms', async (t) => {
  const auth = installTestAuth();
  const server = await startTestServer();
  t.after(async () => { auth.restore(); await server.close(); });
  const calls = [];
  t.mock.method(page, 'getMappingOverview', async (...args) => { calls.push(['overview', ...args]); return { templates: [] }; });
  t.mock.method(page, 'getMappingTemplate', async (...args) => { calls.push(['template', ...args]); return { templateId: args[0] }; });
  t.mock.method(page, 'getMappingFindings', async (...args) => { calls.push(['findings', ...args]); return { plan: [] }; });
  t.mock.method(page, 'planMappingTargets', async (...args) => { calls.push(['plan', ...args]); return []; });
  t.mock.method(probe, 'startMappingProbe', async (...args) => { calls.push(['start', ...args]); return { id: 'r1' }; });
  t.mock.method(probe, 'tidyUpMappingProbe', async (...args) => { calls.push(['tidy', ...args]); return { id: 'r1' }; });
  const ask = (path, method = 'GET', body) => fetch(`${server.baseUrl}/api/mappings${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

  auth.asAnonymous();
  assert.equal((await ask('/')).status, 401);
  auth.asUser(['form.execute', 'composition.write']);
  assert.equal((await ask('/')).status, 403);
  assert.equal((await ask('/templates/demo.v1/probes', 'POST')).status, 403);
  assert.deepEqual(calls, []);

  auth.asUser(['form.design'], { userId: 'anna' });
  assert.equal((await ask('/?refresh=true')).status, 200);
  assert.equal((await ask('/templates/Demo%20v1')).status, 200);
  assert.equal((await ask('/templates/demo.v1/findings')).status, 200);
  assert.equal((await ask('/templates/demo.v1/probes', 'POST', { ehrId: 'someone', patientId: 'someone' })).status, 202);
  assert.equal((await ask('/probes/r1/tidy', 'POST')).status, 200);
  const target = { flatPath: 'a/b', targetPath: 'code' };
  assert.equal((await ask('/templates/demo.v1/plan', 'PUT', { resourceType: 'Condition', targets: [target, { flatPath: 'a/c', targetPath: null }] })).status, 200);
  assert.deepEqual(calls, [
    ['overview', true], ['template', 'Demo v1'], ['findings', 'demo.v1'], ['start', 'demo.v1', 'anna'], ['tidy', 'r1'],
    ['plan', 'demo.v1', 'Condition', [target, { flatPath: 'a/c', targetPath: null }], 'anna'],
  ], 'a caller cannot name a patient');

  for (const body of [{}, { resourceType: 'Condition' }, { resourceType: 'Condition', targets: [] }, { resourceType: 'Condition', targets: [null] }, { resourceType: 'Condition', targets: [{ flatPath: 'a' }] }, { resourceType: 'Condition', targets: [{ ...target, note: 5 }] }]) {
    assert.equal((await ask('/templates/demo.v1/plan', 'PUT', body)).status, 400, JSON.stringify(body));
  }
});

test('the check after sending can be told which resource to look for', async (t) => {
  const auth = installTestAuth();
  const server = await startTestServer();
  t.after(async () => { auth.restore(); await server.close(); });
  const verify = t.mock.method(verification, 'verifyFhirForSubmission', async () => ({ status: 'no-fhir-patient' }));
  const ask = (body) => fetch(`${server.baseUrl}/api/forms/f1/fhir-verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  auth.asUser(['form.design']);
  for (const resourceType of ['Observation?_summary=count', '../Patient', 'observation', '', 7, null]) {
    assert.equal((await ask({ ehrId: 'ehr-1', resourceType })).status, 400, `${resourceType} is no resource`);
  }
  assert.equal(verify.mock.callCount(), 0);
  assert.equal((await ask({ ehrId: 'ehr-1', resourceType: 'Observation' })).status, 200);
  assert.equal((await ask({ ehrId: 'ehr-1' })).status, 200);
  assert.deepEqual(verify.mock.calls.map(({ arguments: [formId, ehrId, options] }) => [formId, ehrId, options.resourceType]), [['f1', 'ehr-1', 'Observation'], ['f1', 'ehr-1', undefined]]);
});

test('what became of the documents sent last is for people who design forms', async (t) => {
  const auth = installTestAuth();
  const server = await startTestServer();
  t.after(async () => { auth.restore(); await server.close(); });
  const list = t.mock.method(verification, 'listFhirArrivals', async () => []);
  const ask = () => fetch(`${server.baseUrl}/api/forms/f1/fhir-arrivals`);
  auth.asUser(['form.execute', 'composition.write']);
  assert.equal((await ask()).status, 403);
  assert.equal(list.mock.callCount(), 0);
  auth.asUser(['form.execute', 'form.design']);
  assert.deepEqual(await (await ask()).json(), []);
  assert.deepEqual(list.mock.calls[0].arguments, ['f1']);
});
