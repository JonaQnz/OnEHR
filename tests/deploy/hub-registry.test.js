const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bundle = require('../../examples/bundles/mobilitaet/mobilitaet.json');
const metadata = { packageId: 'org.onehr.mobilitaet', description: 'Demo', category: 'Medizin', language: 'DE', author: 'Demo', license: 'Test' };

test('Hub catalog checks every component, dependencies and duplicate versions', async t => {
  const { build, validate } = await import('../../registry-kit/build.mjs');
  const root = fs.mkdtempSync(path.join(__dirname, 'hub-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, 'dist');
  const data = JSON.stringify({ metadata, bundle });
  fs.writeFileSync(path.join(root, 'a.json'), data);
  build(root, out);
  const [entry] = JSON.parse(fs.readFileSync(path.join(out, 'registry.json'))).packages;
  assert.equal(entry.lineage, bundle.manifest.source.lineageId);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(out, entry.file))).digest('hex'), entry.sha256);
  fs.writeFileSync(path.join(root, 'b.json'), data);
  assert.throws(() => build(root, out), /Doppelte Paketversion/);
  const changed = JSON.parse(data);
  changed.bundle.content.forms[0].name += '!';
  assert.throws(() => validate(changed), /Prüfsumme/);
  const broken = JSON.parse(data);
  broken.bundle.manifest.dependencies.push({ from: 'unknown', to: 'missing' });
  assert.throws(() => validate(broken), /Abhängigkeit/);
});
