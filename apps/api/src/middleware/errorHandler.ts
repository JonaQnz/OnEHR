import { t } from 'core';
import { errorOrigin, safeStatus } from './diagnostics';
import { isAxiosError } from 'axios';
import type { DocumentCandidate } from 'core';
import { NextFunction, Request, RequestHandler, Response } from 'express';

export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly details?: { messages?: Array<{ severity: 'info' | 'warning' | 'error'; code?: string; path?: string; sessionId?: string; message: string }>; code?: string; candidates?: readonly DocumentCandidate[] }) {
    super(message);
    this.name = 'HttpError';
  }
}

export const asyncHandler = (handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) { _next(error); return; }
  // Body-parser may include raw request content in the exception. Only use
  // its known type/status pairs, never its body or diagnostic message.
  if (error instanceof Error && 'type' in error && 'status' in error) {
    if (error.type === 'entity.parse.failed' && error.status === 400) {
      error = new HttpError(400, t('Ungültiges JSON.'), { code: 'INVALID_JSON' });
    } else if (error.type === 'entity.too.large' && error.status === 413) {
      error = new HttpError(413, t('Die Anfrage ist zu groß.'), { code: 'PAYLOAD_TOO_LARGE' });
    }
  }
  // Express could not decode a part of the address, such as "%" alone.
  if (error instanceof URIError && (error as { status?: unknown }).status === 400) {
    error = new HttpError(400, t('Die Adresse der Anfrage ist ungültig.'), { code: 'INVALID_REQUEST' });
  }
  // EHRbase or another connected system failed, not onEHR. Its address and its
  // answer stay here; a 401 from there must not look like the end of the
  // person's own session, so it is never passed on as such.
  // Services that word their own error keep the original as its `cause`.
  const upstream = error instanceof HttpError ? undefined : [error, (error as { cause?: unknown } | undefined)?.cause].find((entry) => isAxiosError(entry));
  if (isAxiosError(upstream)) {
    error = upstream.response
      ? new HttpError(502, t('Ein angebundenes System hat die Anfrage nicht angenommen (HTTP {safeStatus}).', { safeStatus: safeStatus(upstream.response.status) }), { code: 'UPSTREAM_REJECTED' })
      : new HttpError(503, t('Ein angebundenes System ist gerade nicht erreichbar. Bitte später erneut versuchen.'), { code: 'UPSTREAM_UNAVAILABLE' });
  }
  const status = error instanceof HttpError ? error.status : 500;
  const details = error instanceof HttpError ? error.details : undefined;
  const clientMessage = error instanceof HttpError ? error.message : t('Unerwarteter Fehler auf dem Server.{value}', { value: res.locals?.requestId ? t(' Kennung für die Administration: {requestId}', { requestId: res.locals.requestId }) : '' });
  const code = details?.code;
  const category = code === 'INVALID_JSON' || code === 'PAYLOAD_TOO_LARGE' || code === 'SESSION_REVISION_CONFLICT' || code === 'EHRBASE_REQUEST_FAILED'
    || code === 'UPSTREAM_REJECTED' || code === 'UPSTREAM_UNAVAILABLE'
    ? code : error instanceof HttpError ? 'request_failed' : 'internal_error';
  if (res.locals) res.locals.failureCategory = category;
  console.error('[HTTP ERROR]', JSON.stringify({ requestId: res.locals?.requestId, category,
    status: safeStatus(status), ...(error instanceof HttpError ? {} : errorOrigin(error)) }));
  res.status(status).json({ error: clientMessage, ...(details || {}) });
};
