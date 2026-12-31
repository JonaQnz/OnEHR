import { applyLanguagePack, currentLanguage, DEFAULT_LANGUAGE, languageCode, SOURCE_LANGUAGE, type Language, type LanguagePack } from 'core';
import { API_BASE_URL } from './apiBaseUrl';

interface Answer extends LanguagePack { defaultLanguage: string; languages: Language[] }

let offered: Language[] = [];

/** The languages this installation has texts for. */
export const offeredLanguages = (): readonly Language[] => offered;

const LAST = 'onehr_language';
const remembered = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const remember = (language: string) => { try { localStorage.setItem(LAST, language); } catch { /* only needed while the server is away */ } };

async function ask(init?: RequestInit): Promise<Answer> {
  const response = await fetch(`${API_BASE_URL}/language`, { credentials: 'include', ...init });
  const answer = await response.json() as Answer & { error?: string };
  if (!response.ok || !languageCode(answer.language)) throw new Error(answer.error);
  return answer;
}

/**
 * Has to be done before any page is loaded: many of them read their texts once,
 * as the file is loaded. Without an answer the page starts in the language it
 * had the last time, and says itself that the server cannot be reached.
 */
export async function loadLanguage(): Promise<void> {
  try {
    const answer = await ask({ signal: AbortSignal.timeout(5_000) });
    offered = answer.languages;
    applyLanguagePack(answer);
    remember(answer.language);
  } catch (error) {
    console.warn('[LANGUAGE] Translations could not be loaded', error);
    if (remembered() !== SOURCE_LANGUAGE) {
      const messages = await import('../../../../packages/core/locales/en.json').then((file) => file.default, () => ({}));
      applyLanguagePack({ language: DEFAULT_LANGUAGE, messages });
    }
  }
  document.documentElement.lang = currentLanguage();
}

/** Whether the server would now answer in another language than this page is in, e.g. after a changed setting. */
export const languageHasChanged = async (): Promise<boolean> => (await ask()).language !== currentLanguage();

/** Texts are read as the page is loaded, so a new language starts with a new page. Unsaved entries were asked about before. */
export function reloadPage(): void {
  window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), { capture: true });
  window.location.reload();
}

/** Remembers the choice in this browser and shows the page in it. */
export async function chooseLanguage(language: string): Promise<void> {
  await ask({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language }) });
  reloadPage();
}
