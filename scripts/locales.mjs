#!/usr/bin/env node
/**
 * Keeps the translation files complete.
 *
 *   node scripts/locales.mjs          what is missing or no longer used
 *   node scripts/locales.mjs --write  removes unused texts and sorts the files
 *
 * A text is German in the code, `t('Speichern')` or `msg('Speichern')`, and
 * that text is its key in `<package>/locales/<language>.json`. The app (web,
 * server and the packages both use) shares packages/core/locales, every plugin
 * brings its own file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');
const CALLS = new Set(['t', 'msg', 'translate']);

function sources(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(file);
    return /\.(tsx?|jsx?)$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/** The texts in one file, with the line they are first used in. */
export function textsIn(file) {
  const found = new Map();
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, /x$|\.js$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const add = (node) => {
    if (ts.isStringLiteralLike(node)) {
      if (!found.has(node.text)) found.set(node.text, `${path.relative(root, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    } else if (ts.isConditionalExpression(node)) { add(node.whenTrue); add(node.whenFalse); } else if (ts.isParenthesizedExpression(node)) add(node.expression);
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && CALLS.has(node.expression.text) && node.arguments[0]) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What a plugin says about itself in its package.json: the `onehr` part, in German. */
export function packageTexts(folder) {
  const { displayName, description, onehr = {} } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
  const services = (onehr.services || []).flatMap((service) => (typeof service === 'string' ? [service] : [service.name, service.text]));
  return [displayName, description, onehr.category, ...(onehr.provides || []), ...(onehr.steps || []), ...services].filter((text) => typeof text === 'string' && text);
}

/** Every translation file with the texts it has to have. */
export function catalogs() {
  const packages = path.join(root, 'packages');
  const plugins = fs.readdirSync(packages).filter((name) => {
    const file = path.join(packages, name, 'package.json');
    return fs.existsSync(file) && Boolean(JSON.parse(fs.readFileSync(file, 'utf8')).onehr);
  });
  // Part of the web app itself, so its texts are in the app's file.
  const shared = plugins.filter((name) => JSON.parse(fs.readFileSync(path.join(packages, name, 'package.json'), 'utf8')).onehr.builtIn);
  const own = plugins.filter((name) => !shared.includes(name) && fs.existsSync(path.join(packages, name, 'locales')));
  const collect = (folders) => {
    const texts = new Map();
    for (const folder of folders) for (const file of sources(folder)) for (const [text, where] of textsIn(file)) if (!texts.has(text)) texts.set(text, where);
    return texts;
  };
  const app = collect(['apps/web/src', 'apps/api/src', 'packages/core/src', 'packages/openehr-engine/src', 'packages/react-form-builder2/src', ...shared.map((name) => `packages/${name}/src`)].map((folder) => path.join(root, folder)));
  // The one command for operators that answers in the language of the installation.
  for (const [text, where] of textsIn(path.join(root, 'apps/api/scripts/check-stored-documents.js'))) if (!app.has(text)) app.set(text, where);
  // One line per FHIR element, `path|kind|label|words`: the label is shown.
  const elements = 'packages/core/src/fhir-mapping/elements.ts';
  for (const [, label] of fs.readFileSync(path.join(root, elements), 'utf8').matchAll(/'[^'|\n]+\|\w+\|([^'|\n]+)\|[^'|\n]*'/g)) if (!app.has(label)) app.set(label, elements);
  // The cards of the packages shipped with onEHR, as the hub shows them.
  const bundles = path.join(root, 'examples/bundles');
  for (const card of fs.readdirSync(bundles, { recursive: true }).filter((name) => /(^|[/.])card\.json$/.test(name)).sort()) {
    const { category, source, name, description, license, example } = JSON.parse(fs.readFileSync(path.join(bundles, card), 'utf8'));
    for (const text of [category, source, name, description, license, example]) if (text && !app.has(text)) app.set(text, `examples/bundles/${card}`);
  }
  // The plugin page shows the category of a plugin whose own texts are not loaded yet.
  for (const name of plugins) { const { category } = JSON.parse(fs.readFileSync(path.join(packages, name, 'package.json'), 'utf8')).onehr; if (category && !app.has(category)) app.set(category, `packages/${name}/package.json`); }
  for (const name of shared) for (const text of packageTexts(path.join(packages, name))) if (!app.has(text)) app.set(text, `packages/${name}/package.json`);
  return [
    { folder: path.join(packages, 'core/locales'), texts: app },
    ...own.map((name) => {
      const texts = collect([path.join(packages, name, 'src')]);
      for (const text of packageTexts(path.join(packages, name))) if (!texts.has(text)) texts.set(text, `packages/${name}/package.json`);
      return { folder: path.join(packages, name, 'locales'), texts };
    }),
  ];
}

const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort().join();

/** Missing, unused and wrongly filled entries of one language file. */
export function problems({ folder, texts }, language) {
  const file = path.join(folder, `${language}.json`);
  const messages = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  return {
    file, messages,
    missing: [...texts].filter(([text]) => !Object.hasOwn(messages, text)).map(([text, where]) => `${where}  ${JSON.stringify(text)}`),
    unused: Object.keys(messages).filter((text) => !texts.has(text)),
    placeholders: Object.entries(messages).filter(([text, translation]) => placeholders(text) !== placeholders(translation)).map(([text]) => text),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const write = process.argv.includes('--write');
  let wrong = 0;
  for (const catalog of catalogs()) {
    const languages = fs.readdirSync(catalog.folder).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
    for (const language of languages.length ? languages : ['en']) {
      const found = problems(catalog, language);
      if (write) {
        const kept = Object.entries(found.messages).filter(([text]) => catalog.texts.has(text)).sort(([a], [b]) => a.localeCompare(b, 'de') || (a < b ? -1 : 1));
        fs.writeFileSync(found.file, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
      }
      const unused = write ? [] : found.unused;
      wrong += found.missing.length + unused.length + found.placeholders.length;
      console.log(`${path.relative(root, found.file)}: ${Object.keys(found.messages).length} texts, ${found.missing.length} missing, ${unused.length} unused, ${found.placeholders.length} with other placeholders`);
      for (const line of [...found.missing.map((text) => `  missing ${text}`), ...unused.map((text) => `  unused  ${JSON.stringify(text)}`), ...found.placeholders.map((text) => `  placeholders ${JSON.stringify(text)}`)]) console.log(line);
    }
  }
  process.exitCode = wrong ? 1 : 0;
}
