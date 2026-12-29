const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { seedTestTemplates } = require('../dist/services/testTemplateSeeder.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-test-templates-'));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function writeTemplate(dir, name, templateId) {
  const content = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<template>',
    '  <template_id>',
    `    <value>${templateId}</value>`,
    '  </template_id>',
    '</template>',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, name), content, 'utf8');
  return content;
}

function fakeResponse(status, body = '') {
  return {
    status,
    ok: status >= 200 && status < 300,
    async text() {
      return body;
    },
    async json() {
      return JSON.parse(body);
    },
  };
}

function headerValue(init, name) {
  const headers = init && init.headers;
  if (!headers) return undefined;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => String(key).toLowerCase() === name.toLowerCase());
    return found ? found[1] : undefined;
  }
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found ? found[1] : undefined;
}

test('seedTestTemplates skips outside APP_ENV=test and when ONEHR_TEST_EHRBASE_URL is empty', async () => {
  const dir = makeTempDir();
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return fakeResponse(201);
  };
  writeTemplate(dir, 'a.opt.xml', 'x.v1');

  try {
    const prodResult = await seedTestTemplates({
      env: { APP_ENV: 'prod', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
      dir,
      fetchImpl,
      log: (line) => logs.push(line),
      retryDelayMs: 0,
    });
    assert.deepEqual(prodResult, { uploaded: [], existing: [], failed: [], skipped: true });
    assert.equal(calls.length, 0);

    const noUrlResult = await seedTestTemplates({
      env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: '   ' },
      dir,
      fetchImpl,
      log: (line) => logs.push(line),
      retryDelayMs: 0,
    });
    assert.deepEqual(noUrlResult, { uploaded: [], existing: [], failed: [], skipped: true });
    assert.equal(calls.length, 0);
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates skips when the template directory does not exist', async () => {
  const dir = makeTempDir();
  const missingDir = path.join(dir, 'missing-templates');
  const calls = [];

  try {
    const result = await seedTestTemplates({
      env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
      dir: missingDir,
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), init });
        return fakeResponse(201);
      },
      log: () => {},
      retryDelayMs: 0,
    });

    assert.deepEqual(result, { uploaded: [], existing: [], failed: [], skipped: true });
    assert.equal(calls.length, 0);
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates uploads every *.opt.xml sorted as application/xml and treats 409 as existing', async () => {
  const dir = makeTempDir();
  const calls = [];
  const logs = [];
  const expectedUrl = 'http://ehrbase:8080/ehrbase/rest/openehr/v1/definition/template/adl1.4';

  try {
    const bContent = writeTemplate(dir, 'b.opt.xml', 'y.v1');
    const aContent = writeTemplate(dir, 'a.opt.xml', 'x.v1');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a template', 'utf8');
    fs.writeFileSync(path.join(dir, 'ignored.xml'), '<not-an-opt/>', 'utf8');

    const statuses = [201, 409];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init: init || {} });
      const status = statuses[calls.length - 1];
      return fakeResponse(status, status === 201 ? '{}' : '{"message":"already exists"}');
    };

    const result = await seedTestTemplates({
      env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080/' },
      dir,
      fetchImpl,
      log: (line) => logs.push(line),
      retryDelayMs: 0,
    });

    assert.deepEqual(result, { uploaded: ['x.v1'], existing: ['y.v1'], failed: [], skipped: false });
    assert.equal(calls.length, 2);

    assert.equal(calls[0].url, expectedUrl);
    assert.equal(calls[1].url, expectedUrl);
    for (const call of calls) {
      assert.equal(String(call.init.method).toUpperCase(), 'POST');
      assert.equal(headerValue(call.init, 'content-type'), 'application/xml');
      assert.equal(headerValue(call.init, 'accept'), 'application/xml');
    }
    assert.equal(calls[0].init.body, aContent);
    assert.equal(calls[1].init.body, bContent);

    assert.ok(logs.includes('[TEST TEMPLATE SEED] uploaded=1 existing=1 failed=0'));
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates reads the bundled UI-test fixtures by default', async () => {
  const FIXTURE_DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'ui-test-templates');
  const expected = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.opt.xml'));
  const calls = [];

  const result = await seedTestTemplates({
    env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return fakeResponse(201, '');
    },
    log: () => {},
    retryDelayMs: 0,
  });

  assert.equal(result.skipped, false);
  assert.deepEqual(result.failed, []);
  assert.equal(calls.length, expected.length);
  assert.ok(result.uploaded.includes('ui_test_vital_signs_icu.v1'));
  assert.ok(result.uploaded.includes('ui_test_aufnahme.v1'));
  for (const call of calls) {
    assert.equal(headerValue(call.init, 'accept'), 'application/xml');
    assert.equal(headerValue(call.init, 'content-type'), 'application/xml');
  }
});

