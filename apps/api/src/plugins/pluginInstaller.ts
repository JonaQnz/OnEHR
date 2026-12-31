import { t } from 'core';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { HttpError } from '../middleware/errorHandler';
import type { PluginSource } from '../services/pluginSourceService';
import { getPluginPackageStatuses, hubPluginRoot, linkServerModules, loadPluginPackage, serverModules, unloadPluginPackage } from './pluginRegistry';
import { fitsRange, newerVersion } from './pluginVersions';

/**
 * Installs plugins from the local hub into the running server. There is no npm: the source is compiled here,
 * and a plugin can only use libraries the server already has. So nothing is downloaded and no install script runs.
 */

const statusOf = (packageName: string) => getPluginPackageStatuses().find((item) => item.packageName === packageName);

let queue: Promise<unknown> = Promise.resolve();
/** One change at a time, so two people cannot swap the same folder. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => undefined);
  return result;
}

function missingLibraries(dependencies: Record<string, string>): string[] {
  const modules = serverModules();
  return Object.entries(dependencies).flatMap(([name, range]) => {
    try {
      const { version } = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8'));
      return fitsRange(version, range) ? [] : [t('{name} {range} (vorhanden: {version})', { name, range: range, version })];
    } catch { return [`${name} ${range}`]; }
  });
}

/** Writes the source and compiles src/ to dist/. Checks the syntax, not the types. */
async function build(source: PluginSource, folder: string): Promise<void> {
  // Loaded on demand: the compiler is large and hardly ever needed.
  const ts = await import('typescript');
  const write = (name: string, content: string | Buffer) => {
    const target = path.join(folder, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  for (const { path: name, content, encoding } of source.files) {
    write(name, Buffer.from(content, encoding ?? 'utf8'));
    if (!name.startsWith('src/') || name.endsWith('.d.ts')) continue;
    const output = name.replace(/^src\//, 'dist/');
    if (/\.(?:js|cjs|json)$/.test(name)) write(output, content);
    if (!/\.tsx?$/.test(name)) continue;
    const { outputText, diagnostics } = ts.transpileModule(content, { fileName: name, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.React } });
    if (diagnostics?.length) throw new HttpError(422, t('{name} lässt sich nicht übersetzen: {flattenDiagnosticMessageText}', { name, flattenDiagnosticMessageText: ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' ') }));
    write(output.replace(/\.tsx?$/, '.js'), outputText);
  }
}

/** Installs or updates. `record` runs before anything changes; if it fails, nothing does. */
export const installHubPlugin = (source: PluginSource, record: () => Promise<void>) => inTurn(async () => {
  const info = JSON.parse(source.files.find((file) => file.path === 'package.json')!.content);
  const name: string = info.name;
  const before = statusOf(name);
  if (before?.builtIn) throw new HttpError(409, t('Dieses Plugin ist fest eingebaut.'));
  if (before?.version && !newerVersion(info.version, before.version)) throw new HttpError(409, t('Version {version} ist schon auf diesem Server.', { version: before.version }));
  if (info.exports && typeof info.exports === 'object' && info.exports['./frontend']) throw new HttpError(422, t('Dieses Plugin bringt eigene Oberfläche mit. Es kann nur mit dem nächsten Image kommen.'));
  const missing = missingLibraries({ ...info.peerDependencies, ...info.dependencies });
  if (missing.length) throw new HttpError(422, t('Auf diesem Server fehlt: {missing}. Das Plugin kann nur mit dem nächsten Image kommen.', { missing: missing.join(', ') }));

  const root = hubPluginRoot(), target = path.join(root, name), staged = path.join(root, `.new-${randomUUID()}`), old = path.join(root, `.old-${randomUUID()}`);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    await build(source, staged);
    const main = path.join(staged, typeof info.main === 'string' ? info.main : 'index.js');
    if (!main.startsWith(staged + path.sep) || !fs.existsSync(main)) throw new HttpError(422, t('Die Startdatei {main} (main) fehlt.', { main: info.main || 'index.js' }));
    linkServerModules();
    await record();

    // Asked again: somebody may have switched it on or off while this was compiled and recorded.
    const running = statusOf(name)?.enabled;
    if (running) unloadPluginPackage(name);
    const replaced = fs.existsSync(target);
    if (replaced) fs.renameSync(target, old);
    try {
      fs.renameSync(staged, target);
      if (running) await loadPluginPackage(name);
    } catch (error) {
      fs.rmSync(target, { recursive: true, force: true });
      if (replaced) fs.renameSync(old, target);
      if (running) await loadPluginPackage(name);
      throw new HttpError(422, t('Die neue Version startet nicht, die bisherige läuft weiter. {value}', { value: error instanceof Error ? error.message : '' }).trim());
    }
  } finally {
    for (const folder of [staged, old]) fs.rmSync(folder, { recursive: true, force: true });
  }
});

/** Deletes a plugin that came from the hub. One that is part of the image, perhaps an older version, stays. */
export const removeHubPlugin = (packageName: string, record: () => Promise<void>) => inTurn(async () => {
  const status = statusOf(packageName);
  if (!status?.fromHub) throw new HttpError(404, t('Dieses Plugin wurde nicht aus dem Hub installiert.'));
  if (status.enabled) throw new HttpError(409, t('Bitte zuerst ausschalten.'));
  await record();
  if (statusOf(packageName)?.enabled) throw new HttpError(409, t('Bitte zuerst ausschalten.'));
  fs.rmSync(path.join(hubPluginRoot(), status.packageName), { recursive: true, force: true });
});
