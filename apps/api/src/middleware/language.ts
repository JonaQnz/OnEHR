import type { RequestHandler } from 'express';
import { languageCode } from 'core';
import { chosenLanguage, defaultLanguage, inLanguage, isAvailable } from '../services/languageService';

/** Everything this request leads to is answered in the language of whoever sent it. A patient's page sends no cookies but says it in a header. */
export const requestLanguage: RequestHandler = (req, _res, next) => {
  const named = languageCode(req.get('x-language'));
  inLanguage(isAvailable(named) ? named : chosenLanguage(req.headers.cookie) ?? defaultLanguage(), next);
};
