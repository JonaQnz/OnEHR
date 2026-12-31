import { msg, t } from 'core';
import express, { type RequestHandler } from 'express';
import { HttpError } from './errorHandler';

const NULL_CHARACTER = msg('Die Anfrage enthält ein Zeichen, das nicht erlaubt ist (Nullzeichen).');

/** PostgreSQL stores no null character. Refused here, nothing is half done by the time the database says no. */
export const refuseNullInAddress: RequestHandler = (req, _res, next) => {
  next(/%00/.test(req.originalUrl) ? new HttpError(400, t(NULL_CHARACTER), { code: 'INVALID_REQUEST' }) : undefined);
};

/** JSON can only hold one as an escape. After an escaped backslash it is plain text, as in the source of a form script. */
function refuseNullInBody(_req: unknown, _res: unknown, body: Buffer): void {
  if (body.includes('\\u0000') && /(?<!\\)(?:\\\\)*\\u0000/.test(body.toString('utf8'))) throw new HttpError(400, t(NULL_CHARACTER), { code: 'INVALID_REQUEST' });
}

/** Reads a JSON body up to `limit`. `tooLarge` says in words what is wrong with a larger one (marked with `msg`). */
export function jsonBody(limit = '100kb', tooLarge?: string): RequestHandler {
  const read = express.json({ limit, verify: refuseNullInBody });
  return (req, res, next) => read(req, res, (error?: unknown) => next(
    tooLarge && (error as { type?: string } | undefined)?.type === 'entity.too.large' ? new HttpError(413, t(tooLarge), { code: 'PAYLOAD_TOO_LARGE' }) : error,
  ));
}
