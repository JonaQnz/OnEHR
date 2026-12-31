import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { validatePlugin } from './plugin.cjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const stable = data => JSON.stringify(data, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const lists = ['forms','templates','storedQueries','widgets','codeFunctions','terminologies','terminologyReferences','scriptConnectors'];
const check = (ok, message) => { if (!ok) throw new Error(message); };

export function validate({ metadata: m, bundle }) {
  const { manifest: a, content } = bundle;
  check(bundle.bundleVersion === '2.0' && a.format === 'onehr.form-bundle', 'Bundle 2.0 erwartet (ohne frühere Versionen)');
  for (const field of ['packageId','description','category','author','license','language']) {
    check(typeof m[field] === 'string' && m[field].trim() && m[field].length <= 1500, 'Metadaten fehlen: ' + field);
  }
  check(/^[a-z0-9][a-z0-9.-]{2,99}$/.test(m.packageId) && /^\d+\.\d+\.\d+$/.test(a.version), 'Paket-ID oder Version ungültig');
  check(typeof a.name === 'string' && a.name.trim() && typeof a.source.lineageId === 'string' && a.source.lineageId, 'Formularherkunft fehlt');
  const entries = new Map();
  for (const list of lists) {
    check(Array.isArray(content[list]), 'Fehlende Liste ' + list);
    for (const { key, ...data } of content[list]) {
      check(typeof key === 'string' && !entries.has(key), 'Doppelter oder fehlender Schlüssel');
      entries.set(key, 'sha256:' + hash(stable(data)));
    }
  }
  check(content.forms.some(f => f.key === a.root && f.lineageId === a.source.lineageId && f.version === a.version), 'Wurzelformular fehlt');
  check(a.dependencies.every(d => entries.has(d.from) && entries.has(d.to)), 'Abhängigkeit fehlt');
  for (const item of a.items) {
    check(entries.has(item.key) && entries.get(item.key) === item.checksum, 'Prüfsumme ungültig');
    entries.delete(item.key);
  }
  check(!entries.size, 'Inhalte fehlen im Manifest');
  const bytes = JSON.stringify(bundle);
  check(Buffer.byteLength(bytes) < 50 * 1024 ** 2, 'Paket zu groß');
  check(!/"(?:password|accessToken|apiKey|clientSecret|authorization)"\s*:\s*"[^"]+"/i.test(bytes), 'Mögliche Zugangsdaten entfernen');
  return { packageId: m.packageId, name: a.name, version: a.version, description: m.description,
    category: m.category, author: m.author, license: m.license, language: m.language,
    lineage: a.source.lineageId, rootHash: a.items.find(i => i.key === a.root).checksum,
    sha256: hash(bytes), file: hash(bytes) + '.json' };
}

export function build(input, output) {
  mkdirSync(output, { recursive: true });
  const latest = new Map(), versions = new Set(), owners = new Map(), plugins = new Map();
  for (const file of readdirSync(input).filter(f => f.endsWith('.json'))) {
    const path = join(input, file);
    check(lstatSync(path).isFile(), 'Nur reguläre Dateien erlaubt');
    const submission = JSON.parse(readFileSync(path, 'utf8'));
    if (submission.plugin) {
      const entry = validatePlugin(submission), key = 'plugin:' + entry.packageName + '@' + entry.version;
      check(!versions.has(key), 'Doppelte Plugin-Version');
      versions.add(key);
      writeFileSync(join(output, entry.file), JSON.stringify(submission.plugin));
      const previous = plugins.get(entry.packageName);
      if (!previous || entry.version.localeCompare(previous.version, 'en', { numeric: true }) > 0) plugins.set(entry.packageName, entry);
      continue;
    }
    const entry = validate(submission);
    const id = entry.packageId, key = id + '@' + entry.version;
    check(!versions.has(key), 'Doppelte Paketversion');
    versions.add(key);
    const previous = latest.get(id);
    check(!previous || previous.lineage === entry.lineage, 'Formularlinie geändert');
    check(!owners.has(entry.lineage) || owners.get(entry.lineage) === id, 'Paket-ID geändert');
    owners.set(entry.lineage, id);
    writeFileSync(join(output, entry.file), JSON.stringify(submission.bundle));
    if (submission.screenshot) {
      check(/^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(submission.screenshot), 'PNG erwartet');
      const png = Buffer.from(submission.screenshot.split(',')[1], 'base64');
      check(png.length <= 2 * 1024 ** 2 && png.subarray(0,8).toString('hex') === '89504e470d0a1a0a', 'PNG ungültig');
      entry.screenshot = hash(png) + '.png';
      writeFileSync(join(output, entry.screenshot), png);
    }
    if (!previous || entry.version.localeCompare(previous.version, 'en', { numeric: true }) > 0) latest.set(id, entry);
  }
  writeFileSync(join(output,'registry.json'), JSON.stringify({ schema: 1, packages: [...latest.values()], plugins: [...plugins.values()] }, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) build('submissions','dist');
