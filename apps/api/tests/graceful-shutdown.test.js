const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const yaml = require('js-yaml');
const { CLOSE_STEP_MS, DRAIN_MS, gracefulShutdown } = require('../dist/services/gracefulShutdown');

const API = path.join(__dirname, '..');

/** One request over a connection that would stay open. Resolves with an error code instead of failing. */
const get = (port, agent, url = '/api/health/ready') => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: url, agent }, (res) => {
    let body = '';
    res.on('data', (part) => { body += part; });
    res.on('end', () => resolve({ status: res.statusCode, connection: res.headers.connection, body }));
    res.on('error', (error) => resolve({ error: error.code }));
  }).on('error', (error) => resolve({ error: error.code }));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal}: a running request is answered, new ones are refused, then plugins and database are closed`, { timeout: 30_000 }, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-shutdown-'));
    const agent = new http.Agent({ keepAlive: true });
    const child = fork(path.join(API, 'dist/index.js'), {
      execArgv: ['-r', path.join(__dirname, 'support/stubbedStart.js')], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, PORT: '0', DATA_DIR: dataDir, WEB_DIST_DIR: '', FORM_BUILDER_PLUGINS: '', DATABASE_URL: 'postgresql://127.0.0.1:1/none' },
    });
    t.after(() => { child.kill('SIGKILL'); agent.destroy(); fs.rmSync(dataDir, { recursive: true, force: true }); });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part; });
    const events = [];
    const waiting = new Map();
    child.on('message', (message) => { events.push(message.event); waiting.get(message.event)?.(message); });
    const when = (event) => new Promise((resolve) => { waiting.set(event, resolve); });
    const exited = once(child, 'exit');

    const started = await Promise.race([when('listening'), exited.then(() => assert.fail(`the server did not start: ${output}`))]);
    const arrived = when('request');
    const running = get(started.port, agent);
    await arrived;
    const signalled = Date.now();
    child.kill(signal);
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    assert.deepEqual(await get(started.port), { error: 'ECONNREFUSED' }, 'nobody new gets in');
    // Whoever is impatient or sends the signal twice does not cut off the others.
    child.kill(signal);

    const answer = await running;
    assert.equal(answer.status, 200, JSON.stringify(answer));
    assert.equal(JSON.parse(answer.body).status, 'ready');
    assert.equal(answer.connection, 'close');
    assert.deepEqual(await exited, [0, null], output);
    assert.deepEqual(events.slice(-3), ['request', 'plugin stopped', 'database closed']);
    assert.ok(Date.now() - signalled < 5_000, 'it does not wait for the time to be up when nothing is left to do');
  });
}

test('a request that never ends does not hold up the end, and neither does a step that fails or hangs', { timeout: 10_000 }, async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  t.mock.method(console, 'log', () => {});
  const server = http.createServer(() => { /* never answers */ });
  const done = [];
  const stop = gracefulShutdown(server, [
    async () => { done.push('fails'); throw new Error('patient Muster'); },
    () => { done.push('hangs'); return new Promise(() => {}); },
    async () => { done.push('last'); },
  ], { drainMs: 100, stepMs: 50 });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const arrived = once(server, 'request');
  const cutOff = get(port);
  await arrived;
  await Promise.all([stop(), stop()]);
  assert.deepEqual(done, ['fails', 'hangs', 'last'], 'each step runs once');
  assert.deepEqual(await cutOff, { error: 'ECONNRESET' });
  assert.match(warnings[0], /cut off \{"runningRequests":1\}/);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every((line) => !line.includes('Muster')));
});

test('everything is closed before Docker kills the process', () => {
  const { app } = yaml.load(fs.readFileSync(path.join(API, '../../compose.yaml'), 'utf8')).services;
  const [, seconds] = /^(\d+)s$/.exec(app.stop_grace_period ?? '10s') ?? assert.fail('stop_grace_period in seconds');
  // Two steps in index.ts: the plugins and the database.
  assert.ok(DRAIN_MS + 2 * CLOSE_STEP_MS < Number(seconds) * 1000);
});
