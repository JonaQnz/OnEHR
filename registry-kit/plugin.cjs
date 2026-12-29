const { createHash } = require('node:crypto');

// CommonJS, because the onEHR server uses the same check (apps/api/src/services/pluginSourceService.ts).

const check = (ok, message) => { if (!ok) throw new Error(message); };
const filled = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
const PERMISSIONS = ['form:read', 'form:write', 'patient:read', 'patient:write', 'records:read', 'ehrbase:read', 'ehrbase:write', 'network:request'];
// npm runs these on its own, before anybody switched the plugin on.
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
// Short values in tests/ are made up ('test-key'); real keys are long.
const SECRET = /(?:password|accessToken|apiKey|clientSecret|authorization)["']?\s*[:=]\s*["'`][^"'`]+["'`]/i;
// A PNG of at most 2 MB in base64. Pictures travel inside the plugin, so its checksum covers them.
const PICTURE = /^screenshots\/[\w-]+\.png$/;
const isPng = content => content.length <= 2796204 && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(content);
const SERVICE_CHECKS = ['terminology', 'ehrbase'];
const TEST_SECRET = /(?:password|accessToken|apiKey|clientSecret|authorization)["']?\s*[:=]\s*["'`][^"'`]{16,}["'`]/i;

/** Checks one plugin file as it is published: { format, formatVersion, files }. Never runs its code. */
function validatePluginSource(plugin) {
  check(plugin?.format === 'onehr.plugin' && plugin.formatVersion === 1, 'Plugin-Format 1 erwartet');
  check(Array.isArray(plugin.files) && plugin.files.length > 0 && plugin.files.length <= 200, 'Keine oder zu viele Dateien');
  check(Buffer.byteLength(JSON.stringify(plugin)) < 10 * 1024 ** 2, 'Plugin zu groß (höchstens 10 MB)');
  const seen = new Set();
  for (const file of plugin.files) {
    const { path, content, encoding } = file ?? {};
    check(typeof path === 'string' && path.length <= 200 && typeof content === 'string', 'Ungültige Datei');
    // Plain relative names only: no "..", no hidden files, nothing that shadows installed packages or build output.
    check(path.split('/').every(part => /^[\w@-][\w@.-]*$/.test(part) && !part.endsWith('.') && !['node_modules', 'dist'].includes(part.toLowerCase())), 'Unzulässiger Dateiname: ' + path);
    check(!seen.has(path.toLowerCase()), 'Doppelte Datei: ' + path);
    seen.add(path.toLowerCase());
    if (PICTURE.test(path)) { check(encoding === 'base64' && isPng(content), 'Screenshot muss eine PNG-Datei bis 2 MB sein: ' + path); continue; }
    check(encoding === undefined, 'Nur Screenshots dürfen Bilddateien sein: ' + path);
    check(!(path.startsWith('tests/') ? TEST_SECRET : SECRET).test(content), 'Mögliche Zugangsdaten entfernen: ' + path);
  }
  check([...seen].filter(path => PICTURE.test(path)).length <= 4, 'Höchstens vier Screenshots');
  for (const path of seen) for (const other of seen) check(!other.startsWith(path + '/'), 'Datei und Ordner heißen gleich: ' + path);
  check([...seen].some(path => path.startsWith('src/')), 'Quelltext unter src/ fehlt');
  check(!seen.has('binding.gyp'), 'Installationsskripte sind nicht erlaubt'); // npm would build it on install

  let info;
  try { info = JSON.parse(plugin.files.find(file => file.path === 'package.json').content); } catch { throw new Error('package.json fehlt oder ist ungültig'); }
  check(/^formbuilder-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(info.name) && info.name.length <= 100, 'Der Paketname muss mit „formbuilder-“ beginnen');
  check(/^\d+\.\d+\.\d+$/.test(info.version), 'Version wie 1.0.0 erwartet');
  check(filled(info.displayName, 100) && filled(info.description, 1500), 'displayName oder description fehlt');
  check(INSTALL_SCRIPTS.every(name => !info.scripts?.[name]), 'Installationsskripte sind nicht erlaubt');
  check(info.bin === undefined, 'Eigene Befehle (bin) sind nicht erlaubt');
  check(info.dependencies?.['plugin-api'] || info.peerDependencies?.['plugin-api'], 'Abhängigkeit „plugin-api“ fehlt');
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, range] of Object.entries(info[group] ?? {})) {
      check(typeof range === 'string' && /^[\d^~<>=*.\s|x-]+$/.test(range), 'Nur Versionen aus der npm-Registry erlaubt: ' + name);
    }
  }
  const store = info.onehr ?? {};
  check(!store.builtIn, 'Fest eingebaute Pakete gehören nicht in den Hub');
  check(filled(store.category, 60), 'onehr.category fehlt');
  check(Array.isArray(store.permissions) && store.permissions.every(entry => PERMISSIONS.includes(entry)), 'onehr.permissions fehlt oder enthält ein unbekanntes Recht');
  const { requires = [], services = [], provides = [], steps = [] } = store;
  check(Array.isArray(requires) && requires.every(entry => filled(entry?.type, 60)
    && [entry.capability, entry.plugin].every(value => value === undefined || filled(value, 100))), 'onehr.requires ist ungültig');
  check(Array.isArray(services) && services.every(entry => filled(entry, 100) || filled(entry?.name, 100)
    && (entry.text === undefined || filled(entry.text, 300)) && (entry.check === undefined || SERVICE_CHECKS.includes(entry.check))), 'onehr.services ist ungültig');
  for (const [key, list] of Object.entries({ provides, steps })) {
    check(Array.isArray(list) && list.length <= 12 && list.every(entry => filled(entry, 300)), `onehr.${key} ist ungültig`);
  }
  return { packageName: info.name, name: info.displayName, version: info.version, description: info.description, category: store.category,
    permissions: store.permissions, requires, services, provides, steps };
}

/** A submission as the app prepares it: { metadata, plugin }. Returns its catalogue entry. */
function validatePlugin({ metadata, plugin }) {
  const entry = validatePluginSource(plugin);
  for (const field of ['author', 'license', 'language']) check(filled(metadata?.[field], 150), 'Metadaten fehlen: ' + field);
  const sha256 = createHash('sha256').update(JSON.stringify(plugin)).digest('hex');
  return { ...entry, author: metadata.author, license: metadata.license, language: metadata.language, sha256, file: sha256 + '.json' };
}

module.exports = { validatePlugin, validatePluginSource };
