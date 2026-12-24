// Takes a plugin file from the hub into packages/. Runs on a developer's checkout, never on a server:
//   node scripts/add-plugin.mjs <file.json> --sha256 <checksum shown in the hub> [--replace]
// It writes files only. It installs nothing and runs none of the plugin's code.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { validatePluginSource } from '../registry-kit/plugin.cjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function addPlugin(file, { sha256, replace = false, root = repository }) {
  const raw = readFileSync(file);
  if (createHash('sha256').update(raw).digest('hex') !== sha256) throw new Error('Die Datei stimmt nicht mit der Prüfsumme überein.');
  const plugin = JSON.parse(raw.toString('utf8'));
  const entry = validatePluginSource(plugin);
  const packages = join(root, 'packages');
  const existing = readdirSync(packages).find((name) => {
    try { return JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8')).name === entry.packageName; } catch { return false; }
  });
  const folder = join(packages, existing ?? entry.packageName);
  if (existsSync(folder)) {
    if (!existing || !lstatSync(folder).isDirectory()) throw new Error(`Der Ordner ${folder} gehört zu etwas anderem.`);
    if (!replace) throw new Error(`${entry.packageName} gibt es schon in ${folder}. Zum Ersetzen --replace angeben.`);
    rmSync(folder, { recursive: true });
  }
  for (const { path, content, encoding } of plugin.files) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(content, encoding ?? 'utf8'));
  }
  return { ...entry, folder };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { sha256: { type: 'string' }, replace: { type: 'boolean' } } });
    if (positionals.length !== 1 || !values.sha256) throw new Error('Aufruf: node scripts/add-plugin.mjs <datei.json> --sha256 <prüfsumme> [--replace]');
    const { name, version, folder, packageName } = addPlugin(positionals[0], values);
    console.log(`${name} ${version} liegt in ${folder}. Es ist weder gebaut noch eingeschaltet.\nWeiter mit docs/plugin-store.md, Abschnitt „Ein Plugin aus dem Hub aufnehmen“ (${packageName}).`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
