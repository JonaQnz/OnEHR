const assert = require('node:assert/strict');
const net = require('node:net');
const test = require('node:test');
const { PluginRegistry } = require('plugin-api');
const { default: plugin, acknowledge, decode, frame, Inbox, kisView, listen, parse, patientOf, senders } = require('../dist');

const adt = (event, pid, { charset = '', extra = [], id = 'M1', type = 'ADT' } = {}) => [
  `MSH|^~\\&|KIS|HAUS|ONEHR|KLINIK|20261224080000||${type}^${event}^ADT_A01|${id}|P|2.5|||AL|NE||${charset}`, `EVN|${event}|20261224080000`, pid, ...extra].join('\r');
const PID = 'PID|1||A123^^^VERS^NI~4711^^^HAUS^PI||von Müller&von&Müller^Jörg^Uwe^^^^L~Schmidt^Jörg^^^^^M||19800229|M|||Weg 1^^Köln';
const http = (status, message) => Object.assign(new Error(message), { name: 'HttpError', status });

function world({ fail } = {}) {
  const saved = new Map(); const calls = []; const files = new Map();
  const state = { fail };
  const patients = {
    find: async (id) => saved.get(id),
    save: async (input) => {
      calls.push(input);
      if (state.fail) throw state.fail;
      const known = saved.get(input.patientId);
      saved.set(input.patientId, input);
      return { patient: input, result: known ? (JSON.stringify(known) === JSON.stringify(input) ? 'unchanged' : 'updated') : 'created' };
    },
  };
  const storage = { read: async (key) => (files.has(key) ? JSON.parse(files.get(key)) : undefined), write: async (key, value) => { files.set(key, JSON.stringify(value)); } };
  return { saved, calls, files, state, patients, storage };
}
const rules = { idType: 'PI', createPatients: true, charset: 'latin1' };
const inboxOf = (w, more = {}) => new Inbox(w.patients, w.storage, () => ({ ...rules, ...more }));
const send = async (inbox, message, encoding = 'latin1') => (await inbox.receive(Buffer.from(message, encoding), '10.0.0.1')).toString(encoding).split('\r');

test('reads number, legal name, birth date and gender from PID', () => {
  assert.deepEqual(patientOf(parse(adt('A01', PID)), rules), { patientId: '4711', lastName: 'von Müller', firstName: 'Jörg Uwe', birthDate: '1980-02-29', gender: 'male' });
  assert.deepEqual(patientOf(parse(adt('A08', 'PID|||4711||O\\T\\S^""||1980|')), rules), { patientId: '4711', lastName: 'O&S', firstName: '' }, 'escapes, deleted values and an incomplete date');
  assert.throws(() => patientOf(parse(adt('A01', 'PID|||1^^^X^NI~2^^^Y^MR||A^B')), rules), /der Art „PI“ .*NI, MR/);
  assert.throws(() => patientOf(parse(adt('A01', 'PID|||9^^^X^NI||A^B')), rules), /der Art/, 'an insurance number is never taken for the patient number');
  assert.throws(() => patientOf(parse(adt('A01', 'PID|||4711^^^H^PI||')), rules), /Nachname fehlt/);
  assert.throws(() => parse('<xml/>'), /keine HL7/);
});

test('umlauts arrive in every usual character set', () => {
  const lastName = (charset, encoding) => patientOf(parse(decode(Buffer.from(adt('A01', PID, { charset }), encoding))), rules).lastName;
  assert.equal(lastName('8859/1', 'latin1'), 'von Müller');
  assert.equal(lastName('', 'latin1'), 'von Müller');
  assert.equal(lastName('UNICODE UTF-8', 'utf8'), 'von Müller');
  assert.throws(() => lastName('UNICODE UTF-8', 'latin1'), /passen/);
  assert.throws(() => lastName('KANJI', 'latin1'), /Zeichensatz „KANJI“/);
});

test('the acknowledgement answers the sender and names its message', () => {
  const lines = acknowledge(parse(adt('A01', PID, { id: 'X|1'.replace('|', '-') })), 'AE', 'a|b\r\nc').toString('latin1').split('\r');
  assert.match(lines[0], /^MSH\|\^~\\&\|ONEHR\|KLINIK\|KIS\|HAUS\|\d{14}\|\|ACK\^A01\|ONEHR\d+\|P\|2\.5$/);
  assert.equal(lines[1], 'MSA|AE|X-1|a\\F\\b c');
});

