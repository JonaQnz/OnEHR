import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getActiveEhrbaseConnection } from '../dist/config.js';

const ENV_KEYS = ['APP_ENV', 'ONEHR_TEST_EHRBASE_URL', 'DATA_DIR', 'EHRBASE_URL'];

let savedEnv;
let tempDir;

test.beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-config-test-'));
  fs.writeFileSync(path.join(tempDir, 'config.json'), JSON.stringify({
    ehrbaseConnections: [{
      id: 'c1',
      name: 'local',
      url: 'http://localhost:8080/ehrbase/rest/openehr/v1',
      authPlugin: 'none',
    }],
    activeEhrbaseConnectionId: 'c1',
  }));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.DATA_DIR = tempDir;
});

test.afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('getActiveEhrbaseConnection prefers the bundled TEST EHRbase when APP_ENV=test and ONEHR_TEST_EHRBASE_URL is set', () => {
  process.env.APP_ENV = 'test';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080/';

  const connection = getActiveEhrbaseConnection();

  assert.equal(connection.id, 'test-ehrbase');
  assert.equal(connection.name, 'TEST-EHRbase (Compose)');
  assert.equal(connection.url, 'http://ehrbase:8080/ehrbase/rest/openehr/v1');
  assert.equal(connection.authPlugin, 'none');
});

test('getActiveEhrbaseConnection ignores ONEHR_TEST_EHRBASE_URL when APP_ENV is not test', () => {
  process.env.APP_ENV = 'production';
  process.env.ONEHR_TEST_EHRBASE_URL = 'http://ehrbase:8080/';

  const connection = getActiveEhrbaseConnection();

  assert.equal(connection.id, 'c1');
  assert.equal(connection.name, 'local');
  assert.equal(connection.url, 'http://localhost:8080/ehrbase/rest/openehr/v1');
});

test('getActiveEhrbaseConnection falls back to the persisted active connection when APP_ENV=test but ONEHR_TEST_EHRBASE_URL is unset', () => {
  process.env.APP_ENV = 'test';

  const connection = getActiveEhrbaseConnection();

  assert.equal(connection.id, 'c1');
  assert.equal(connection.name, 'local');
  assert.equal(connection.url, 'http://localhost:8080/ehrbase/rest/openehr/v1');
});

test('a test never reads a config.json lying elsewhere', () => {
  const cwd = process.cwd();
  fs.mkdirSync(path.join(tempDir, 'data'));
  fs.renameSync(path.join(tempDir, 'config.json'), path.join(tempDir, 'data', 'config.json'));
  try {
    process.chdir(tempDir);
    assert.throws(getActiveEhrbaseConnection, /No EHRbase connection configured/);
    delete process.env.DATA_DIR;
    assert.throws(getActiveEhrbaseConnection, /No EHRbase connection configured/);
  } finally {
    process.chdir(cwd);
  }
});
