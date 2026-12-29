'use strict';

// The isolated demo (docs/demo.md): what it exposes, that it stays switched off
// everywhere else, and that its content matches its source. A running demo is
// checked by scripts/demo/smoke.mjs.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { createServer } = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const yaml = require('js-yaml');
const { checkOptStructure } = require('./opt-structure');
const { build, buildOpt, dirOf, fileOf, serialize } = require('../../examples/bundles/quellen');
const demo = require('../../examples/demo/quellen');

const ROOT = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const load = (file) => import(pathToFileURL(path.join(ROOT, file)).href);
const patientsFile = JSON.parse(read('examples/demo/patienten.json'));
const bundles = Object.fromEntries(Object.entries(patientsFile.packages).map(([slug, file]) => [slug, JSON.parse(read(file))]));

// --- isolation -------------------------------------------------------------

test('the demo publishes no port besides the one of the app', () => {
  const overlay = yaml.load(read('docker-compose.demo.yml'));
  for (const [name, service] of Object.entries(overlay.services)) {
    for (const key of ['ports', 'network_mode', 'privileged', 'volumes', 'networks']) assert.equal(key in service, false, `${name}: ${key}`);
  }
  const base = yaml.load(read('compose.yaml'));
  assert.deepEqual(Object.keys(overlay.services).sort(), Object.keys(base.services).sort(), 'no additional service');
  assert.deepEqual(Object.entries(base.services).filter(([, service]) => service.ports).map(([name]) => name), ['app']);
});

test('sign-in without a password is switched on in the demo overlay and nowhere else', () => {
  assert.match(yaml.load(read('docker-compose.demo.yml')).services.app.environment.ONEHR_DEMO_LOGIN, /^\$\{ONEHR_DEMO_LOGIN:\?/);
  const { stdout } = spawnSync('grep', ['-rl', 'ONEHR_DEMO_LOGIN', '--include=*.yml', '--include=*.yaml', '--include=Dockerfile*', '--include=.env*', '--include=*.sh', '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=.claude', '--exclude-dir=.demo', '.'], { cwd: ROOT, encoding: 'utf8' });
  assert.deepEqual(stdout.trim().split('\n').filter((file) => path.basename(file) !== '.env'), ['./docker-compose.demo.yml']);
});

test('no password of the demo is in the repository', () => {
  const overlay = yaml.load(read('docker-compose.demo.yml'));
  for (const service of Object.values(overlay.services)) for (const [name, value] of Object.entries(service.environment || {})) if (/PASSWORD|SECRET|KEY/.test(name)) assert.match(value, /^\$\{\w+:\?/, name);
  for (const file of ['.gitignore', '.dockerignore']) assert.match(read(file), /^\.demo\/?$/m, file);
});

test('credentials are random, stay with their databases and are only readable by their owner', async (t) => {
  const project = `onehr-demo-test-${process.pid}`;
  const file = path.join(ROOT, '.demo', `${project}.env`);
  const existed = fs.existsSync(path.dirname(file));
  t.after(() => { fs.rmSync(file, { force: true }); if (!existed) fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  // Docker is replaced: this test must not depend on it.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-docker-'));
  t.after(() => fs.rmSync(bin, { recursive: true }));
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\n[ "$1 $2" = "volume ls" ] && printf "%s" "$DOCKER_VOLUMES"\nexit 0\n', { mode: 0o755 });
  const create = (env = {}) => {
    const code = `import('${pathToFileURL(path.join(ROOT, 'scripts/demo/stack.mjs')).href}').then((s) => { try { console.log(JSON.stringify(s.ensureEnv())); } catch (error) { console.log(JSON.stringify({ message: error.message, hint: error.hint })); } })`;
    return JSON.parse(spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, ONEHR_DEMO_PROJECT: project, ...env } }).stdout);
  };
  const first = create();
  assert.equal(first.APP_ENV, 'test');
  const secrets = Object.entries(first).filter(([name]) => /PASSWORD/.test(name)).map(([, value]) => value);
  assert.equal(new Set(secrets).size, 4);
  for (const secret of secrets) assert.match(secret, /^[\w-]{32}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(create(), first, 'a second start keeps them');
  assert.deepEqual(create({ ONEHR_DEMO_PORT: '3100' }), { ...first, HOST_PORT: '3100' });
  assert.match(create({ ONEHR_DEMO_PORT: '80; rm' }).message, /not a port/);
  fs.rmSync(file);
  assert.match(create({ DOCKER_VOLUMES: 'old_db' }).hint, /demo:reset/, 'new passwords would not open old databases');
  assert.notDeepEqual(create(), first);
});

test('the address is the one of the codespace, or of this machine', async (t) => {
  const { appUrl } = await load('scripts/demo/stack.mjs');
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  delete process.env.CODESPACE_NAME;
  assert.equal(appUrl(3001), 'http://localhost:3001');
  Object.assign(process.env, { CODESPACE_NAME: 'fluffy-robot', GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev' });
  assert.equal(appUrl(3001), 'https://fluffy-robot-3001.app.github.dev');
});

test('the dev container forwards the app and nothing else, privately', () => {
  const config = JSON.parse(read('.devcontainer/devcontainer.json').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(config.forwardPorts, [3001]);
  assert.equal(config.portsAttributes['3001'].onAutoForward, 'openBrowser');
  assert.equal(config.otherPortsAttributes.onAutoForward, 'ignore');
  assert.doesNotMatch(JSON.stringify(config), /"visibility":"(public|org)"/);
  assert.deepEqual(config.hostRequirements, { cpus: 2, memory: '8gb', storage: '32gb' });
  assert.equal(config.postStartCommand, 'npm run --silent demo:start');
  const { scripts } = JSON.parse(read('package.json'));
  for (const command of ['start', 'stop', 'reset', 'status', 'seed']) assert.equal(scripts[`demo:${command}`], `node scripts/demo/cli.mjs ${command}`);
});

test('the waiting page answers until the preparation is done and passes its result on', async (t) => {
  const port = await new Promise((resolve) => { const probe = createServer().listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)); }); });
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts/demo/startup-page.mjs'), process.execPath, '-e', 'process.stdin.resume(); setTimeout(() => process.exit(3), 1500)'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const ended = new Promise((resolve) => child.on('close', resolve));
  const get = async (url) => { for (let attempt = 0; ; attempt += 1) try { return await fetch(`http://127.0.0.1:${port}${url}`); } catch (error) { if (attempt > 20) throw error; await new Promise((resolve) => setTimeout(resolve, 50)); } };
  const page = await get('/patients/DEMO-001');
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /OnEHR/);
  assert.equal((await get('/api/health/ready')).status, 503);
  assert.equal(await ended, 3, 'the app must not start on a database that was not upgraded');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'the port is free for the app');
});