test('creates, updates, passes over; a faulty message is refused with the reason', async () => {
  const w = world(); const inbox = inboxOf(w);
  assert.match((await send(inbox, adt('A01', PID)))[1], /^MSA\|AA\|M1$/);
  await send(inbox, adt('A08', PID));
  await send(inbox, adt('A08', PID.replace('Jörg^Uwe', 'Georg^Uwe')));
  await send(inbox, adt('A03', PID));
  assert.match((await send(inbox, adt('A01', PID.replace('von Müller&von&Müller', ''))))[1], /^MSA\|AE\|M1\|Der Nachname fehlt/);
  assert.match((await send(inbox, adt('R01', PID, { type: 'ORU' })))[1], /^MSA\|AE\|M1\|Nur ADT/);
  assert.deepEqual(inbox.recent.map((entry) => entry.outcome), ['error', 'error', 'ignored', 'updated', 'unchanged', 'created']);
  assert.equal(w.saved.get('4711').firstName, 'Georg Uwe');

  const known = world(); const closed = inboxOf(known, { createPatients: false });
  assert.match((await send(closed, adt('A01', PID)))[1], /AA/);
  assert.equal(known.calls.length, 0);
  known.saved.set('4711', {});
  await send(closed, adt('A08', PID));
  assert.equal(known.calls.length, 1);
});

test('while EHRbase is away the newest state of each patient waits, also over a restart', async () => {
  const w = world({ fail: new Error('ECONNREFUSED ehrbase.intern:8080') }); const inbox = inboxOf(w);
  const [, answer] = await send(inbox, adt('A01', PID));
  assert.equal(answer, 'MSA|AA|M1', 'kept safely, so the sender can go on');
  await send(inbox, adt('A08', PID.replace('Jörg^Uwe', 'Georg^Uwe')));
  assert.equal((await inbox.status()).waiting.length, 1);
  const later = inboxOf(w);
  assert.equal(await later.retry(), 0);
  w.state.fail = undefined;
  assert.equal(await later.retry(), 1);
  assert.equal(w.saved.get('4711').firstName, 'Georg Uwe');
  assert.deepEqual((await later.status()).waiting, []);

  w.state.fail = new Error('away');
  await send(later, adt('A08', PID));
  w.state.fail = undefined;
  await send(later, adt('A08', PID.replace('Jörg^Uwe', 'Neu^Uwe')));
  assert.equal(await later.retry(), 0, 'an older state must not come back over a newer one');
  assert.equal(w.saved.get('4711').firstName, 'Neu Uwe');

  w.state.fail = http(400, 'Das Geburtsdatum ist ungültig.');
  assert.match((await send(later, adt('A08', PID)))[1], /AE\|M1\|Das Geburtsdatum/);
  assert.equal((await later.status()).waiting.length, 0);
});

test('one patient that cannot be saved does not keep the others waiting', async () => {
  const w = world(); const inbox = inboxOf(w);
  const broken = new Set(['1', '2', '3', '4']);
  const { save } = w.patients;
  let away = true;
  w.patients.save = async (input) => {
    if (away) throw Object.assign(new Error('connect ECONNREFUSED 10.1.1.1:8080'), { code: 'ECONNREFUSED' });
    if (broken.has(input.patientId)) { w.calls.push(input); throw new Error('Invalid `prisma.patient.create()` invocation: invalid byte sequence'); }
    return save(input);
  };
  const patient = (id) => PID.replace('4711', id);
  for (const id of ['1', '2', '3', '4', '5', '6']) await send(inbox, adt('A01', patient(id)));
  const order = async () => (await inbox.status()).waiting.map((entry) => entry.input.patientId);
  const reasons = async () => new Set((await inbox.status()).waiting.map((entry) => entry.lastError));
  assert.deepEqual([...await reasons()], ['EHRbase ist gerade nicht erreichbar.'], 'no address of an internal system');

  // Nothing works: it stops early instead of asking for everybody.
  assert.equal(await inbox.retry(), 0);
  assert.deepEqual(await order(), ['4', '5', '6', '1', '2', '3']);

  away = false; w.calls.length = 0;
  assert.equal(await inbox.retry(), 2, 'those behind the faulty ones are saved');
  assert.deepEqual([w.saved.has('5'), w.saved.has('6')], [true, true]);
  assert.deepEqual(w.calls.map((input) => input.patientId), ['4', '5', '6', '1', '2', '3'], 'nobody is tried twice in one go');
  assert.deepEqual(await order(), ['4', '1', '2', '3']);
  assert.deepEqual([...await reasons()], ['onEHR konnte den Patienten nicht speichern.'], 'no text of the database');
});

