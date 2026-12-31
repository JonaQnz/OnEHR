import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import path from 'path';
import { availableLanguages, DEFAULT_LANGUAGE, languageCode, registerMessages, removeMessages, setLanguageSource, SOURCE_LANGUAGE, t, type Messages } from 'core';
import { configuredLanguage, dataDirectory } from './configService';

/**
 * Which language the server answers in, and where the translations come from:
 *
 * 1. packages/core/locales/<language>.json, shipped with onEHR
 * 2. locales/<language>.json in the folder of a plugin
 * 3. DATA_DIR/locales/<language>.json, an installation's own wording or a further language
 *
 * The last one wins. A user's choice travels in a cookie; without one, the
 * language of the installation applies (setting `language`, or APP_LANGUAGE),
 * and English if none is set.
 */
export const LANGUAGE_COOKIE = 'onehr_language';

const FILE = /^([a-z]{2,3})\.json$/;

/** The translations in a folder. A file that cannot be read is reported and left out. */
function readMessages(folder: string): [language: string, messages: Messages][] {
  let names: string[];
  try { names = fs.readdirSync(folder); } catch { return []; }
  return names.sort().flatMap((name): [string, Messages][] => {
    const language = FILE.exec(name)?.[1];
    if (!language) return [];
    try {
      const content: unknown = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('not an object');
      return [[language, Object.fromEntries(Object.entries(content).filter(([, text]) => typeof text === 'string' && text)) as Messages]];
    } catch {
      console.warn('[LANGUAGE] Translation file could not be read', JSON.stringify({ file: name }));
      return [];
    }
  });
}

/** What a folder looked like when it was read, so that it is only read again after a change. */
const seen = new Map<string, string>();
function fingerprint(folder: string): string {
  try {
    return fs.readdirSync(folder).filter((name) => FILE.test(name)).sort().map((name) => {
      const { mtimeMs, size } = fs.statSync(path.join(folder, name));
      return `${name}:${mtimeMs}:${size}`;
    }).join('|');
  } catch { return ''; }
}

function load(origin: string, folder: string): void {
  const now = `${folder}|${fingerprint(folder)}`;
  if (seen.get(origin) === now) return;
  seen.set(origin, now);
  removeMessages(origin);
  for (const [language, messages] of readMessages(folder)) registerMessages(language, messages, origin);
}

/** Texts of a plugin, also of one that is installed but switched off: its description is shown too. */
export const loadPluginMessages = (packageName: string, folder: string): void => load(`plugin:${packageName}`, path.join(folder, 'locales'));

/** Reads what changed on disk since the last call, so that a new wording needs no restart. */
export function refreshMessages(): void {
  load('app', path.join(path.dirname(require.resolve('core/package.json')), 'locales'));
  load('own', path.join(dataDirectory(), 'locales'));
}

export const isAvailable = (language: string | undefined): language is string => Boolean(language) && availableLanguages().some(({ code }) => code === language);

/** The language for everybody who has not chosen one. */
export function defaultLanguage(): string {
  return [configuredLanguage(), DEFAULT_LANGUAGE].find(isAvailable) ?? SOURCE_LANGUAGE;
}

/** The choice in the cookie, if there still is a translation for it. */
export function chosenLanguage(cookies: string | undefined): string | undefined {
  const value = cookies?.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(`${LANGUAGE_COOKIE}=`))?.slice(LANGUAGE_COOKIE.length + 1);
  const language = languageCode(value);
  return isAvailable(language) ? language : undefined;
}

const ofRequest = new AsyncLocalStorage<string>();
/** Everything `work` starts answers in this language. */
export const inLanguage = <T>(language: string, work: () => T): T => ofRequest.run(language, work);

// Work without a request, e.g. an e-mail sent later on, uses the language of the installation.
setLanguageSource(() => ofRequest.getStore() ?? defaultLanguage());
refreshMessages();

/** What a plugin declares about itself for people to read. Everything else in a declaration is for the program. */
const READABLE = new Set(['label', 'title', 'description', 'actionLabel', 'group', 'placeholder', 'help', 'helpText', 'hint', 'text', 'confirm', 'enumLabels', 'provides', 'steps']);

/** A copy of what plugins declared, with the texts for people in the language of the request. */
export function translated<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (READABLE.has(key) ? t(value) : value) as T;
  if (Array.isArray(value)) return value.map((entry) => translated(entry, key)) as T;
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(source).map(([name, entry]) => {
    // A manifest and a service carry their title as `name`; a suggested text is a default without a fixed choice.
    const readable = (name === 'name' && ('apiVersion' in source || 'check' in source || 'text' in source)) || (name === 'default' && source.type === 'string' && !source.enum);
    return [name, readable && typeof entry === 'string' ? t(entry) : translated(entry, READABLE.has(name) ? name : '')];
  })) as T;
}