// --- content ---------------------------------------------------------------

test('packages and patients match their source', async () => {
  // The scores in the documents come from the scripts of the forms, so this also compares what those calculate.
  assert.equal(demo.buildPatients(), read('examples/demo/patienten.json'), 'run node examples/demo/quellen');
  for (const paket of demo.pakete) {
    if (paket.template && !paket.templateDir) {
      const opt = fs.readFileSync(fileOf(paket, 'opt.xml'), 'utf8');
      assert.equal(opt, buildOpt(paket), paket.slug);
      assert.deepEqual(checkOptStructure(opt), [], paket.slug);
    }
    if (paket.partOnly || !fs.existsSync(path.join(ROOT, 'apps/api/dist/services/formBundleService.js'))) continue;
    assert.equal(serialize(await build(paket)), fs.readFileSync(path.join(dirOf(paket), paket.slug + '.json'), 'utf8'), paket.slug);
  }
});

test('the packages need no terminology server and nothing from outside', () => {
  for (const [slug, { manifest }] of Object.entries(bundles)) assert.deepEqual(Object.values(manifest.requirements).flat(), [], slug);
});

test('every patient is recognizably made up', () => {
  const { patients } = patientsFile;
  assert.equal(patients.length, 6);
  for (const patient of patients) {
    assert.match(patient.patientId, /^DEMO-\d{3}$/);
    assert.match(patient.lastName, /^(Beispiel|Muster|Testfall|Probe|Exempel|Leer)$/);
  }
});

test('every value of the documents belongs to a field the form has', async () => {
  const { resolveTimes } = await load('scripts/demo/seed.mjs');
  const keys = new Set();
  for (const patient of patientsFile.patients) for (const document of patient.documents) {
    assert.equal(keys.has(document.key), false, document.key);
    keys.add(document.key);
    const forms = bundles[document.form].content.forms.map((form) => form.definition);
    const blocks = forms.flatMap((form) => form.extensions?.['watehr.composition']?.pages.flatMap((page) => page.blocks) || []);
    for (const part of document.parts) {
      const block = blocks.find((entry) => entry.id === part.block);
      assert.ok(block, `${document.key}: ${part.block}`);
      const section = bundles[document.form].content.forms.find((form) => form.id === block.formId);
      assert.ok(section, `${document.key}: ${part.block} has a form`);
      const ids = new Set();
      (function walk(node) { ids.add(node.id); (node.children || []).forEach(walk); }(section.definition.layout));
      for (const id of Object.keys(part.values)) assert.ok(ids.has(id), `${document.key}: ${id}`);
      assert.doesNotMatch(JSON.stringify(resolveTimes(part.values, '2026-03-01')), /"-\d+ /, 'every relative time is resolved');
    }
  }
  assert.deepEqual(resolveTimes({ a: ['-5 10:30', 'x', { b: 3 }] }, '2026-03-02'), { a: ['2026-02-25T10:30', 'x', { b: 3 }] });
});
