// Puts the demo content (examples/demo) into a running demo: form packages, an
// account, patients and their documents. All of it goes through the HTTP API,
// so every document is a real Composition that a form submitted to EHRbase.
//
// What exists is written down in the data volume of the app, one line per step.
// A restart therefore adds nothing, an interrupted run goes on where it stopped,
// and the volume and its record always disappear together (demo:reset). The
// server reads the same file to show the progress on the sign-in page.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ACCOUNTS, DemoError, ROOT, capture, composeArgs } from './stack.mjs';
import { ApiError, Client, until } from './api.mjs';

const RECORD = '/app/data/demo-seed.jsonl'; // DEMO_PROGRESS_FILE in apps/api/src/services/demoMode.ts
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

export function loadContent() {
  const raw = read('examples/demo/patienten.json');
  const { packages, patients } = JSON.parse(raw);
  const bundles = Object.fromEntries(Object.entries(packages).map(([slug, file]) => [slug, read(file)]));
  const version = createHash('sha256').update([raw, ...Object.values(bundles)].join('\0')).digest('hex').slice(0, 16);
  return { version, bundles, patients, documents: patients.flatMap((patient) => patient.documents) };
}

/** `-5 10:30` becomes half past ten, five days before the first day. */
export function resolveTimes(value, firstDay) {
  if (typeof value === 'string') {
    const [, days, time] = /^(-\d+) (\d\d:\d\d)$/.exec(value) || [];
    if (!days) return value;
    const date = new Date(`${firstDay}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + Number(days));
    return `${date.toISOString().slice(0, 10)}T${time}`;
  }
  if (Array.isArray(value)) return value.map((entry) => resolveTimes(entry, firstDay));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolveTimes(entry, firstDay)]));
  return value;
}

export function readRecord() {
  const { ok, out, err } = capture('docker', composeArgs('exec', '-T', 'app', 'sh', '-c', `cat ${RECORD} 2>/dev/null || true`));
  if (!ok) throw new DemoError(`The app container does not answer: ${err}`, 'npm run demo:status shows what is running, npm run demo:logs shows why.');
  const record = { documents: new Map(), unfinished: new Map() };
  for (const line of out.split('\n').filter(Boolean)) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // cut off in the middle
    if (entry.uids) record.documents.set(entry.key, entry.uids);
    else if (entry.transaction) record.unfinished.set(entry.document, entry.transaction);
    if (entry.firstDay) record.firstDay ||= entry.firstDay;
    if (entry.complete) record.complete = entry.complete;
  }
  return record;
}
/** Keeps one `docker exec` open and adds a line whenever something is done. */
function openRecord() {
  const writer = spawn('docker', composeArgs('exec', '-T', 'app', 'sh', '-c', `cat >> ${RECORD}`), { cwd: ROOT, stdio: ['pipe', 'ignore', 'ignore'] });
  writer.stdin.on('error', () => undefined);
  const closed = new Promise((resolve) => writer.on('close', resolve));
  return { add: (entry) => new Promise((resolve) => writer.stdin.write(JSON.stringify(entry) + '\n', resolve)), close: () => { writer.stdin.end(); return closed; } };
}

/** Fills in the form and returns the prepared transaction. Nothing is in EHRbase yet. */
async function prepareDocument(client, patient, form, document, firstDay) {
  const context = { patientId: patient.patientId, patientNamespace: patient.patientNamespace, ehrId: patient.ehrId };
  const parent = await client.post('/api/composition-sessions', { compositionFormId: form.id, ...context, mode: 'create', forceNew: true });
  for (const part of document.parts) {
    const block = form.blocks.find((entry) => entry.id === part.block);
    if (!block) throw new DemoError(`The form "${form.name}" has no part ${part.block}.`, 'Create the demo content again: node examples/demo/quellen');
    const session = await client.post('/api/form-sessions', { formId: block.formId, ...context, mode: 'create', forceNew: true, compositionContext: { compositionSessionId: parent.id, blockId: block.id } });
    const place = `/api/composition-sessions/${parent.id}/blocks/${encodeURIComponent(block.id)}`;
    await (block.manualAdd ? client.post(`${place}/instances`, { childSessionId: session.id }) : client.put(place, { childSessionId: session.id }));
    const current = await client.get(`/api/form-sessions/${session.id}`);
    await client.patch(`/api/form-sessions/${session.id}`, { values: { ...current.values, ...resolveTimes(part.values, firstDay) }, expectedRevision: current.revision });
  }
  return (await client.post(`/api/composition-sessions/${parent.id}/transaction`)).id;
}
/** The server saves a transaction once, no matter how often it is asked to. */
async function commitDocument(client, transaction, key) {
  let result = await client.get(`/api/composition-sessions/transaction/${transaction}`);
  if (result.status !== 'committed') result = await client.post(`/api/composition-sessions/transaction/${transaction}/commit`);
  if (result.status !== 'committed') throw new Error(`${key} was not saved: ${JSON.stringify(result.operations?.map((entry) => entry.error || entry.status))}`);
  return result.operations.map((entry) => entry.resultVersionUid);
}

/** `force` also looks for documents that were deleted since and brings them back. */
export async function seed(port, env, { force = false, report = () => undefined } = {}) {
  const content = loadContent();
  const record = readRecord();
  if (record.complete === content.version && !force) return { added: 0, total: content.documents.length, already: true };
  const client = new Client(port);
  await client.demoLogin(ACCOUNTS[0].username);
  await until(180, () => client.aql('SELECT e/ehr_id/value AS id FROM EHR e LIMIT 1'));

  const log = openRecord();
  try {
    const firstDay = record.firstDay || new Date().toISOString().slice(0, 10);
    log.add({ firstDay, total: content.documents.length });
    const forms = {};
    for (const [slug, bundle] of Object.entries(content.bundles)) {
      report(`form package ${Object.keys(forms).length + 1} of ${Object.keys(content.bundles).length}`);
      const { rootFormId, publication } = await client.post('/api/forms/import/bundle?publish=true', bundle);
      if (publication?.failed) throw new Error(`"${publication.failed.name}" cannot be published: ${publication.failed.message}`);
      const form = await client.get(`/api/forms/${rootFormId}`);
      forms[slug] = { id: rootFormId, name: form.name, blocks: form.canonical_json.extensions['watehr.composition'].pages.flatMap((page) => page.blocks) };
    }
    for (const account of ACCOUNTS.slice(1)) await ignoreExisting(client.post('/api/admin/users', { username: account.username, password: env[account.secret], displayName: account.displayName, roles: ['USER'] }));

    // One after the other: EHRbase answers 409 when its very first EHRs are created at the same time.
    const patients = [];
    for (const { documents, ...person } of content.patients) {
      report(`patient ${patients.length + 1} of ${content.patients.length}`);
      await ignoreExisting(client.post('/api/patients', person));
      patients.push({ ...await client.get(`/api/patients/${person.patientId}`), documents });
    }

    let added = 0, done = 0, failed = false;
    const worker = async () => {
      for (let patient = patients.shift(); patient && !failed; patient = patients.shift()) {
        const stored = new Set(record.documents.size ? (await client.aql(`SELECT c/uid/value AS uid FROM EHR e CONTAINS COMPOSITION c WHERE e/ehr_id/value = '${patient.ehrId}'`)).map((row) => row.uid.split('::')[0]) : []);
        for (const document of patient.documents) {
          if (failed) return;
          done += 1;
          const known = record.documents.get(document.key);
          if (known?.some((uid) => stored.has(uid.split('::')[0]))) continue;
          report(`document ${done} of ${content.documents.length}`);
          // Written down before anything reaches EHRbase: a run that is cut off
          // finishes this transaction next time instead of adding the document twice.
          let transaction = known ? undefined : record.unfinished.get(document.key);
          if (!transaction) {
            transaction = await prepareDocument(client, patient, forms[document.form], document, firstDay);
            await log.add({ document: document.key, transaction });
          }
          await log.add({ key: document.key, uids: await commitDocument(client, transaction, document.key) });
          added += 1;
        }
      }
    };
    // Whatever fails first stops the others, and nothing is still being written afterwards.
    const results = await Promise.allSettled([worker, worker, worker].map((work) => work().catch((error) => { failed = true; throw error; })));
    const problem = results.find((result) => result.status === 'rejected');
    if (problem) throw problem.reason;
    log.add({ complete: content.version });
    return { added, total: content.documents.length };
  } finally { await log.close(); }
}
async function ignoreExisting(request) {
  try { await request; } catch (error) { if (!(error instanceof ApiError && error.status === 409)) throw error; }
}
