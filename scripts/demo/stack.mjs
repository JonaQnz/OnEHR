// Compose project, credentials and image of the demo. Node built-ins only: the
// demo starts before any npm install.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PROJECT = process.env.ONEHR_DEMO_PROJECT || 'onehr-demo';
const STATE_DIR = path.join(ROOT, '.demo');
export const ENV_FILE = path.join(STATE_DIR, `${PROJECT}.env`);
const LOCK_FILE = path.join(STATE_DIR, `${PROJECT}.lock`);
const REGISTRY_IMAGE = 'ghcr.io/jonaqnz/onehr/demo';
export const ACCOUNTS = [
  { username: 'demo', displayName: 'Demo-Administration', secret: 'FORMS_BOOTSTRAP_ADMIN_PASSWORD' },
  { username: 'klinik', displayName: 'Demo-Klinik', secret: 'DEMO_CLINIC_PASSWORD' },
];

/** An expected problem with something the user can do about it. */
export class DemoError extends Error {
  constructor(message, hint) { super(message); this.hint = hint; }
}

// --- processes -------------------------------------------------------------
/** compose.yaml takes many settings from the environment. Only these reach it,
 * so nothing private from the developer's shell ends up in the demo. */
const PASSED_ON = /^(PATH|HOME|USER|LANG|LC_.*|TMPDIR|TERM|XDG_.*|DOCKER_.*|BUILDKIT_.*|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|SystemRoot|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles)$/;
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name)));

export function capture(command, args, { input, timeout } = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, env: environment(), encoding: 'utf8', input, timeout, maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: (result.stdout || '').trim(), err: (result.stderr || result.error?.message || '').trim() };
}
/** Output goes to a log only shown when something fails, unless `show` is set. */
export function run(command, args, { show = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env: environment(), stdio: ['ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk) => { log = (log + chunk).slice(-20_000); });
    child.on('error', (error) => resolve({ ok: false, log: error.message }));
    child.on('close', (code) => resolve({ ok: code === 0, log }));
  });
}
export const composeArgs = (...args) => ['compose', '-p', PROJECT, '--env-file', ENV_FILE, '-f', 'compose.yaml', '-f', 'docker-compose.demo.yml', ...args];
export const compose = (...args) => run('docker', composeArgs(...args));

