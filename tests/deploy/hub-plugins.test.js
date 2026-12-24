const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const info = (over = {}) => ({ name: 'formbuilder-plugin-labor', version: '1.0.0', displayName: 'Labor', description: 'Laborwerte', dependencies: { 'plugin-api': '*' },
  onehr: { category: 'Daten', permissions: ['ehrbase:read'] }, ...over });
const submission = (over, files = []) => ({ metadata: { author: 'Demo', license: 'MIT', language: 'DE' },
  plugin: { format: 'onehr.plugin', formatVersion: 1, files: [{ path: 'package.json', content: JSON.stringify(info(over)) }, { path: 'src/index.ts', content: 'export {};' }, ...files] } });
const folder = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-plugins-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};

test('the hub publishes the newest plugin next to the form packages', async (t) => {
  const { build } = await import('../../registry-kit/build.mjs');
  const root = folder(t), out = path.join(root, 'dist');
  for (const version of ['1.10.0', '1.9.0']) fs.writeFileSync(path.join(root, version + '.json'), JSON.stringify(submission({ version })));
  build(root, out);
  const { schema, packages, plugins } = JSON.parse(fs.readFileSync(path.join(out, 'registry.json'), 'utf8'));
  assert.deepEqual([schema, packages, plugins.map((entry) => entry.version)], [1, [], ['1.10.0']]);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(out, plugins[0].file))).digest('hex'), plugins[0].sha256);
  fs.writeFileSync(path.join(root, 'again.json'), JSON.stringify(submission({ version: '1.9.0' })));
  assert.throws(() => build(root, out), /Doppelte Plugin-Version/);
});

test('the hub rejects plugins that hide something or run on install', async () => {
  const { validatePlugin } = await import('../../registry-kit/plugin.mjs');
  assert.equal(validatePlugin(submission()).packageName, 'formbuilder-plugin-labor');
  const cases = [
    [submission({ scripts: { postinstall: 'node x.js' } }), /Installationsskripte/],
    [submission({}, [{ path: 'binding.gyp', content: '{}' }]), /Installationsskripte/],
    [submission({ bin: { tsc: 'src/x.js' } }), /Befehle/],
    [submission({ name: 'express' }), /formbuilder-/],
    [submission({ dependencies: { 'plugin-api': '*', other: 'github:someone/other' } }), /npm-Registry/],
    [submission({ onehr: { category: 'Daten' } }), /permissions/],
    [submission({ onehr: { category: 'Daten', permissions: ['root'] } }), /permissions/],
    [submission({}, [{ path: 'src/a.ts', content: 'const apiKey = "abc123";' }]), /Zugangsdaten entfernen: src\/a.ts/],
    [submission({}, [{ path: 'tests/a.test.js', content: 'const apiKey = "0123456789abcdef";' }]), /Zugangsdaten entfernen: tests/],
    [submission({}, [{ path: 'SRC/index.ts', content: '' }]), /Doppelte Datei/],
    ...['../x.ts', '/etc/x', 'src/../../x', '.npmrc', 'src/.env', 'dist/index.js', 'node_modules/core/index.js', 'src\\x.ts', 'src//x.ts']
      .map((name) => [submission({}, [{ path: name, content: '' }]), /Dateiname/]),
  ];
  for (const [input, expected] of cases) assert.throws(() => validatePlugin(input), expected);
  assert.throws(() => validatePlugin({ ...submission(), metadata: {} }), /Metadaten fehlen: author/);
});

test('add-plugin takes only the checked file and replaces only on request', async (t) => {
  const { addPlugin } = await import('../../scripts/add-plugin.mjs');
  const root = folder(t);
  fs.mkdirSync(path.join(root, 'packages/own-folder'), { recursive: true });
  const save = (over) => {
    const raw = JSON.stringify(submission(over).plugin), file = path.join(root, 'plugin.json');
    fs.writeFileSync(file, raw);
    return [file, crypto.createHash('sha256').update(raw).digest('hex')];
  };
  const [file, sha256] = save();
  assert.throws(() => addPlugin(file, { root, sha256: '0'.repeat(64) }), /Prüfsumme/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'packages')), ['own-folder']);
  const added = addPlugin(file, { root, sha256 });
  assert.equal(added.folder, path.join(root, 'packages/formbuilder-plugin-labor'));
  assert.equal(fs.readFileSync(path.join(added.folder, 'src/index.ts'), 'utf8'), 'export {};');
  assert.throws(() => addPlugin(file, { root, sha256 }), /--replace/);

  // An existing package keeps its folder name, and files the new version dropped are gone.
  fs.rmSync(path.join(root, 'packages/own-folder'), { recursive: true });
  fs.renameSync(added.folder, path.join(root, 'packages/own-folder'));
  fs.writeFileSync(path.join(root, 'packages/own-folder/old.ts'), '');
  const [next, checksum] = save({ version: '1.1.0' });
  assert.equal(addPlugin(next, { root, sha256: checksum, replace: true }).folder, path.join(root, 'packages/own-folder'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'packages/own-folder')).sort(), ['package.json', 'src']);
});