test('seedTestTemplates logs failed uploads with status but no upstream body and never throws', async () => {
  const dir = makeTempDir();
  const logs = [];
  const calls = [];
  const body = `invalid template ${'z'.repeat(400)}`;

  try {
    writeTemplate(dir, 'a.opt.xml', 'x.v1');
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      return fakeResponse(400, body);
    };

    let result;
    await assert.doesNotReject(async () => {
      result = await seedTestTemplates({
        env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
        dir,
        fetchImpl,
        log: (line) => logs.push(line),
        retryDelayMs: 0,
      });
    });

    assert.deepEqual(result, { uploaded: [], existing: [], failed: ['x.v1'], skipped: false });
    assert.equal(calls.length, 1);
    assert.ok(logs.includes('[TEST TEMPLATE SEED] x.v1 failed: 400'));
    assert.ok(!logs.join(' ').includes(body.slice(0, 20)));
    assert.ok(logs.includes('[TEST TEMPLATE SEED] uploaded=0 existing=0 failed=1'));
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates marks thrown fetches as failed and never throws', async () => {
  const dir = makeTempDir();
  const logs = [];
  const calls = [];

  try {
    writeTemplate(dir, 'a.opt.xml', 'x.v1');
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      throw new Error('connect ECONNREFUSED');
    };

    let result;
    await assert.doesNotReject(async () => {
      result = await seedTestTemplates({
        env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
        dir,
        fetchImpl,
        log: (line) => logs.push(line),
        retryDelayMs: 0,
      });
    });

    assert.deepEqual(result, { uploaded: [], existing: [], failed: ['x.v1'], skipped: false });
    assert.ok(calls.length >= 1 && calls.length <= 11, `expected bounded retries, got ${calls.length} calls`);
    assert.ok(logs.some((line) => line.includes('x.v1') && line.includes('failed')));
    assert.ok(logs.includes('[TEST TEMPLATE SEED] uploaded=0 existing=0 failed=1'));
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates retries the whole run after network errors and succeeds on retry', async () => {
  const dir = makeTempDir();
  const calls = [];

  try {
    writeTemplate(dir, 'a.opt.xml', 'x.v1');
    writeTemplate(dir, 'b.opt.xml', 'y.v1');

    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length <= 2) {
        throw new Error('EHRbase is still starting');
      }
      return fakeResponse(calls.length === 3 ? 201 : 409, '{}');
    };

    const result = await seedTestTemplates({
      env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
      dir,
      fetchImpl,
      log: () => {},
      retryDelayMs: 0,
    });

    assert.deepEqual(result, { uploaded: ['x.v1'], existing: ['y.v1'], failed: [], skipped: false });
    assert.equal(calls.length, 4);
  } finally {
    removeDir(dir);
  }
});

test('seedTestTemplates does not retry when the run mixes network errors with non-network failures', async () => {
  const dir = makeTempDir();
  const calls = [];

  try {
    writeTemplate(dir, 'a.opt.xml', 'x.v1');
    writeTemplate(dir, 'b.opt.xml', 'y.v1');

    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) return fakeResponse(400, 'bad template');
      throw new Error('connection reset');
    };

    const result = await seedTestTemplates({
      env: { APP_ENV: 'test', ONEHR_TEST_EHRBASE_URL: 'http://ehrbase:8080' },
      dir,
      fetchImpl,
      log: () => {},
      retryDelayMs: 0,
    });

    assert.deepEqual(result, { uploaded: [], existing: [], failed: ['x.v1', 'y.v1'], skipped: false });
    assert.equal(calls.length, 2);
  } finally {
    removeDir(dir);
  }
});

test('start() imports seedTestTemplates and calls it fire-and-forget after server.listen', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8');

  assert.match(source, /import\s*\{[^}]*\bseedTestTemplates\b[^}]*\}\s*from\s*['"]\.\/services\/testTemplateSeeder['"]/);

  const startAt = source.indexOf('async function start()');
  assert.ok(startAt >= 0, 'start() must exist');
  const startBody = source.slice(startAt);
  const listenAt = startBody.indexOf('server.listen(');
  const seedCallAt = startBody.search(/\bseedTestTemplates\s*\(/);

  assert.ok(listenAt >= 0, 'start() must call server.listen(...)');
  assert.ok(seedCallAt > listenAt, 'seedTestTemplates() must be called after server.listen(...)');
  assert.match(startBody, /\bvoid\s+seedTestTemplates\s*\(\s*\)/);
  assert.doesNotMatch(startBody, /await\s+seedTestTemplates\s*\(/);
});
