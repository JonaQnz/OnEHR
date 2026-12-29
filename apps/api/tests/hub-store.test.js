const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { digest, hubStore } = require('../dist/services/hubStore');

test('a damaged entry is left out of the list and named in the log, without its content', async (t) => {
  const prior = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onehr-hub-'));
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const store = hubStore('hub');
  const add = async (name, submittedAt) => {
    const id = digest(name);
    await store.create({ id, version: '1.0.0', sha256: 'x', owner: 'anna', submittedAt, status: 'pending' }, {});
    return id;
  };
  assert.deepEqual(await store.list(), []);
  const older = await add('older', '2026-01-01T00:00:00.000Z');
  const newer = await add('newer', '2026-02-01T00:00:00.000Z');
  await store.decide(older, { status: 'approved', reason: '' }, 'berta');

  const damage = {
    'cut off': (folder) => fs.writeFileSync(path.join(folder, 'entry.json'), '{"owner":"geheim'),
    missing: (folder) => fs.rmSync(path.join(folder, 'entry.json')),
    'no object': (folder) => fs.writeFileSync(path.join(folder, 'entry.json'), 'null'),
    'without its date': (folder) => fs.writeFileSync(path.join(folder, 'entry.json'), JSON.stringify({ id: path.basename(folder) })),
    // Must not turn up as undecided.
    'unreadable decision': (folder) => fs.writeFileSync(path.join(folder, 'decision.json'), '{'),
  };
  const damaged = [];
  for (const [name, harm] of Object.entries(damage)) {
    const id = await add(name, '2026-03-01T00:00:00.000Z');
    harm(path.join(dir, 'hub', id));
    damaged.push(id);
  }

  assert.deepEqual((await store.list()).map(({ id, status }) => [id, status]), [[newer, 'pending'], [older, 'approved']]);
  const named = Object.fromEntries(warnings.map((line) => { const { id, ...kind } = JSON.parse(line.slice(line.indexOf('{'))); return [id, kind]; }));
  assert.deepEqual(damaged.map((id) => named[id]), [{ type: 'SyntaxError' }, { type: 'HttpError' }, { type: 'TypeError' }, { type: 'TypeError' }, { type: 'SyntaxError' }]);
  assert.equal(warnings.length, damaged.length);
  assert.ok(warnings.every((line) => !line.includes('geheim')));

  // Its place stays taken: nobody replaces a damaged entry by handing the same version in again.
  await assert.rejects(add('cut off', '2026-04-01T00:00:00.000Z'), (error) => error.status === 409);
});
