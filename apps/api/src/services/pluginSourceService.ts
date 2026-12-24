import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../middleware/errorHandler';

/** One plugin as the hub on GitHub takes it. Checked again there (registry-kit/plugin.mjs). */
export interface PluginSource {
  format: 'onehr.plugin';
  formatVersion: 1;
  files: { path: string; content: string }[];
}

const MAX_FILES = 200;
const MAX_BYTES = 5 * 1024 ** 2;
// Same rule as in registry-kit/plugin.mjs. Checked here as well, because a public pull request is visible before anybody reviews it.
const SECRET = /(?:password|accessToken|apiKey|clientSecret|authorization)["']?\s*[:=]\s*["'`][^"'`]+["'`]/i;
const TEST_SECRET = /(?:password|accessToken|apiKey|clientSecret|authorization)["']?\s*[:=]\s*["'`][^"'`]{16,}["'`]/i;
const SKIPPED = new Set(['node_modules', 'dist', 'package-lock.json']);

/** Collects the source files of a package. Build output, hidden files (.env, .npmrc) and links stay out. */
export function exportPluginSource(folder: string): PluginSource {
  const files: PluginSource['files'] = [];
  let bytes = 0;
  const collect = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.tsbuildinfo') || SKIPPED.has(entry.name)) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { collect(file); continue; }
      if (!entry.isFile()) continue;
      const name = path.relative(folder, file).split(path.sep).join('/');
      const raw = fs.readFileSync(file);
      const content = raw.toString('utf8');
      if (!Buffer.from(content).equals(raw) || content.includes('\0')) throw new HttpError(422, `${name} ist keine Textdatei. Der Hub nimmt nur lesbaren Quelltext.`);
      if ((name.startsWith('tests/') ? TEST_SECRET : SECRET).test(content)) throw new HttpError(422, `Mögliche Zugangsdaten in ${name}. Bitte vor dem Teilen entfernen.`);
      bytes += raw.length;
      files.push({ path: name, content });
      if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new HttpError(422, 'Das Plugin ist für den Hub zu groß (höchstens 200 Dateien und 5 MB).');
    }
  };
  collect(folder);
  if (!files.some((file) => file.path.startsWith('src/'))) throw new HttpError(422, 'Zu diesem Plugin liegt hier kein Quelltext.');
  return { format: 'onehr.plugin', formatVersion: 1, files };
}
