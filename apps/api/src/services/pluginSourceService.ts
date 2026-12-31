import { t } from 'core';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../middleware/errorHandler';
import type { PluginRequirement, PluginService } from '../plugins/pluginRegistry';

/** One plugin as a hub takes it, here or on GitHub. */
export interface PluginSource {
  format: 'onehr.plugin';
  formatVersion: 1;
  /** Text, except screenshots/*.png, which are base64. */
  files: { path: string; content: string; encoding?: 'base64' }[];
}

/** What a hub lists about a plugin. */
export interface PluginEntry {
  packageName: string; name: string; version: string; description: string; category: string;
  permissions: string[]; requires: PluginRequirement[]; services: PluginService[]; provides: string[]; steps: string[];
  author: string; license: string; language: string; sha256: string; file: string;
}

// The check the hub on GitHub runs as well. It lives there, because that folder becomes its own repository.
const kit = require(path.resolve(__dirname, '../../../../registry-kit/plugin.cjs')) as {
  validatePluginSource(plugin: unknown): unknown;
  validatePlugin(submission: { metadata: unknown; plugin: unknown }): PluginEntry;
};

function checked<T>(check: () => T): T {
  try { return check(); } catch (error) { throw new HttpError(422, error instanceof Error ? error.message : t('Ungültiges Plugin.')); }
}

/** Checks a submission without running it and drops whatever does not belong into the file. */
export function checkPluginSubmission({ metadata, plugin }: { metadata: any; plugin: any }): { entry: PluginEntry; plugin: PluginSource } {
  const clean = { format: plugin?.format, formatVersion: plugin?.formatVersion,
    files: Array.isArray(plugin?.files) ? plugin.files.map((file: any) => ({ path: file?.path, content: file?.content, ...(file?.encoding === undefined ? {} : { encoding: file.encoding }) })) : [] } as PluginSource;
  return { entry: checked(() => kit.validatePlugin({ metadata, plugin: clean })), plugin: clean };
}

const MAX_FILES = 200;
const MAX_BYTES = 7 * 1024 ** 2;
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
      const picture = /^screenshots\/[^/]+\.png$/.test(name);
      const content = raw.toString(picture ? 'base64' : 'utf8');
      if (!picture && (!Buffer.from(content).equals(raw) || content.includes('\0'))) throw new HttpError(422, t('{name} ist keine Textdatei. Der Hub nimmt nur lesbaren Quelltext.', { name }));
      bytes += raw.length;
      files.push({ path: name, content, ...(picture ? { encoding: 'base64' as const } : {}) });
      if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new HttpError(422, t('Das Plugin ist für den Hub zu groß (höchstens 200 Dateien und 7 MB).'));
    }
  };
  collect(folder);
  if (!files.some((file) => file.path.startsWith('src/'))) throw new HttpError(422, t('Zu diesem Plugin liegt hier kein Quelltext.'));
  const source: PluginSource = { format: 'onehr.plugin', formatVersion: 1, files };
  // Before it leaves this server: a public pull request is visible before anybody reviews it.
  checked(() => kit.validatePluginSource(source));
  return source;
}

/** Puts uploaded pictures in place of the ones the package brings along. */
export function withScreenshots(source: PluginSource, pictures: unknown): PluginSource {
  if (pictures === undefined) return source;
  if (!Array.isArray(pictures) || pictures.length > 4) throw new HttpError(400, t('Höchstens vier Screenshots.'));
  return { ...source, files: [...source.files.filter((file) => !file.path.startsWith('screenshots/')),
    ...pictures.map((content, index) => ({ path: `screenshots/${index + 1}.png`, content, encoding: 'base64' as const }))] };
}
