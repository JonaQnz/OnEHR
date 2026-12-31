/**
 * Texts of the user interface in several languages.
 *
 * The German text in the code is the key: `t('Speichern')`. A language is a
 * plain JSON file of German text to translation (packages/core/locales, the
 * `locales` folder of a plugin, or DATA_DIR/locales on a server). Whatever has
 * no translation is shown in English or else in German, so nothing ever stays empty.
 *
 * Who is asked for the language differs: the web app has one per page, the
 * server one per request. Both set it with `setLanguageSource`.
 */

/** The language the texts in the code are written in. */
export const SOURCE_LANGUAGE = 'de';

/** The language onEHR starts in, until an installation or a person chooses another. */
export const DEFAULT_LANGUAGE = 'en';

/** German text to translation. `{name}` in a text stands for a value. */
export type Messages = Readonly<Record<string, string>>;
export interface Language { code: string; /** In the language itself, e.g. "Deutsch". */ name: string }

interface State { catalogs: Map<string, Map<string, Messages>>; language: () => string; /** For packages without a dependency on this one. */ t?: typeof t }

// One state for all copies of this module: a plugin may bring a copy of its own.
const KEY = Symbol.for('onehr.i18n');
const shared = globalThis as unknown as Record<symbol, State | undefined>;
const state: State = shared[KEY] ??= { catalogs: new Map(), language: () => SOURCE_LANGUAGE };

/** "en" from "en", "en-GB" or "EN_us"; undefined if it is no language code. */
export function languageCode(value: unknown): string | undefined {
  const code = typeof value === 'string' ? value.trim().match(/^([a-z]{2,3})(?:[-_][a-z0-9-]+)?$/i)?.[1] : undefined;
  return code?.toLowerCase();
}

/** Tells `t` where to look up the language each time it is called. */
export function setLanguageSource(source: () => string): void { state.language = source; }
export const currentLanguage = (): string => state.language();

/** For dates and numbers. English follows the British way (day before month), like the date fields of the app. */
export function localeOf(language: string): string {
  return language === 'de' ? 'de-DE' : language === 'en' ? 'en-GB' : language;
}
export const currentLocale = (): string => localeOf(currentLanguage());

/**
 * Adds translations; calling it again for the same origin replaces them.
 * `origin` says whose they are: `plugin:<name>`, `app`, or `own` for the
 * server's own files. Where two translate the same text, `own` wins over `app`
 * and `app` over a plugin, so a plugin cannot reword the app.
 */
export function registerMessages(language: string, messages: Messages, origin = 'app'): void {
  const rank = (name: string) => (name === 'own' ? 2 : name === 'app' ? 1 : 0);
  const others = [...state.catalogs.get(language) || []].filter(([name]) => name !== origin);
  state.catalogs.set(language, new Map([...others, [origin, messages] as const].sort(([a], [b]) => rank(a) - rank(b))));
}
export function removeMessages(origin: string): void {
  for (const catalogs of state.catalogs.values()) catalogs.delete(origin);
}
/** Where a text is looked up, the last one wins: what a further language lacks is shown in English. */
function* catalogsFor(language: string): Iterable<Messages> {
  if (language !== SOURCE_LANGUAGE && language !== DEFAULT_LANGUAGE) yield* catalogsFor(DEFAULT_LANGUAGE);
  yield* state.catalogs.get(language)?.values() || [];
}
/** All translations for a language in one object, e.g. to hand them to the browser. */
export function messagesOf(language: string): Messages {
  return Object.assign({}, ...catalogsFor(language));
}

/** The languages one can choose: German and every language the app itself is translated into. */
export function availableLanguages(): Language[] {
  return [...new Set([SOURCE_LANGUAGE, ...[...state.catalogs].filter(([, origins]) => origins.has('app') || origins.has('own')).map(([code]) => code)])].map((code) => ({ code, name: languageName(code) }));
}
/** "Deutsch", "English", "Français"; the code itself if the platform does not know it. */
export function languageName(code: string, inLanguage = code): string {
  try {
    const name = new Intl.DisplayNames([inLanguage], { type: 'language' }).of(code) || code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch { return code; }
}

/** A language as it is handed to another place that runs this code on its own: the browser, or a worker in it. */
export interface LanguagePack { language: string; messages: Messages }
export const languagePack = (): LanguagePack => ({ language: currentLanguage(), messages: messagesOf(currentLanguage()) });
export function applyLanguagePack({ language, messages }: LanguagePack): void {
  registerMessages(language, messages);
  setLanguageSource(() => language);
}

const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
const fill = (text: string, values?: Record<string, unknown>) =>
  (values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (has(values, name) ? String(values[name]) : whole)) : text);

/** `t` for a certain language instead of the current one. */
export function translate(language: string, text: string, values?: Record<string, unknown>): string {
  let found: string | undefined;
  for (const messages of catalogsFor(language)) if (has(messages, text)) found = messages[text];
  return fill(found ?? text, values);
}

/** The text in the current language, with `{name}` replaced by `values.name`. */
export function t(text: string, values?: Record<string, unknown>): string {
  return translate(currentLanguage(), text, values);
}

/**
 * Marks a text for translation without translating it yet. For constants that
 * are read once when the program starts: they are passed through `t` when shown.
 */
export const msg = (text: string): string => text;
state.t ??= t;
