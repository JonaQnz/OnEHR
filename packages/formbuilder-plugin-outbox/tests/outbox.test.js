const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const { createHmac } = require('node:crypto');
const { Outbox, PermanentError, RETRY_PAUSES_MS, eventPayload, mailText, mailTarget } = require('../dist/index');
const { sendWebhook, sendMail } = require('../dist/senders');
const plugin = require('../dist/index').default;

function memoryStorage() {
  const data = new Map();
  return { data, read: async (key) => structuredClone(data.get(key)), write: async (key, value) => { data.set(key, structuredClone(value)); } };
}
function clock(start = '2026-12-24T10:00:00Z') {
  let now = Date.parse(start);
  return { now: () => new Date(now), advance: (ms) => { now += ms; } };
}
async function server(handler) {
  const requests = [];
  const instance = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { requests.push({ headers: req.headers, body }); handler(req, res, requests.length); });
  });
  await new Promise((resolve) => instance.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${instance.address().port}/hook`, requests, close: () => new Promise((resolve) => instance.close(resolve)) };
}

test('stores a message first, then delivers it', async () => {
  const storage = memoryStorage(); const sent = [];
  const box = new Outbox(storage, async (message) => { sent.push(message.event); });
  await box.add('webhook', 'document.submitted', { form: { id: 'f1' } });
  assert.equal((await box.status()).pending.length, 1);
  await box.flush();
  box.stop();
  const status = await box.status();
  assert.deepEqual(sent, ['document.submitted']);
  assert.equal(status.pending.length, 0);
  assert.equal(status.recent[0].state, 'delivered');
});

test('retries with growing pauses and gives up after the last one', async () => {
  const time = clock(); let calls = 0;
  const box = new Outbox(memoryStorage(), async () => { calls += 1; throw new Error('Das Ziel ist nicht erreichbar.'); }, time.now);
  await box.add('webhook', 'document.submitted', {});
  await box.flush();
  let [waiting] = (await box.status()).pending;
  assert.equal(waiting.attempts, 1);
  assert.equal(Date.parse(waiting.nextAttemptAt) - time.now().getTime(), RETRY_PAUSES_MS[0]);
  await box.flush();
  assert.equal(calls, 1, 'nothing is sent before it is due');
  for (const pause of RETRY_PAUSES_MS) { time.advance(pause); await box.flush(); }
  box.stop();
  const status = await box.status();
  assert.equal(calls, RETRY_PAUSES_MS.length + 1);
  assert.equal(status.pending.length, 0);
  assert.equal(status.recent[0].state, 'failed');
  assert.match(status.recent[0].lastError, /nicht erreichbar/);
});

test('a refusal for good is not retried', async () => {
  const box = new Outbox(memoryStorage(), async () => { throw new PermanentError('HTTP 404'); });
  await box.add('email', 'document.submitted', {});
  await box.flush(); box.stop();
  const status = await box.status();
  assert.equal(status.pending.length, 0);
  assert.equal(status.recent[0].attempts, 1);
  assert.equal(status.recent[0].state, 'failed');
});

test('what is waiting survives a restart', async () => {
  const storage = memoryStorage(); const time = clock();
  const first = new Outbox(storage, async () => { throw new Error('weg'); }, time.now);
  await first.add('webhook', 'document.saved', {}); await first.flush(); first.stop();
  const delivered = [];
  time.advance(RETRY_PAUSES_MS[0]);
  const second = new Outbox(storage, async (message) => { delivered.push(message.id); }, time.now);
  await second.flush(); second.stop();
  assert.equal(delivered.length, 1);
});

test('the webhook is signed, carries an id and is not followed elsewhere', async (t) => {
  const target = await server((req, res, count) => { res.statusCode = [200, 500, 404, 302][count - 1]; if (count === 4) res.setHeader('Location', 'http://example.org/'); res.end('ok'); });
  t.after(target.close);
  const message = { id: 'm-1', channel: 'webhook', event: 'document.submitted', createdAt: '2026-12-24T10:00:00.000Z', attempts: 0, nextAttemptAt: '', state: 'pending', payload: { form: { id: 'f1', name: 'Anamnese' } } };
  await sendWebhook({ url: target.url, secret: 'k' }, message, () => new Date('2026-12-24T10:00:00Z'));
  const [{ headers, body }] = target.requests;
  assert.equal(headers['x-onehr-event'], 'document.submitted');
  assert.equal(headers['x-onehr-delivery'], 'm-1');
  assert.equal(headers['x-onehr-timestamp'], '1798106400');
  assert.equal(headers['x-onehr-signature'], `sha256=${createHmac('sha256', 'k').update(`1798106400.${body}`).digest('hex')}`);
  assert.deepEqual(JSON.parse(body), { id: 'm-1', event: 'document.submitted', createdAt: message.createdAt, attempt: 1, form: { id: 'f1', name: 'Anamnese' } });
  await assert.rejects(sendWebhook({ url: target.url }, message), (error) => !(error instanceof PermanentError) && /HTTP 500/.test(error.message));
  await assert.rejects(sendWebhook({ url: target.url }, message), (error) => error instanceof PermanentError && /HTTP 404/.test(error.message));
  await assert.rejects(sendWebhook({ url: target.url }, message), (error) => error instanceof PermanentError && /Weiterleitungen/.test(error.message));
  await assert.rejects(sendWebhook({ url: 'ftp://example.org' }, message), PermanentError);
  await assert.rejects(sendWebhook({ url: 'https://user:pw@example.org' }, message), /Zugangsdaten/);
});

test('clinical values go only to a webhook, and only when switched on', () => {
  const hook = { formId: 'f1', patientId: 'p1', sessionId: 's1', form: { name: 'Anamnese', version: '2' }, data: { diagnose: 'J18.9' }, metadata: { status: 'submitted', providerReference: 'uid::1' } };
  assert.deepEqual(eventPayload('document.submitted', hook, {}, 'webhook'), { form: { id: 'f1', name: 'Anamnese', version: '2' }, session: { id: 's1', status: 'submitted' }, patient: { id: 'p1' }, reference: 'uid::1' });
  assert.deepEqual(eventPayload('document.submitted', hook, { webhookIncludeValues: true }, 'webhook').values, { diagnose: 'J18.9' });
  assert.equal(eventPayload('document.submitted', hook, { webhookIncludeValues: true }, 'email').values, undefined);
  const mail = mailText({ id: 'm', event: 'document.submitted', createdAt: '2026-12-24T10:00:00Z', payload: eventPayload('document.submitted', hook, {}, 'email') }, { appUrl: 'https://onehr.example.de/' });
  assert.equal(mail.subject, 'onEHR: Ein Dokument wurde abgesendet – Anamnese');
  assert.match(mail.text, /Formular: Anamnese \(Version 2\)/);
  assert.match(mail.text, /Öffnen: https:\/\/onehr\.example\.de\/patients\/p1/);
  assert.doesNotMatch(mail.text, /J18/);
});

test('e-mail errors: wrong sign-in and refused addresses are final, the rest is retried', async () => {
  const target = mailTarget({ smtpHost: 'smtp.example.org', mailFrom: 'onehr@example.org', mailTo: 'a@example.org, b@example.org' });
  assert.deepEqual([target.port, target.secure, target.to], [587, false, ['a@example.org', 'b@example.org']]);
  const failing = (responseCode) => ({ sendMail: async () => { throw Object.assign(new Error('nope'), { responseCode }); } });
  await assert.rejects(sendMail(target, 's', 't', failing(535)), (error) => error instanceof PermanentError && /Anmeldung/.test(error.message));
  await assert.rejects(sendMail(target, 's', 't', failing(550)), PermanentError);
  await assert.rejects(sendMail(target, 's', 't', failing(421)), (error) => !(error instanceof PermanentError));
  await assert.rejects(sendMail({ ...target, host: '' }, 's', 't', failing(0)), /SMTP-Server/);
  const sent = [];
  await sendMail(target, 'Betreff', 'Text', { sendMail: async (mail) => { sent.push(mail); } });
  assert.deepEqual(sent, [{ from: 'onehr@example.org', to: ['a@example.org', 'b@example.org'], subject: 'Betreff', text: 'Text' }]);
});

test('a sent document reaches the webhook through the plugin; switched off, it stops', async (t) => {
  const target = await server((req, res) => { res.end(); });
  t.after(target.close);
  const hooks = new Map(); const actions = new Map(); const panels = [];
  const settings = { webhookUrl: target.url, webhookSecret: 'k' };
  plugin.activate({
    storage: memoryStorage(), getSettings: () => settings,
    registerHook: (name, handler) => hooks.set(name, handler),
    registerAction: (id, handler) => actions.set(id, handler),
    registerSettingsPanel: (panel) => panels.push(panel),
    registerView: () => {},
  });
  assert.deepEqual(panels[0].secretKeys, ['webhookSecret', 'smtpPassword']);
  await hooks.get('afterSave')({ formId: 'f1', form: {}, data: {} });
  await hooks.get('afterSubmit')({ formId: 'f1', patientId: 'p1', sessionId: 's1', form: { name: 'Anamnese' }, data: { x: 1 }, metadata: { status: 'submitted' } });
  for (let i = 0; i < 50 && target.requests.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(target.requests.length, 1, 'only the submission; saving is off by default');
  assert.equal(JSON.parse(target.requests[0].body).event, 'document.submitted');
  assert.equal(JSON.parse(target.requests[0].body).values, undefined);

  const denied = await actions.get('outbox.test')({ principal: { permissions: ['form.execute'] } });
  assert.match(denied.errors[0].message, /Plugins einrichten/);
  const tested = await actions.get('outbox.test')({ principal: { permissions: ['plugin.configure'] } });
  assert.match(tested.message, /Webhook: zugestellt\. Im Ausgang warten keine Nachrichten\./);
  await plugin.deactivate();
});

test('activates in the real registry: lifecycle declared, hooks and settings in place', async () => {
  const { PluginRegistry } = require('plugin-api');
  const registry = new PluginRegistry(console, undefined, () => ({}));
  await registry.register(plugin);
  const settings = registry.getContributions().find((item) => item.extensionPoint === 'settings');
  assert.deepEqual([settings.actionId, settings.actionLabel], ['outbox.test', 'Testnachricht senden']);
  assert.deepEqual(await registry.runHook('afterSubmit', { formId: 'f1', form: {}, data: {} }).then((result) => result.errors || []), []);
  registry.unregister('outbox');
});

test('the status page lists messages without their values and can resend or discard them', async () => {
  const { outboxView } = require('../dist/index');
  let fail = true; const sent = [];
  const box = new Outbox(memoryStorage(), async (message) => { if (fail) throw new PermanentError('Adresse falsch'); sent.push(message.id); });
  const { id } = await box.add('webhook', 'document.submitted', { form: { name: 'Anamnese' }, values: { diagnose: 'geheim' } });
  await box.flush();
  let status = await box.status();
  const view = outboxView(status, { webhookUrl: 'https://x.example' });
  assert.ok(!JSON.stringify([view, status]).includes('geheim'));
  const history = view.blocks.find((block) => block.title === 'Letzte Nachrichten');
  assert.deepEqual(history.rows[0].buttons[0], { actionId: 'outbox.retry', label: 'Erneut senden', input: { id } });

  fail = false;
  assert.equal(await box.retry(id), true);
  await box.sendNow();
  status = await box.status();
  assert.deepEqual([sent, status.pending.length, status.recent[0].state], [[id], 0, 'delivered']);
  assert.equal(await box.retry(id), false, 'a delivered message is not sent twice');
  box.stop();
  const waiting = await box.add('email', 'document.saved', {});
  assert.equal(await box.discard(waiting.id), true);
  assert.equal(await box.discard(waiting.id), false);
  assert.match(outboxView({ pending: [], recent: [] }, {}).blocks[0].text, /kein Ziel/);
});

test('a target that never answers is named as such in the test', async () => {
  const { within } = require('../dist/index');
  await assert.rejects(within(20, new Promise(() => undefined)), /nicht innerhalb von 0.02 Sekunden/);
  assert.equal(await within(1000, Promise.resolve('da')), 'da');
});
