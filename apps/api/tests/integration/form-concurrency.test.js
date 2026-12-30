const test = require('node:test');
const assert = require('node:assert/strict');

// Run only against the dedicated loopback database from tests/fixtures/hub-stack.yml.
test('Two designers against PostgreSQL and the real Forms HTTP API', { skip: process.env.FORM_CONCURRENCY_TEST !== '1' }, async t => {
  process.env.DATABASE_URL = process.env.FORMS_TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:15482/hub_test';
  const { startTestServer } = require('../support/httpServer');
  const prisma = require('../../dist/db/prisma').default;
  const auth = require('../../dist/services/userAuthService');
  const original = auth.getCurrentAuthContext;
  auth.getCurrentAuthContext = async req => {
    const userId = req.get('X-Test-Designer');
    return {
      principal: {
        userId, subject: userId, issuer: 'test', authSource: 'local', roles: ['ADMIN'],
        permissions: ['form.design', 'form.execute', 'form.publish']
      }, sessionId: userId
    };
  };
  const server = await startTestServer();
  const roots = [];
  t.after(async () => {
    auth.getCurrentAuthContext = original;
    await server.close();
    await prisma.compositionSession.deleteMany({ where: { compositionFormId: { in: roots } } });
    await prisma.formSession.deleteMany({ where: { formId: { in: roots } } });
    await prisma.form.deleteMany({ where: { parent_id: { in: roots } } });
    await prisma.$disconnect();
  });
  const call = async (path, method = 'GET', body, tag, who = 'alpha', resource = 'forms') => {
    const res = await fetch(server.baseUrl + '/api/' + resource + path, {
      method, headers: {
        'X-Test-Designer': who,
        'Content-Type': 'application/json', ...(tag && { 'If-Match': tag })
      }, body: JSON.stringify(body)
    });
    return { status: res.status, tag: res.headers.get('etag'), data: await res.json() };
  };
  const create = async kind => {
    const res = await call('', 'POST', { name: 'Concurrency ' + kind, kind });
    assert.equal(res.status, 201);
    roots.push(res.data.form.id);
    return '/' + res.data.form.id;
  };
  const action = (path, op, tag, user) => call(path + '/' + op, 'POST', undefined, tag, user);
  const versions = async path => prisma.form.findMany({ where: { parent_id: path.slice(1) } });
  for (const kind of ['form', 'composition']) {
    await t.test(kind + ': simultaneous saves, stale retry and deliberate reload', async () => {
      const path = await create(kind);
      const views = await Promise.all(['alpha', 'beta'].map(who => call(path, 'GET', undefined, undefined, who)));
      const save = (view, who) => call(path, 'PUT', { ...view.data.canonical_json, name: who }, view.tag, who);
      const results = await Promise.all(views.map((v, i) => save(v, i ? 'beta' : 'alpha')));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 412]);
      const winner = results.find(r => r.status === 200);
      const current = await call(path);
      assert.equal(current.tag, '"rev-1"');
      assert.equal(current.data.name, winner.data.name);
      assert.equal((await save(views[1], 'stale')).status, 412);
      assert.equal((await save(current, 'merged')).tag, '"rev-2"');
      assert.equal((await call(path)).data.name, 'merged');
    });
  }
  await t.test('a slow database does not end a change halfway', async () => {
    const path = await create('form');
    // Longer than the five seconds Prisma allows by itself.
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_sleep(6)`;
      await tx.form.update({ where: { id: path.slice(1) }, data: { name: 'slow' } });
    });
    assert.equal((await prisma.form.findUnique({ where: { id: path.slice(1) } })).name, 'slow');
  });
  await t.test('parallel draft creation and restore allocate distinct versions', async () => {
    const path = await create('form');
    assert.equal((await action(path, 'publish')).status, 200);
    const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => action(path, i % 2 ? 'restore' : 'create-draft', undefined, i % 2 ? 'beta' : 'alpha')));
    assert.ok(responses.every(r => r.status === 201), responses.map(r => r.status).join(','));
    const labels = responses.map(r => r.data.form.version);
    assert.equal(new Set(labels).size, 8, labels.join(','));
  });
  await t.test('concurrent sibling publication leaves one active version', async () => {
    const path = await create('form');
    assert.equal((await action(path, 'publish')).status, 200);
    const drafts = [];
    for (let i = 0; i < 5; i++) drafts.push((await action(path, 'create-draft')).data.form);
    const results = await Promise.all(drafts.map((d, i) => action('/' + d.id, 'publish', undefined, i % 2 ? 'beta' : 'alpha')));
    assert.ok(results.some(r => r.status === 200));
    assert.ok(results.every(r => [200, 409].includes(r.status)));
    const rows = await versions(path);
    assert.equal(rows.filter(r => r.status === 'published').length, 1);
    assert.ok(rows.every(r => r.canonical_json.status === r.status));
  });
  for (const op of ['publish', 'archive', 'delete', 'apply-template', 'restore', 'create-draft']) {
    await t.test(op + ' refuses a stale dashboard or designer revision', async () => {
      const path = await create('form');
      const view = await call(path);
      const result = await call(path, 'PUT', { ...view.data.canonical_json, name: 'newer edit' }, view.tag);
      assert.equal(result.status, 200);
      const stale = await call(path + '/' + op, 'POST', { templateId: 'missing' }, view.tag, 'beta');
      assert.equal(stale.status, 412);
      const after = await call(path);
      assert.equal(after.data.status, 'draft');
      assert.equal(after.data.name, 'newer edit');
      assert.equal(after.tag, result.tag);
    });
  }

  await t.test('package updates and manual drafts share one version sequence', async () => {
    const { defaultBundleDeps } = require('../../dist/services/formBundleService');
    const path = await create('form');
    const original = (await call(path)).data;
    const copies = Array.from({ length: 4 }, () => {
      const id = require('node:crypto').randomUUID();
      return defaultBundleDeps.createForm({
        id, parent_id: original.id, name: 'Package', status: 'draft',
        version: '1.1.0-draft', canonical_json: { ...original.canonical_json, id, version: '1.1.0-draft' }
      });
    });
    await Promise.all([...copies, action(path, 'create-draft'), action(path, 'restore')]);
    const rows = await versions(path);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.map(r => r.version)).size, 7);
    assert.ok(rows.every(r => r.version === r.canonical_json.version));
  });

  const session = (path, method, body, who) => call(path, method, body, undefined, who, 'form-sessions');
  const launch = async () => {
    const path = await create('composition');
    assert.equal((await action(path, 'publish')).status, 200);
    return (mode, who = 'alpha', forceNew = false) => session('', 'POST', { formId: path.slice(1), patientId: 'synthetic-' + path.slice(1), mode, forceNew }, who);
  };
  await t.test('parallel edits reuse a session only for the same owner, create stays independent', async () => {
    const open = await launch();
    const edits = await Promise.all(Array.from({ length: 8 }, () => open('edit')));
    assert.ok(edits.every(r => r.status === 201), edits.map(r => r.status).join(','));
    const ids = new Set(edits.map(r => r.data.id));
    assert.equal(ids.size, 1);
    const others = await Promise.all([open('edit', 'beta'), open('edit', 'alpha', true), open('create'), open('create')]);
    assert.ok(others.every(r => r.status === 201));
    for (const other of others) ids.add(other.data.id);
    assert.equal(ids.size, 5);
  });
  await t.test('two tabs editing values, idempotent retry and cross-user isolation', async () => {
    const open = await launch();
    const start = await open('create');
    assert.equal(start.status, 201);
    const path = '/' + start.data.id;
    const save = (note, who = 'alpha') => session(path, 'PATCH', { values: { note }, expectedRevision: start.data.revision }, who);
    assert.equal((await save('foreign', 'beta')).status, 403);
    const results = await Promise.all([save('A'), save('B')]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const winner = results.find(r => r.status === 200).data;
    const retry = await save(winner.values.note);
    assert.equal(retry.status, 200);
    assert.equal(retry.data.revision, start.data.revision + 1);
    assert.equal((await session(path, 'GET', undefined, 'beta')).status, 403);
    assert.deepEqual((await session(path, 'GET')).data.values, winner.values);
  });

  await t.test('a composition resumes once per user, explicit new launches stay separate', async () => {
    const path = await create('composition');
    assert.equal((await action(path, 'publish')).status, 200);
    const open = (who = 'alpha', forceNew = false) => call('', 'POST', {
      compositionFormId: path.slice(1), patientId: 'synthetic-' + path.slice(1), forceNew
    }, undefined, who, 'composition-sessions');
    const responses = await Promise.all(Array.from({ length: 8 }, () => open()));
    assert.ok(responses.every(r => r.status === 201), responses.map(r => r.status).join(','));
    const ids = new Set(responses.map(r => r.data.id));
    assert.equal(ids.size, 1);
    for (const other of [await open('beta'), await open('alpha', true)]) {
      assert.equal(other.status, 201);
      ids.add(other.data.id);
    }
    assert.equal(ids.size, 3);
  });
});
