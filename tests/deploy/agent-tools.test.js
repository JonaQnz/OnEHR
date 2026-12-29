'use strict';

// Agent tools contract tests.
//
// project.yaml declares Claude's app tools (AI Dev Home agent_tools) that run
// via `docker exec -i` inside the running TEST app container. Their MCP servers
// must be built into the image, so these tests tie project.yaml to the
// Dockerfile and to the package manifests.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function loadYaml(relativePath) {
  return yaml.load(read(relativePath));
}

const COMMAND_PACKAGE = /^packages\/([^/]+)\/dist\/index\.js$/;

test('project.yaml: agent_tools are well-formed and bounded', () => {
  const contract = loadYaml('project.yaml');
  const tools = contract.agent_tools;
  assert.ok(Array.isArray(tools), 'project.yaml defines agent_tools');
  assert.ok(tools.length > 0, 'agent_tools is not empty');
  assert.ok(tools.length <= 5, 'at most 5 agent_tools entries');

  const names = tools.map((tool) => tool && tool.name);
  for (const name of names) {
    assert.equal(typeof name, 'string', 'every agent_tools entry has a name');
    assert.ok(name.length > 0, 'agent_tools name is not empty');
    assert.notEqual(name, 'aidhub', 'agent_tools must not be named aidhub');
  }
  assert.equal(new Set(names).size, names.length, 'agent_tools names are unique');
});

test('project.yaml: every agent_tool runs node against a packages/<folder>/dist/index.js entry on service app', () => {
  const contract = loadYaml('project.yaml');
  const compose = loadYaml('compose.yaml');
  const services = compose.services || {};
  const tools = contract.agent_tools || [];
  assert.ok(tools.length > 0, 'project.yaml defines agent_tools');

  assert.ok(
    Object.prototype.hasOwnProperty.call(services, 'app'),
    'compose.yaml defines the app service',
  );

  for (const tool of tools) {
    assert.equal(tool.service, 'app', `tool "${tool.name}" runs on service app`);
    assert.ok(
      Object.prototype.hasOwnProperty.call(services, tool.service),
      `tool "${tool.name}" service exists in compose.yaml`,
    );
    assert.ok(Array.isArray(tool.command), `tool "${tool.name}" command is an array`);
    assert.equal(tool.command[0], 'node', `tool "${tool.name}" command starts with node`);
    assert.match(
      String(tool.command[1]),
      COMMAND_PACKAGE,
      `tool "${tool.name}" command[1] points at packages/<folder>/dist/index.js`,
    );
  }
});

test('Dockerfile: builds every agent_tool package workspace', () => {
  const contract = loadYaml('project.yaml');
  const dockerfile = read('Dockerfile');
  const tools = contract.agent_tools || [];
  assert.ok(tools.length > 0, 'project.yaml defines agent_tools');

  for (const tool of tools) {
    const match = String(tool.command && tool.command[1]).match(COMMAND_PACKAGE);
    assert.ok(match, `tool "${tool.name}" command[1] matches the package path pattern`);
    const folder = match[1];
    const manifest = JSON.parse(read(`packages/${folder}/package.json`));
    assert.equal(typeof manifest.name, 'string', `packages/${folder}/package.json has a name`);
    assert.ok(
      dockerfile.includes(`npm run build --workspace=${manifest.name}`),
      `Dockerfile builds workspace ${manifest.name} for tool "${tool.name}"`,
    );
  }
});

test('Dockerfile: openehr-architect-mcp builds before formbuilder-mcp-server after build:packages', () => {
  const dockerfile = read('Dockerfile');
  const packagesAt = dockerfile.indexOf('npm run build:packages');
  const openEhrAt = dockerfile.indexOf('npm run build --workspace=openehr-architect-mcp');
  const formbuilderAt = dockerfile.indexOf('npm run build --workspace=formbuilder-mcp-server');

  assert.ok(packagesAt !== -1, 'Dockerfile runs npm run build:packages');
  assert.ok(openEhrAt !== -1, 'Dockerfile builds openehr-architect-mcp');
  assert.ok(formbuilderAt !== -1, 'Dockerfile builds formbuilder-mcp-server');
  assert.ok(packagesAt < openEhrAt, 'openehr-architect-mcp builds after build:packages');
  assert.ok(openEhrAt < formbuilderAt, 'openehr-architect-mcp builds before formbuilder-mcp-server');
});

test('project.yaml: agent_tool env values are strings and FORMBUILDER_API_URL targets local TEST API', () => {
  const contract = loadYaml('project.yaml');
  const tools = contract.agent_tools || [];
  assert.ok(tools.length > 0, 'project.yaml defines agent_tools');

  const formbuilder = tools.find((tool) => tool.name === 'formbuilder');
  assert.ok(formbuilder, 'project.yaml defines the formbuilder agent_tool');
  const formbuilderEnv = formbuilder.env || {};
  assert.equal(
    formbuilderEnv.FORMBUILDER_API_URL,
    'http://127.0.0.1:3001',
    'formbuilder FORMBUILDER_API_URL targets 127.0.0.1:3001',
  );

  for (const tool of tools) {
    for (const [key, value] of Object.entries(tool.env || {})) {
      assert.equal(
        typeof value,
        'string',
        `tool "${tool.name}" env ${key} is a string`,
      );
    }
    if (Object.prototype.hasOwnProperty.call(tool.env || {}, 'FORMBUILDER_API_URL')) {
      const url = new URL(tool.env.FORMBUILDER_API_URL);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.port, '3001');
    }
  }
});
