const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { writeAuditEvent } = require('../dist/services/auditService');

test('what someone without a user record did is recorded, and other failures stay failures', async (t) => {
  const written = []; let code = 'P2003';
  const original = prisma.auditEvent.create;
  prisma.auditEvent.create = async ({ data }) => { if (data.actorUserId === 'development') throw Object.assign(new Error('x'), { code }); written.push(data); };
  t.after(() => { prisma.auditEvent.create = original; });
  await writeAuditEvent({ actorUserId: 'u1', action: 'a', resourceType: 'r' });
  await writeAuditEvent({ actorUserId: 'development', action: 'b', resourceType: 'r', metadata: { n: 1 } });
  assert.deepEqual(written, [{ actorUserId: 'u1', action: 'a', resourceType: 'r', metadata: {} }, { action: 'b', resourceType: 'r', metadata: { n: 1, actorUserId: 'development' } }]);
  code = 'P1001';
  await assert.rejects(writeAuditEvent({ actorUserId: 'development', action: 'c', resourceType: 'r' }));
});