/** A dev container starts its own Docker and keeps the reason here when that fails. */
const DOCKERD_LOG = '/tmp/dockerd.log';
function dockerDown(reason) {
  if (!existsSync(DOCKERD_LOG)) return new DemoError(`Docker is installed but not running. ${reason}`, 'Start Docker and run the command again.');
  const log = readFileSync(DOCKERD_LOG, 'utf8').trim().split('\n').slice(-12).join('\n');
  return new DemoError(`Docker inside this container does not start. Its last output (${DOCKERD_LOG}):\n${log}`, 'Rebuild the container: Command Palette → "Codespaces: Rebuild Container" or "Dev Containers: Rebuild Container".');
}
export async function requireDocker(waitSeconds = 60) {
  if (!capture('docker', ['--version']).ok) throw new DemoError('Docker is not installed.', 'Install Docker Desktop, OrbStack or Docker Engine: https://docs.docker.com/get-docker/');
  if (!capture('docker', ['compose', 'version']).ok) throw new DemoError('Docker Compose is missing.', 'Install the Compose plugin, version 2 or newer: https://docs.docker.com/compose/install/');
  // In a codespace the Docker daemon starts at the same time as this script.
  for (let second = 0; ; second += 1) {
    const { ok, err } = capture('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 20_000 });
    if (ok) return;
    if (/permission denied/i.test(err)) throw new DemoError('No permission to use Docker.', 'Add your user to the "docker" group or start Docker Desktop.');
    if (second >= waitSeconds) throw dockerDown(err);
    await sleep(1000);
  }
}

// --- state -----------------------------------------------------------------
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomSecret = () => randomBytes(24).toString('base64url');
export function readEnv() {
  if (!existsSync(ENV_FILE)) return undefined;
  return Object.fromEntries(readFileSync(ENV_FILE, 'utf8').split('\n').filter((line) => line && !line.startsWith('#')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
}
export function writeEnv(values) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(ENV_FILE, `# Generated for this demo only (scripts/demo). Never commit this file.\n${Object.entries(values).map(([name, value]) => `${name}=${value}`).join('\n')}\n`, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
}
export const removeEnv = () => rmSync(ENV_FILE, { force: true });
export const volumes = () => capture('docker', ['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`]).out.split('\n').filter(Boolean);

/** The credentials live as long as the databases that were created with them. */
export function ensureEnv() {
  const wantedPort = process.env.ONEHR_DEMO_PORT;
  if (wantedPort && !/^\d{2,5}$/.test(wantedPort)) throw new DemoError(`ONEHR_DEMO_PORT is not a port: ${wantedPort}`);
  const known = readEnv();
  if (!known && volumes().length) throw new DemoError(`The databases of the demo exist, but their credentials (${path.relative(ROOT, ENV_FILE)}) are gone.`, 'Set the demo up again: npm run demo:reset');
  const values = known || {
    APP_ENV: 'test',
    ONEHR_DEMO_LOGIN: ACCOUNTS.map((account) => account.username).join(','),
    FORMS_BOOTSTRAP_ADMIN_USERNAME: ACCOUNTS[0].username,
    FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME: ACCOUNTS[0].displayName,
    ...Object.fromEntries(['ONEHR_DB_PASSWORD', 'ONEHR_EHRBASE_DB_PASSWORD', ...ACCOUNTS.map((account) => account.secret)].map((name) => [name, randomSecret()])),
    HOST_PORT: '3001',
  };
  if (wantedPort) values.HOST_PORT = wantedPort;
  writeEnv(values);
  return values;
}
/** Two commands at once would create the demo data twice. */
export function lock() {
  mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' }); process.on('exit', () => rmSync(LOCK_FILE, { force: true })); return; } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const pid = Number(readFileSync(LOCK_FILE, 'utf8'));
    try { process.kill(pid, 0); } catch { rmSync(LOCK_FILE, { force: true }); continue; }
    throw new DemoError(`Another demo command is still running (process ${pid}).`, 'Wait until it is done. npm run demo:status shows how far it is.');
  }
}
export const containers = () => {
  const { out } = capture('docker', ['ps', '-a', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--format', '{{json .}}']);
  return out.split('\n').filter(Boolean).map((line) => JSON.parse(line)).map((entry) => ({ service: /com\.docker\.compose\.service=([^,]+)/.exec(entry.Labels)?.[1] || entry.Names, name: entry.Names, state: entry.State, status: entry.Status }));
};
export function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}
export function appUrl(port) {
  const { CODESPACE_NAME: name, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain } = process.env;
  return name ? `https://${name}-${port}.${domain || 'app.github.dev'}` : `http://localhost:${port}`;
}

// --- image -----------------------------------------------------------------
/** Everything that ends up in the image and matters for the demo. Documentation,
 * tests and the demo data are not in it, so changing them needs no new image. */
const IMAGE_INPUTS = ['Dockerfile', 'Dockerfile.demo', '.dockerignore', 'package.json', 'package-lock.json', 'apps/api', 'apps/web', 'packages', 'examples/bundles', 'registry-kit', 'scripts/db-upgrade.mjs', 'scripts/demo/startup-page.mjs'];
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
/** Name of the image for the files as they are now. `clean`: exactly a commit, so it may have been published. */
export function imageOf() {
  const tree = capture('git', ['ls-tree', '-r', 'HEAD', '--', ...IMAGE_INPUTS]);
  if (!tree.ok) return { tag: 'local', clean: false }; // a download without Git
  const changed = capture('git', ['status', '--porcelain', '--untracked-files=all', '--', ...IMAGE_INPUTS]).out;
  if (!changed) return { tag: digest(tree.out), clean: true };
  const added = changed.split('\n').filter((line) => line.startsWith('??')).map((line) => line.slice(3)).filter((file) => existsSync(path.join(ROOT, file)));
  const content = added.map((file) => file + readFileSync(path.join(ROOT, file.replace(/^"|"$/g, '')), 'latin1')).join('\0');
  return { tag: 'dev-' + digest(tree.out + capture('git', ['diff', 'HEAD', '--binary', '--', ...IMAGE_INPUTS]).out + content), clean: false };
}
export const publishedImage = (tag = imageOf().tag) => `${REGISTRY_IMAGE}:${tag}`;
const hasImage = (image) => capture('docker', ['image', 'inspect', image, '--format', '{{.Id}}']).ok;

export async function ensureImage(report) {
  if (process.env.ONEHR_DEMO_IMAGE) {
    const image = process.env.ONEHR_DEMO_IMAGE;
    if (!hasImage(image) && !(await run('docker', ['pull', '-q', image])).ok) throw new DemoError(`The image ${image} (ONEHR_DEMO_IMAGE) cannot be downloaded.`, 'Check the name, or unset ONEHR_DEMO_IMAGE to use the image of this commit.');
    return { image, how: 'as set in ONEHR_DEMO_IMAGE' };
  }
  const { tag, clean } = imageOf();
  const published = publishedImage(tag), local = `onehr-demo:${tag}`;
  for (const image of [published, local]) if (tag !== 'local' && hasImage(image)) return { image, how: 'already here' };
  if (clean && process.env.ONEHR_DEMO_BUILD !== '1') {
    report('downloading');
    if ((await run('docker', ['pull', '-q', published])).ok) return { image: published, how: 'downloaded' };
    report('no published image for this commit, building it here. This takes 4 to 10 minutes, once');
  } else report('building it from the local files. This takes 4 to 10 minutes');
  await buildImage(local, tag);
  return { image: local, how: 'built' };
}
export async function buildImage(image, version) {
  const full = `${image}-full`;
  for (const args of [
    ['build', '--build-arg', `APP_VERSION=demo-${version}`, '-t', full, '.'],
    ['build', '-f', 'Dockerfile.demo', '--build-arg', `APP_IMAGE=${full}`, '--build-arg', `APP_VERSION=demo-${version}`, '-t', image, '.'],
  ]) {
    const { ok, log } = await run('docker', args);
    if (!ok) throw new DemoError(`The image cannot be built:\n${log.split('\n').slice(-25).join('\n')}`, 'Common reasons: registry.npmjs.org cannot be reached, or memory or disk space is short (docker system df shows what Docker uses).');
  }
  capture('docker', ['image', 'rm', full]);
}