test('a waiting patient can be given up by hand', async () => {
  const w = world({ fail: new Error('away') }); const inbox = inboxOf(w, { namespace: 'haus' });
  await send(inbox, adt('A01', PID));
  await send(inbox, adt('A01', PID.replace('4711', '4712')));
  const view = await kisView(inbox, { state: { state: 'off' }, refused: new Map() });
  const table = view.blocks.find((block) => block.title === 'Wartet auf das Speichern');
  assert.deepEqual(table.rows.map((row) => row.cells[1]), ['4711', '4712']);
  const [{ actionId, input, confirm }] = table.rows[0].buttons;
  assert.equal(actionId, 'kis.discard');
  assert.match(confirm, /4711/);
  assert.equal(await inbox.discard(input.key), true);
  assert.equal(await inbox.discard(input.key), false);
  assert.deepEqual((await inboxOf(w).status()).waiting.map((entry) => entry.input.patientId), ['4712'], 'kept over a restart');
  assert.deepEqual([inbox.recent[0].patientId, inbox.recent[0].text], ['4711', 'Von Hand verworfen.']);
});

test('a control character in a name or a number is refused, elsewhere it does not matter', async () => {
  const w = world(); const inbox = inboxOf(w);
  assert.match((await send(inbox, adt('A01', PID.replace('Jörg^Uwe', 'J\0rg^Uwe'))))[1], /^MSA\|AE\|M1\|Unerlaubtes Steuerzeichen in PID-5\.$/);
  assert.match((await send(inbox, adt('A01', PID.replace('4711', '47\x0111'))))[1], /^MSA\|AE\|M1\|Unerlaubtes Steuerzeichen in PID-3\.$/);
  assert.deepEqual([w.calls.length, (await inbox.status()).waiting.length], [0, 0]);
  assert.match((await send(inbox, adt('A01', PID, { extra: ['NTE|1||Not\x02iz'] })))[1], /AA/);
  assert.equal(w.saved.get('4711').firstName, 'Jörg Uwe');
});

test('if the message cannot be kept the sender is asked to repeat it, without internals', async () => {
  const w = world({ fail: new Error('ECONNREFUSED ehrbase.intern:8080') });
  w.storage.write = async () => { throw new Error('ENOSPC'); };
  const [, answer] = await send(inboxOf(w), adt('A01', PID));
  assert.match(answer, /^MSA\|AR\|M1\|Zurzeit nicht möglich/);
});

test('merging and deleting is left to people', async () => {
  const w = world(); const inbox = inboxOf(w);
  assert.match((await send(inbox, adt('A40', PID, { extra: ['MRG|4700^^^HAUS^PI'] })))[1], /AA/);
  // sent again: still one entry
  assert.match((await send(inbox, adt('A40', PID, { extra: ['MRG|4700^^^HAUS^PI'] })))[1], /AA/);
  await send(inbox, adt('A29', PID));
  const { manual } = await inbox.status();
  assert.deepEqual(manual.map((entry) => [entry.event, entry.patientId]), [['A29', '4711'], ['A40', '4700']]);
  assert.match(manual[1].text, /4700 geht in 4711 auf/);
  assert.equal(w.calls.length, 0);
  await inbox.done(manual[0].id);
  assert.equal((await inboxOf(w).status()).manual.length, 1);
});

test('only listed senders are heard', () => {
  const { list, count, invalid } = senders('10.1.2.3, 10.2.0.0/16\n::1\nkis.local 10.0.0.0/0 1.2.3.4/x');
  assert.deepEqual([count, invalid], [3, ['kis.local', '10.0.0.0/0', '1.2.3.4/x']]);
  assert.deepEqual(['10.1.2.3', '10.1.2.4', '10.2.9.9'].map((address) => list.check(address)), [true, false, true]);
});

