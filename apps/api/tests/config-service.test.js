const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  dataDirectory,
  getActiveEhrbaseConnection,
  getConfig,
  getEhrbaseConnections,
  getSafeConfig,
  parseAdminAllowlist,
  readUserAuthMode,
  saveConfig,
  settingsFile,
  initConfig,
} = require('../dist/services/configService');
const { getEhrbaseRequestConfig } = require('../dist/services/ehrbaseConnectionPlugins');

const CONNECTION_ENV_KEYS = [
  'APP_ENV',
  'ONEHR_TEST_EHRBASE_URL',
  'DEBUG_EHRBASE_URL',
  'DEBUG_EHRBASE_ACTIVE',
];

function snapshotEnv(keys) {
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('configuration never falls back to a source-code EHRbase password', () => {
  const previous = process.env.EHRBASE_PASS;
  delete process.env.EHRBASE_PASS;

  try {
    assert.equal(getConfig().ehrbasePass, undefined);
    assert.equal(getSafeConfig().ehrbasePass, '');
  } finally {
    if (previous === undefined) delete process.env.EHRBASE_PASS;
    else process.env.EHRBASE_PASS = previous;
  }
});

test('safe configuration masks an explicitly configured password', () => {
  const previous = process.env.EHRBASE_PASS;
  process.env.EHRBASE_PASS = 'test-secret';

  try {
    assert.equal(getConfig().ehrbasePass, 'test-secret');
    assert.equal(getSafeConfig().ehrbasePass, '***');
  } finally {
    if (previous === undefined) delete process.env.EHRBASE_PASS;
    else process.env.EHRBASE_PASS = previous;
  }
});

test('AI provider keys remain server-only and are masked in safe configuration', () => {
  const previousFormScriptKey = process.env.FORM_SCRIPT_AI_API_KEY;
  const previousOpenAiKey = process.env.OPENAI_API_KEY;
  process.env.FORM_SCRIPT_AI_API_KEY = 'ai-test-secret';
  process.env.OPENAI_API_KEY = 'fallback-secret';

  try {
    assert.equal(getConfig().scriptAiApiKey, 'ai-test-secret');
    assert.equal(getSafeConfig().scriptAiApiKey, '***');
  } finally {
    if (previousFormScriptKey === undefined) delete process.env.FORM_SCRIPT_AI_API_KEY;
    else process.env.FORM_SCRIPT_AI_API_KEY = previousFormScriptKey;
    if (previousOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousOpenAiKey;
  }
});

test('connection plugins keep no-auth requests credential-free and isolate Basic Auth', async () => {
  const noAuth = await getEhrbaseRequestConfig({
    id: 'test-no-auth', name: 'No auth', url: 'http://ehrbase.test/rest/openehr/v1/', authPlugin: 'none',
  });
  assert.equal(noAuth.ehrbaseUrl, 'http://ehrbase.test/rest/openehr/v1');
  assert.equal(noAuth.auth, undefined);
  assert.equal(noAuth.headers.Authorization, undefined);

  const basic = await getEhrbaseRequestConfig({
    id: 'test-basic', name: 'Basic', url: 'http://ehrbase.test/rest/openehr/v1', authPlugin: 'basic', username: 'test-user', password: 'test-secret',
  });
  assert.deepEqual(basic.auth, { username: 'test-user', password: 'test-secret' });
  assert.equal(basic.headers.Authorization, undefined);
});

test('parseAdminAllowlist normalizes a comma-separated env value: trims, lowercases, drops blanks', () => {
  assert.deepEqual(parseAdminAllowlist('Admin@Example.com, another@example.com ,, '), ['admin@example.com', 'another@example.com']);
  assert.deepEqual(parseAdminAllowlist(undefined), []);
  assert.deepEqual(parseAdminAllowlist(''), []);
  assert.deepEqual(parseAdminAllowlist('   '), []);
});

test('autosave and atomic-commit defaults preserve the pre-existing hardcoded behavior when nothing is configured', () => {
  const config = getConfig();
  assert.equal(config.autosaveEnabledByDefault, true);
  assert.equal(config.autosaveDebounceMsDefault, 2500);
  assert.equal(config.requireAtomicCommitByDefault, true);
  const safe = getSafeConfig();
  assert.equal(safe.autosaveEnabledByDefault, true);
  assert.equal(safe.autosaveDebounceMsDefault, 2500);
  assert.equal(safe.requireAtomicCommitByDefault, true);
});

test('patientCockpitFormParentId defaults to empty (legacy name match)', () => {
  assert.equal(getConfig().patientCockpitFormParentId, '');
  assert.equal(getSafeConfig().patientCockpitFormParentId, '');
});

test('TEST-only compose EHRbase is active when APP_ENV=test and ONEHR_TEST_EHRBASE_URL is set', () => {
  const previous = snapshotEnv(CONNECTION_ENV_KEYS);
  process.env.APP_ENV = 'test';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080/';
  delete process.env.DEBUG_EHRBASE_URL;
  delete process.env.DEBUG_EHRBASE_ACTIVE;

  try {
    const active = getActiveEhrbaseConnection();
    assert.equal(active.id, 'test-ehrbase');
    assert.equal(active.name, 'TEST-EHRbase (Compose)');
    assert.equal(active.url, 'http://ehrbase:8080/ehrbase/rest/openehr/v1');
    assert.equal(active.authPlugin, 'none');
    assert.equal(active.subjectNamespace, 'default');
    assert.ok(getEhrbaseConnections().some((connection) => connection.id === 'test-ehrbase'));
  } finally {
    restoreEnv(previous);
  }
});

test('TEST-only compose EHRbase is absent outside APP_ENV=test', () => {
  const previous = snapshotEnv(CONNECTION_ENV_KEYS);
  process.env.APP_ENV = 'production';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080/';
  delete process.env.DEBUG_EHRBASE_URL;
  delete process.env.DEBUG_EHRBASE_ACTIVE;

  try {
    assert.equal(getEhrbaseConnections().some((connection) => connection.id === 'test-ehrbase'), false);
    assert.notEqual(getActiveEhrbaseConnection().id, 'test-ehrbase');
  } finally {
    restoreEnv(previous);
  }
});

test('TEST-only compose EHRbase is absent when ONEHR_TEST_EHRBASE_URL is empty', () => {
  const previous = snapshotEnv(CONNECTION_ENV_KEYS);
  process.env.APP_ENV = 'test';
  delete process.env.ONEHR_TEST_EHRBASE_URL;
  delete process.env.DEBUG_EHRBASE_URL;
  delete process.env.DEBUG_EHRBASE_ACTIVE;

  try {
    assert.equal(getEhrbaseConnections().some((connection) => connection.id === 'test-ehrbase'), false);
    assert.notEqual(getActiveEhrbaseConnection().id, 'test-ehrbase');
  } finally {
    restoreEnv(previous);
  }
});

test('debug-active connection wins over TEST-only compose EHRbase', () => {
  const previous = snapshotEnv(CONNECTION_ENV_KEYS);
  process.env.APP_ENV = 'test';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080';
  process.env.DEBUG_EHRBASE_URL = 'http://debug-ehrbase:8080';
  process.env.DEBUG_EHRBASE_ACTIVE = 'true';

  try {
    const connections = getEhrbaseConnections();
    assert.ok(connections.some((connection) => connection.id === 'debug-ehrbase'));
    assert.ok(connections.some((connection) => connection.id === 'test-ehrbase'));
    assert.equal(getActiveEhrbaseConnection().id, 'debug-ehrbase');
  } finally {
    restoreEnv(previous);
  }
});

test('TEST-only compose EHRbase is runtime-only and never persisted or counted in saved connections', () => {
  const previous = snapshotEnv([...CONNECTION_ENV_KEYS, 'DATA_DIR']);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  process.env.DATA_DIR = tempDir;
  process.env.APP_ENV = 'test';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080';
  delete process.env.DEBUG_EHRBASE_URL;
  delete process.env.DEBUG_EHRBASE_ACTIVE;

  try {
    assert.throws(
      () => saveConfig({
        ehrbaseConnections: [
          { id: 'test-ehrbase', name: 'TEST-EHRbase (Compose)', url: 'http://ehrbase:8080/ehrbase/rest/openehr/v1', authPlugin: 'none' },
        ],
      }),
      /Configure one or two EHRbase connections/,
    );

    saveConfig({
      ehrbaseConnections: [
        { id: 'persisted-a', name: 'Persisted A', url: 'http://a.test/ehrbase/rest/openehr/v1', authPlugin: 'none' },
        { id: 'persisted-b', name: 'Persisted B', url: 'http://b.test/ehrbase/rest/openehr/v1', authPlugin: 'basic', username: 'u', password: 'p' },
        { id: 'test-ehrbase', name: 'TEST-EHRbase (Compose)', url: 'http://ehrbase:8080/ehrbase/rest/openehr/v1', authPlugin: 'none' },
      ],
    });

    const connections = getEhrbaseConnections();
    assert.deepEqual(
      connections.filter((connection) => connection.id.startsWith('persisted-')).map((connection) => connection.id),
      ['persisted-a', 'persisted-b'],
    );
    assert.equal(connections.filter((connection) => connection.id === 'test-ehrbase').length, 1);
    assert.equal(getActiveEhrbaseConnection().id, 'test-ehrbase');

    const saved = JSON.parse(fs.readFileSync(path.join(tempDir, 'config.json'), 'utf8'));
    assert.deepEqual(
      saved.ehrbaseConnections.map((connection) => connection.id),
      ['persisted-a', 'persisted-b'],
    );
  } finally {
    restoreEnv(previous);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fields a sign-in plugin declares are stored; whatever it does not call readable is masked', () => {
  const { pluginRegistry } = require('../dist/plugins/pluginRegistry');
  const { validateSettings } = require('../dist/services/settingsValidation');
  const previous = snapshotEnv(['DATA_DIR']);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  process.env.DATA_DIR = tempDir;
  const before = getEhrbaseConnections();
  const lookup = pluginRegistry.getConnectionAuthProvider;
  const provider = { id: 'demo-auth', displayName: 'Demo', fields: [{ key: 'tenantName', label: 'Mandant' }, { key: 'clientSecret', label: 'Schlüssel', type: 'secret' }], createRequestConfig: async () => ({ headers: {} }) };
  pluginRegistry.getConnectionAuthProvider = (id) => (id === 'demo-auth' ? provider : lookup.call(pluginRegistry, id));
  const stored = () => getEhrbaseConnections().find((item) => item.id === 'demo');
  const shown = () => getSafeConfig().ehrbaseConnections.find((item) => item.id === 'demo');
  try {
    const connection = { id: 'demo', name: 'Demo', url: 'https://ehr.example/rest', authPlugin: 'demo-auth', tenantName: 'nord', clientSecret: 'only-for-tests' };
    saveConfig({ ehrbaseConnections: [connection], activeEhrbaseConnectionId: 'demo' });
    assert.equal(stored().clientSecret, 'only-for-tests');
    assert.equal(fs.statSync(path.join(tempDir, 'config.json')).mode & 0o777, 0o600, 'credentials are for the owner only');
    assert.deepEqual(fs.readdirSync(tempDir), ['config.json'], 'no temporary file is left behind');
    assert.deepEqual([shown().tenantName, shown().clientSecret], ['nord', '***']);
    saveConfig({ ehrbaseConnections: [{ ...shown(), tenantName: 'sued' }] });
    assert.deepEqual([stored().tenantName, stored().clientSecret], ['sued', 'only-for-tests'], 'the mask does not overwrite the secret');
    assert.match(validateSettings({ ehrbaseConnections: [{ ...shown(), url: 'https://elsewhere.example/rest' }] }, getConfig()), /Schlüssel.*neu eingeben/, 'a stored secret never goes to a new address');
    pluginRegistry.getConnectionAuthProvider = () => undefined;
    assert.equal(shown().tenantName, '***', 'plugin off: nothing is known to be harmless');
  } finally {
    pluginRegistry.getConnectionAuthProvider = lookup;
    saveConfig({ ehrbaseConnections: before.filter((item) => !['debug-ehrbase', 'test-ehrbase'].includes(item.id)) });
    restoreEnv(previous);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('the mark as test system only holds for the address it was given for', () => {
  const previous = snapshotEnv(['DATA_DIR']);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  process.env.DATA_DIR = tempDir;
  const before = getEhrbaseConnections();
  const stored = () => getEhrbaseConnections().find((item) => item.id === 'purpose');
  const save = (more) => saveConfig({ ehrbaseConnections: [{ id: 'purpose', name: 'Demo', url: 'https://ehr.example/rest', authPlugin: 'none', systemPurpose: 'test', ...more }] });
  try {
    save();
    assert.equal(stored().systemPurpose, 'test');
    save({ name: 'Umbenannt' });
    assert.equal(stored().systemPurpose, 'test');
    save({ fhirBaseUrl: 'https://fhir.example' });
    assert.equal(stored().systemPurpose, undefined, 'documents would now end up in another FHIR server');
    save({ fhirBaseUrl: 'https://fhir.example' });
    assert.equal(stored().systemPurpose, 'test');
    save({ fhirBaseUrl: 'https://fhir.example', url: 'https://production.example/rest' });
    assert.equal(stored().systemPurpose, undefined);
    save({ fhirBaseUrl: 'https://fhir.example', url: 'https://production.example/rest', systemPurpose: 'anything' });
    assert.equal(stored().systemPurpose, undefined);
  } finally {
    saveConfig({ ehrbaseConnections: before.filter((item) => !['debug-ehrbase', 'test-ehrbase'].includes(item.id)) });
    restoreEnv(previous);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('a test neither reads nor replaces a config.json lying elsewhere; an installation still finds it', () => {
  const previous = snapshotEnv(['DATA_DIR', 'NODE_TEST_CONTEXT']);
  const cwd = process.cwd();
  const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-cwd-')));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  const other = path.join(elsewhere, 'data', 'config.json');
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(other, '{"note":"other installation"}');
  try {
    assert.ok(process.env.NODE_TEST_CONTEXT, 'node --test marks its files');
    process.chdir(elsewhere);
    process.env.DATA_DIR = empty;
    assert.equal(settingsFile(), undefined);

    delete process.env.DATA_DIR;
    assert.equal(settingsFile(), undefined);
    saveConfig({});
    assert.equal(settingsFile(), path.join(dataDirectory(), 'config.json'));
    assert.equal(path.dirname(dataDirectory()), os.tmpdir());
    fs.rmSync(dataDirectory(), { recursive: true });
    assert.equal(fs.readFileSync(other, 'utf8'), '{"note":"other installation"}');

    // Outside of a test. A checkout may have settings of its own, which come first.
    delete process.env.NODE_TEST_CONTEXT;
    process.env.DATA_DIR = empty;
    const ofCheckout = ['../../data/config.json', '../data/config.json'].map((file) => path.resolve(__dirname, file));
    assert.equal(settingsFile(), [...ofCheckout, other].find((file) => fs.existsSync(file)));
  } finally {
    process.chdir(cwd);
    restoreEnv(previous);
    fs.rmSync(elsewhere, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('a named DATA_DIR wins over a config.json lying elsewhere, and an unreadable one is kept', () => {
  const previous = snapshotEnv(['DATA_DIR', 'NODE_TEST_CONTEXT']);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-cwd-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  const cwd = process.cwd();
  const read = (dir) => fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  fs.mkdirSync(path.join(elsewhere, 'data'));
  fs.writeFileSync(path.join(elsewhere, 'data', 'config.json'), '{"note":"other installation"}');
  const errors = console.error;
  console.error = () => {};
  try {
    process.chdir(elsewhere);
    process.env.DATA_DIR = dataDir;
    // As in an installation: a test would not look elsewhere at all.
    delete process.env.NODE_TEST_CONTEXT;
    saveConfig({ pluginSettings: { demo: { a: 1 } } });
    assert.deepEqual(JSON.parse(read(dataDir)).pluginSettings, { demo: { a: 1 } });
    assert.equal(read(path.join(elsewhere, 'data')), '{"note":"other installation"}');

    fs.writeFileSync(path.join(dataDir, 'config.json'), '{"half": ');
    initConfig();
    assert.equal(fs.readFileSync(path.join(dataDir, 'config.json.unreadable'), 'utf8'), '{"half": ');
  } finally {
    console.error = errors;
    process.chdir(cwd);
    restoreEnv(previous);
    fs.rmSync(elsewhere, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the way people sign in: older settings name the platform, and without its connection local accounts stay', () => {
  const plugin = { authPlugin: 'some-platform' }, basic = { authPlugin: 'basic' };
  for (const [value, connection, expected] of [
    [undefined, plugin, 'local'], ['', plugin, 'local'], ['local', plugin, 'local'],
    ['platform', plugin, 'platform'], ['platform', basic, 'platform'],
    ['some-clinic-platform', plugin, 'platform'], [' some-clinic-platform ', plugin, 'platform'],
    ['some-clinic-platform', basic, 'local'], ['some-clinic-platform', { authPlugin: 'none' }, 'local'],
    ['disabled-development-only', plugin, 'disabled-development-only'],
  ]) assert.equal(readUserAuthMode(value, connection), expected, `${value} with ${connection.authPlugin}`);
});
