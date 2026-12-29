const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const details = require('../../dist/services/technicalDetailsService');
const steps = require('../../dist/services/postCommitSteps');
const audit = require('../../dist/services/auditService');

test('raw documents, AQL and follow-up steps are for administrators only', async (t) => {
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => { auth.restore(); await server.close(); });
  const read = t.mock.method(details, 'getTechnicalDetails', async () => ({ sections: [] }));
  const document = t.mock.method(details, 'getSectionDocument', async () => ({}));
  const list = t.mock.method(details, 'listPostCommitSteps', async () => []);
  const retry = t.mock.method(steps, 'retryPostCommitStep', async () => 'completed');
  const events = [];
  t.mock.method(audit, 'writeAuditEvent', async (event) => { events.push(event); });
  const calls = [
    ['GET', '/composition-sessions/c1?encounterId=F-1'], ['GET', '/composition-sessions/c1/sections/s1/document'],
    ['GET', '/post-commit-steps?ehrId=e1&open=true'], ['POST', '/post-commit-steps/step-1/retry'],
  ];
  const statuses = () => Promise.all(calls.map(async ([method, path]) => (await fetch(`${server.baseUrl}/api/admin/technical${path}`, { method })).status));

  auth.asAnonymous();
  assert.deepEqual(await statuses(), [401, 401, 401, 401]);
  auth.asUser(['form.execute', 'composition.read', 'form.design']);
  assert.deepEqual(await statuses(), [403, 403, 403, 403]);
  assert.equal(read.mock.callCount() + document.mock.callCount() + list.mock.callCount() + retry.mock.callCount(), 0);

  auth.asAdmin();
  assert.deepEqual(await statuses(), [200, 200, 200, 200]);
  assert.deepEqual([read.mock.calls[0].arguments[0], read.mock.calls[0].arguments[1].userId, read.mock.calls[0].arguments[2]], ['c1', 'test-admin', 'F-1']);
  assert.deepEqual(list.mock.calls[0].arguments[0], { ehrId: 'e1', open: true });
  assert.deepEqual(events.map((event) => [event.action, event.resourceId, event.actorUserId]), [['post_commit_step.retry', 'step-1', 'test-admin']]);
  // Without a login there is no user record the audit entry could refer to.
  auth.asAdmin({ userId: 'development', issuer: 'forms:development' });
  assert.equal((await fetch(`${server.baseUrl}/api/admin/technical/post-commit-steps/step-1/retry`, { method: 'POST' })).status, 200);
  assert.equal(events[1].actorUserId, undefined);
});