const connect = (port) => new Promise((resolve, reject) => { const socket = net.connect(port, '127.0.0.1', () => resolve(socket)); socket.on('error', reject); });
const answers = (socket, count) => new Promise((resolve) => {
  let data = Buffer.alloc(0);
  socket.on('data', (chunk) => { data = Buffer.concat([data, chunk]); const parts = data.toString('latin1').split('\x1c\r'); if (parts.length > count) resolve(parts.slice(0, count)); });
});

test('over the wire: split, joined and several messages on one connection, answered in order', async (t) => {
  const seen = [];
  const server = await listen({ port: 0, host: '127.0.0.1', allowed: senders('127.0.0.1').list, refused() {}, handle: async (message) => { seen.push(message.toString()); await new Promise((done) => setTimeout(done, seen.length === 1 ? 20 : 0)); return Buffer.from(`ok ${message}`); } });
  t.after(() => server.close());
  const socket = await connect(server.port);
  const reply = answers(socket, 3);
  const all = Buffer.concat([frame(Buffer.from('eins')), frame(Buffer.from('zwei')), frame(Buffer.from('drei'))]);
  socket.write(all.subarray(0, 3));
  await new Promise((done) => setTimeout(done, 10));
  socket.write(all.subarray(3));
  assert.deepEqual(await reply, ['\x0bok eins', '\x0bok zwei', '\x0bok drei']);
  socket.destroy();
});

test('strangers are cut off, and so is a message without end', async (t) => {
  const refused = [];
  const closed = (socket) => new Promise((resolve) => { socket.on('error', () => undefined); socket.on('close', resolve); });
  const strict = await listen({ port: 0, host: '127.0.0.1', allowed: senders('10.0.0.1').list, refused: (sender) => refused.push(sender), handle: async () => assert.fail('must not be read') });
  const open = await listen({ port: 0, host: '127.0.0.1', allowed: senders('127.0.0.1').list, refused() {}, handle: async () => assert.fail('too large') });
  t.after(() => Promise.all([strict.close(), open.close()]));
  const stranger = await connect(strict.port); await closed(stranger);
  assert.deepEqual(refused, ['127.0.0.1']);
  const endless = await connect(open.port); const end = closed(endless);
  endless.write(Buffer.concat([Buffer.from([0x0b]), Buffer.alloc(1024 * 1024 + 10, 65)]));
  await end;
});

test('the plugin listens as its settings say, shows what came in and stops when switched off', async () => {
  const w = world();
  const probe = net.createServer(); await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const port = probe.address().port; await new Promise((done) => probe.close(done));
  const settings = { enabled: true, port: String(port), allowedSenders: '' };
  const registry = new PluginRegistry({ debug() {}, info() {}, warn() {}, error() {} }, undefined, () => settings, () => w.storage, () => ({ patients: w.patients }));
  await registry.register(plugin);
  const run = (actionId, input) => registry.runAction('kis', actionId, { form: {}, input });
  assert.match((await run('kis.inbox')).view.blocks[0].text, /kein Absender eingetragen/);
  settings.allowedSenders = '127.0.0.1';
  assert.equal((await run('kis.inbox')).view.blocks[0].items[0].value, `Läuft auf Port ${port}`);

  const socket = await connect(port); const reply = answers(socket, 1);
  socket.write(frame(Buffer.from(adt('A01', PID), 'latin1')));
  assert.match((await reply)[0], /MSA\|AA\|M1/);
  assert.equal(w.saved.get('4711').lastName, 'von Müller');

  const pasted = adt('A01', PID.replace('4711', '4712'), { charset: '8859/1' }).replaceAll('\r', '\n');
  assert.match((await run('kis.paste', { message: pasted })).message, /von Müller, Jörg Uwe, geboren 29\.02\.1980, männlich, Nummer 4712\. Es wurde nichts/);
  assert.equal(w.saved.has('4712'), false);
  assert.equal((await run('kis.paste', { message: pasted, save: true })).message, 'Verarbeitet: Angelegt.');
  assert.equal(w.saved.get('4712').lastName, 'von Müller');
  assert.match((await run('kis.paste', { message: 'Hallo' })).errors[0].message, /MSH/);

  const gone = new Promise((done) => socket.on('close', done));
  registry.unregister('kis');
  await gone;
  await new Promise((done) => setTimeout(done, 50));
  await assert.rejects(connect(port), /ECONNREFUSED/);
});
