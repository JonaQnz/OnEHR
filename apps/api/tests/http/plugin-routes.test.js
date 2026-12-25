const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const prisma = require('../../dist/db/prisma').default;
const configService = require('../../dist/services/configService');
const { getPluginPackageStatuses, loadPluginPackage, unloadPluginPackage } = require('../../dist/plugins/pluginRegistry');

const ICD = 'formbuilder-plugin-icd10gm';

test('Plugin store: metadata, guarded loading, audit and source export', async t => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const original = { create: prisma.auditEvent.create, save: configService.saveConfig };
  const events = [];
  prisma.auditEvent.create = async ({ data }) => { events.push(data); return data; };
  configService.saveConfig = () => {};
  t.after(async () => {
    unloadPluginPackage(ICD);
    prisma.auditEvent.create = original.create; configService.saveConfig = original.save;
    auth.restore(); await server.close();
  });
  const call = (path = '', body) => fetch(server.baseUrl + '/api/plugins' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});

  auth.asUser(['form.execute']);
  assert.deepEqual((await (await call()).json()).packages, [], 'the store is for administrators');
  assert.equal((await call('/load', { packageName: ICD })).status, 403);
  assert.equal((await call(`/packages/${ICD}/source`)).status, 403);

  auth.asAdmin();
  const packages = (await (await call()).json()).packages;
  const icd = packages.find((item) => item.packageName === ICD);
  assert.deepEqual([icd.enabled, icd.category, icd.permissions, icd.requires[0].capability], [false, 'Terminologie', ['network:request'], 'import']);
  assert.equal(packages.find((item) => item.packageName === 'formbuilder-plugin-clinical-scores').builtIn, true);

  // Installed npm packages that are no plugins must not run, nor what is part of the web app.
  for (const packageName of ['express', 'formbuilder-mcp-server', 'formbuilder-plugin-clinical-scores', '../x']) {
    assert.equal((await call('/load', { packageName })).status, 404, packageName);
  }
  assert.equal(events.length, 0);

  assert.equal((await call('/load', { packageName: ICD })).status, 201);
  assert.equal((await call('/unload', { packageName: ICD })).status, 200);
  assert.deepEqual(events.map((event) => [event.action, event.resourceId, event.actorUserId]), [['plugin.enabled', ICD, 'test-admin'], ['plugin.disabled', ICD, 'test-admin']]);
  assert.deepEqual(events[0].metadata.permissions, ['network:request']);

  // Without a log entry nothing is switched on, but switching off still works.
  const enabled = async () => (await (await call()).json()).packages.find((item) => item.packageName === ICD).enabled;
  const working = prisma.auditEvent.create;
  prisma.auditEvent.create = async () => { throw new Error('database down'); };
  assert.equal((await call('/load', { packageName: ICD })).status, 503);
  assert.equal(await enabled(), false);
  await loadPluginPackage(ICD);
  assert.equal((await call('/unload', { packageName: ICD })).status, 200);
  assert.equal(await enabled(), false);
  prisma.auditEvent.create = working;

  assert.equal((await call('/packages/express/source')).status, 404);
  const source = await (await call(`/packages/${ICD}/source`)).json();
  const paths = source.files.map((file) => file.path);
  assert.ok(paths.includes('package.json') && paths.includes('src/index.ts'));
  assert.ok(!paths.some((path) => /^(dist|node_modules)\//.test(path)));
});

test('widgets reach the form builder with their own chart and normal range', async t => {
  const server = await startTestServer();
  const auth = installTestAuth();
  const original = { functions: prisma.aqlFunction.findMany, widgets: prisma.dataWidget.findMany };
  const widget = (id, configuration) => ({ id, name: id, description: null, aqlFunctionId: 'query', configuration: { packageName: 'Labor', valueColumn: 'wert', ...configuration } });
  prisma.aqlFunction.findMany = async () => [];
  prisma.dataWidget.findMany = async () => [
    widget('werte', { display: 'matrix', labelColumn: 'name', timeColumn: 'zeit' }),
    widget('verlauf', { display: 'timeline', timeColumn: 'zeit' }),
    widget('kalium', { display: 'metric', referenceRange: { min: 3.5, max: 5 } }),
    widget('alt', { display: 'unbekannt' }),
  ];
  t.after(async () => {
    prisma.aqlFunction.findMany = original.functions; prisma.dataWidget.findMany = original.widgets;
    auth.restore(); await server.close();
  });
  auth.asAdmin();
  const { packages } = await (await fetch(server.baseUrl + '/api/plugins/widget-packages')).json();
  const { widgets } = packages.find((item) => item.label === 'Labor');
  assert.deepEqual(widgets.map((item) => [item.id, item.chart.type, item.referenceRange]), [
    ['werte', 'matrix', undefined], ['verlauf', 'timeline', undefined], ['kalium', 'metric', { min: 3.5, max: 5 }], ['alt', 'table', undefined],
  ]);
});

test('every bundled plugin announces its real permissions and passes the check of the hub', async () => {
  const { validatePluginSource } = require('../../../../registry-kit/plugin.cjs');
  const { exportPluginSource } = require('../../dist/services/pluginSourceService');
  const { pluginPackageFolder } = require('../../dist/plugins/pluginRegistry');
  // Check each workspace explicitly. A stale package in node_modules must
  // never compensate for a missing bundled plugin.
  const fs = require('node:fs'), path = require('node:path');
  const root = path.resolve(__dirname, '../../../../packages');
  const installed = new Map(getPluginPackageStatuses().map(item => [item.packageName, item]));
  const bundled = fs.readdirSync(root).map(dir => path.join(root, dir, 'package.json'))
    .filter(file => fs.existsSync(file)).map(file => JSON.parse(fs.readFileSync(file, 'utf8')))
    .filter(pkg => pkg.name.startsWith('formbuilder-plugin-') && !pkg.onehr?.builtIn);
  assert.ok(bundled.some(pkg => pkg.name === ICD));
  for (const { name } of bundled) {
    const status = installed.get(name);
    assert.ok(status && !status.builtIn && !status.error, name);
    const manifest = await loadPluginPackage(name);
    unloadPluginPackage(name);
    const entry = validatePluginSource(exportPluginSource(pluginPackageFolder(name)));
    assert.deepEqual([...entry.permissions].sort(), [...(manifest.permissions || [])].sort(), name);
  }
});

test('source export refuses credentials and unreadable files, and leaves hidden files and links out', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { exportPluginSource } = require('../../dist/services/pluginSourceService');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'plugin-source-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/index.ts'), 'export {};');
    fs.copyFileSync(path.resolve(__dirname, '../../../../packages/formbuilder-plugin-icd10gm/package.json'), path.join(root, 'package.json'));
    fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
    fs.symlinkSync('/etc/hosts', path.join(root, 'src/link.ts'));
    assert.deepEqual(exportPluginSource(root).files.map((file) => file.path), ['package.json', 'src/index.ts']);
    fs.writeFileSync(path.join(root, 'src/a.ts'), "const password = 'x1';");
    assert.throws(() => exportPluginSource(root), /Zugangsdaten entfernen: src\/a.ts/);
    fs.writeFileSync(path.join(root, 'src/a.ts'), Buffer.from([0xff, 0x00]));
    assert.throws(() => exportPluginSource(root), /keine Textdatei/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
