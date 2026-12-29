#!/usr/bin/env node
// The isolated demo, see docs/demo.md:
//
//   npm run demo:start    create or continue the demo, then print its address
//   npm run demo:stop     stop it and keep its data
//   npm run demo:reset    delete its data and set it up again
//   npm run demo:status   what is running, and how to get in
//   npm run demo:seed     bring back demo content that is missing
//   npm run demo:logs     last output of the containers
//   npm run demo:remove   delete containers, data and credentials
//   npm run demo:smoke    check a running demo; -- --full also restarts and resets it
//
// Settings: ONEHR_DEMO_PORT, ONEHR_DEMO_IMAGE, ONEHR_DEMO_BUILD=1, ONEHR_DEMO_PROJECT.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACCOUNTS, DemoError, ENV_FILE, PROJECT, ROOT, appUrl, compose, containers, ensureEnv, ensureImage, lock, portIsFree, publishedImage, readEnv, removeEnv, requireDocker, run, sleep, volumes, writeEnv } from './stack.mjs';
import { readRecord, seed, loadContent } from './seed.mjs';

const SERVICES = { db: 'app database', 'ehrbase-db': 'EHRbase database', ehrbase: 'EHRbase', app: 'OnEHR' };
const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(1)} s`;

/** One line per step. In a terminal it shows how far the step is. */
export async function step(title, work) {
  const since = Date.now(), live = process.stdout.isTTY;
  let last = '';
  const report = (detail) => {
    if (detail === last) return;
    last = detail;
    if (live) process.stdout.write(`\r\x1b[K  … ${title}: ${detail}`);
    else console.log(`  … ${title}: ${detail}`);
  };
  if (live) process.stdout.write(`  … ${title}`);
  try {
    const result = await work(report);
    console.log(`${live ? '\r\x1b[K' : ''}  ✓ ${title}${typeof result === 'string' ? `: ${result}` : ''} (${seconds(since)})`);
    return result;
  } catch (error) { if (live) process.stdout.write('\r\x1b[K'); console.log(`  ✗ ${title} (${seconds(since)})`); throw error; }
}

const redact = (text) => Object.entries(readEnv() || {}).filter(([name]) => /PASSWORD/.test(name)).reduce((result, [, value]) => result.replaceAll(value, '***'), text);
async function logsOf(service, lines = 25) { return redact((await compose('logs', '--no-color', '--tail', String(lines), service)).log).trim(); }

/** Real health checks: the databases accept connections, EHRbase and the app answer over HTTP. */
async function waitUntilHealthy(report, timeout = 300) {
  const end = Date.now() + timeout * 1000;
  for (;;) {
    const all = containers();
    const open = Object.keys(SERVICES).filter((service) => !/\(healthy\)/.test(all.find((entry) => entry.service === service)?.status || ''));
    if (!open.length) return;
    report(`waiting for ${open.map((service) => SERVICES[service]).join(', ')}`);
    const broken = all.find((entry) => open.includes(entry.service) && /^(restarting|exited|dead)$/.test(entry.state));
    if (broken || Date.now() > end) {
      const service = broken?.service || open[0];
      throw new DemoError(`${SERVICES[service]} does not start${broken ? '' : ` within ${timeout} s`}. Its last output:\n${await logsOf(service)}`,
        `npm run demo:logs ${service === 'app' ? '' : `-- ${service} `}shows more, npm run demo:reset sets everything up again. ${broken ? 'If nothing in the output explains it, Docker may be short of memory' : 'A slow machine may just need longer: run npm run demo:start again. Docker may also be short of memory'}: the demo needs about 2 GB.`);
    }
    await sleep(1000);
  }
}

export async function start() {
  const since = Date.now();
  console.log('Starting the OnEHR demo');
  await step('Docker', () => requireDocker());
  const env = ensureEnv();
  const running = containers().some((entry) => entry.service === 'app' && entry.state === 'running');
  if (!running && !(await portIsFree(Number(env.HOST_PORT)))) throw new DemoError(`Port ${env.HOST_PORT} is already in use.`, `Choose another one: ONEHR_DEMO_PORT=3101 npm run demo:start`);
  const image = await step('Images', async (report) => {
    writeEnv({ ...env, IMAGE: env.IMAGE || 'onehr-demo:pending' }); // compose wants every variable, also for a pull
    const [app, others] = await Promise.all([ensureImage(report), compose('pull', '--quiet', '--policy', 'missing', 'db', 'ehrbase-db', 'ehrbase')]);
    if (!others.ok) throw new DemoError(`The images of EHRbase and PostgreSQL cannot be downloaded:\n${redact(others.log).slice(-1500)}`, 'Check the internet connection. Docker Hub limits anonymous downloads; after a while, or after docker login, it works again.');
    return app.image;
  });
  env.IMAGE = image;
  writeEnv(env);
  await step('Containers', async () => {
    const { ok, log } = await compose('up', '-d', '--remove-orphans');
    if (!ok) throw new DemoError(`The containers cannot be started:\n${redact(log).slice(-2000)}`, 'npm run demo:logs shows more. npm run demo:reset starts from scratch.');
  });
  await step('Services ready', waitUntilHealthy);
  await step('Demo data', async (report) => {
    const { added, total, already } = await seed(env.HOST_PORT, env, { report });
    return already ? 'already there' : `${added} of ${total} documents added`;
  });
  console.log(`\nReady after ${seconds(since)}\n`);
  welcome(env);
}
function welcome(env) {
  console.log(`  Open      ${appUrl(env.HOST_PORT)}
  Sign in   choose "${ACCOUNTS[0].displayName}" or "${ACCOUNTS[1].displayName}" on the sign-in page, no password needed
  Accounts  ${ACCOUNTS.map((account) => account.username).join(', ')} (generated passwords: ${path.relative(ROOT, ENV_FILE)})
  Guide     docs/demo.md
${process.env.CODESPACES === 'true' ? '\n  Leave the port private: everybody who can open the address can sign in.\n' : ''}`);
}

export async function stop() {
  if (!readEnv()) return console.log('There is no demo to stop.');
  await step('Stop the demo, its data stays', async () => { const { ok, log } = await compose('stop'); if (!ok) throw new DemoError(redact(log)); });
}
export async function remove() {
  await step('Delete the demo and its data', async () => {
    // Without credentials compose cannot read its files; the labels are enough to find everything.
    if (readEnv()) { const { ok, log } = await compose('down', '-v', '--remove-orphans'); if (!ok) throw new DemoError(redact(log)); }
    const left = containers().map((entry) => entry.name);
    if (left.length) await run('docker', ['rm', '-f', '-v', ...left]);
    if (volumes().length) await run('docker', ['volume', 'rm', ...volumes()]);
    removeEnv();
  });
}
/** Keeps the port and the image, everything else is new, credentials included. */
export async function reset() {
  const { HOST_PORT: port } = readEnv() || {};
  if (port) process.env.ONEHR_DEMO_PORT ||= port;
  await remove();
  await start();
}

async function status() {
  await requireDocker(0);
  const env = readEnv(), all = containers();
  if (!env || !all.length) { console.log('The demo is not set up. Start it with: npm run demo:start'); process.exitCode = 1; return; }
  for (const [service, title] of Object.entries(SERVICES)) console.log(`  ${/\(healthy\)/.test(all.find((entry) => entry.service === service)?.status || '') ? '✓' : '✗'} ${title.padEnd(17)} ${all.find((entry) => entry.service === service)?.status || 'missing'}`);
  const healthy = all.filter((entry) => /\(healthy\)/.test(entry.status)).length === Object.keys(SERVICES).length;
  if (all.some((entry) => entry.service === 'app' && entry.state === 'running')) {
    const record = readRecord(), content = loadContent();
    console.log(`  ${record.complete ? '✓' : '✗'} ${'Demo data'.padEnd(17)} ${record.documents.size} of ${content.documents.length} documents${record.complete && record.complete !== content.version ? ', newer content available: npm run demo:start' : ''}`);
    if (!record.complete) process.exitCode = 1;
  }
  console.log();
  if (healthy) return welcome(env);
  console.log('Not everything is running. Continue with npm run demo:start, or look at npm run demo:logs.');
  process.exitCode = 1;
}
async function reseed() {
  const env = readEnv();
  if (!env || !containers().some((entry) => entry.service === 'app' && entry.state === 'running')) throw new DemoError('The demo is not running.', 'Start it with: npm run demo:start');
  await step('Services ready', waitUntilHealthy);
  await step('Demo data', async (report) => { const { added, total } = await seed(env.HOST_PORT, env, { force: true, report }); return added ? `${added} of ${total} documents added` : 'nothing was missing'; });
}
async function logs([service]) {
  if (!readEnv()) throw new DemoError('There is no demo.', 'Start it with: npm run demo:start');
  if (service && !(service in SERVICES)) throw new DemoError(`Unknown service: ${service}`, `Choose one of ${Object.keys(SERVICES).join(', ')}.`);
  for (const name of service ? [service] : Object.keys(SERVICES)) console.log(`== ${name}\n${await logsOf(name, 60)}\n`);
}

/** Name under which the image of this commit is published, for .github/workflows/demo.yml. */
const image = () => console.log(publishedImage());

const COMMANDS = { image, start, stop, reset, status, seed: reseed, logs, remove, smoke: async (args) => (await import('./smoke.mjs')).smoke(args) };
const UNLOCKED = new Set(['image', 'status', 'logs']);
async function main([command, ...args]) {
  try {
    if (!Object.hasOwn(COMMANDS, command || '')) throw new DemoError(`Usage: node scripts/demo/cli.mjs ${Object.keys(COMMANDS).join('|')}`);
    if (!UNLOCKED.has(command)) lock();
    await COMMANDS[command](args);
  } catch (error) {
    console.error(`\n${error instanceof DemoError ? error.message : `Unexpected error: ${error.message}`}`);
    console.error(error.hint ? `\n→ ${error.hint}` : error instanceof DemoError ? '' : `\n→ npm run demo:logs shows the output of the containers (project ${PROJECT}).`);
    process.exitCode = 1;
  }
}
// Not awaited: smoke.mjs imports this file, which has to be complete by then.
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main(process.argv.slice(2));
