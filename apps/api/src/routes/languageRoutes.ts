import { Router } from 'express';
import { availableLanguages, languageCode, languagePack, t } from 'core';
import { HttpError } from '../middleware/errorHandler';
import { defaultLanguage, inLanguage, isAvailable, LANGUAGE_COOKIE, refreshMessages } from '../services/languageService';
import { getConfig } from '../services/configService';
import { usesHttps } from '../services/userAuthService';

const router = Router();
const YEAR = 365 * 24 * 60 * 60;

const answer = () => ({ ...languagePack(), defaultLanguage: defaultLanguage(), languages: availableLanguages() });

/** The texts of the interface. Public: the sign-in page and a patient's page need them as well. */
router.get('/', (_req, res) => {
  refreshMessages();
  res.set('Cache-Control', 'no-store').json(answer());
});

/** Remembers a choice in this browser, with or without an account. An empty choice goes back to the installation's language. */
router.put('/', (req, res) => {
  const wanted = req.body?.language;
  const language = languageCode(wanted);
  if (wanted && !isAvailable(language)) throw new HttpError(400, t('Diese Sprache gibt es hier nicht.'), { code: 'UNKNOWN_LANGUAGE' });
  const secure = getConfig().sessionCookieSecure ?? usesHttps(req);
  res.setHeader('Set-Cookie', `${LANGUAGE_COOKIE}=${language ?? ''}; Max-Age=${language ? YEAR : 0}; HttpOnly; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`);
  inLanguage(language ?? defaultLanguage(), () => res.json(answer()));
});

export default router;
