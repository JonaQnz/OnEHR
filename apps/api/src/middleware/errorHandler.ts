import { safeStatus } from './diagnostics';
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

/** Where an unexpected error came from. Never its message, which may carry clinical content. */
function origin(error: unknown): { type?: string; errorCode?: string; at?: string } {
  if (!(error instanceof Error)) return {};
  const { code } = error as { code?: unknown };
  const at = error.stack?.split('\n').filter((line) => !line.includes('node_modules')).map((line) => /((?:dist|src)\/[\w./-]+:\d+):\d+\)?$/.exec(line)?.[1]).find(Boolean);
  return { type: error.name, ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? { errorCode: code } : {}), ...(at ? { at } : {}) };
}

export const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) { _next(error); return; }
  // Body-parser may include raw request content in the exception. Only use
  // its known type/status pairs, never its body or diagnostic message.
  if (error instanceof Error && 'type' in error && 'status' in error) {
    if (error.type === 'entity.parse.failed' && error.status === 400) {
      error = new HttpError(400, 'Ungültiges JSON.', { code: 'INVALID_JSON' });
    } else if (error.type === 'entity.too.large' && error.status === 413) {
      error = new HttpError(413, 'Die Anfrage ist zu groß.', { code: 'PAYLOAD_TOO_LARGE' });
    }
  }
  // EHRbase or another connected system failed, not onEHR. Its address and its
  // answer stay here; a 401 from there must not look like the end of the
  // person's own session, so it is never passed on as such.
  // Services that word their own error keep the original as its `cause`.
  const upstream = error instanceof HttpError ? undefined : [error, (error as { cause?: unknown } | undefined)?.cause].find((entry) => isAxiosError(entry));
  if (isAxiosError(upstream)) {
    error = upstream.response
      ? new HttpError(502, `Ein angebundenes System hat die Anfrage nicht angenommen (HTTP ${safeStatus(upstream.response.status)}).`, { code: 'UPSTREAM_REJECTED' })
      : new HttpError(503, 'Ein angebundenes System ist gerade nicht erreichbar. Bitte später erneut versuchen.', { code: 'UPSTREAM_UNAVAILABLE' });
  }
  const status = error instanceof HttpError ? error.status : 500;
  const details = error instanceof HttpError ? error.details : undefined;
  const clientMessage = error instanceof HttpError ? error.message : `Unerwarteter Fehler auf dem Server.${res.locals?.requestId ? ` Kennung für die Administration: ${res.locals.requestId}` : ''}`;
  const code = details?.code;
  const category = code === 'INVALID_JSON' || code === 'PAYLOAD_TOO_LARGE' || code === 'SESSION_REVISION_CONFLICT' || code === 'EHRBASE_REQUEST_FAILED'
    || code === 'UPSTREAM_REJECTED' || code === 'UPSTREAM_UNAVAILABLE'
    ? code : error instanceof HttpError ? 'request_failed' : 'internal_error';
  if (res.locals) res.locals.failureCategory = category;
  console.error('[HTTP ERROR]', JSON.stringify({ requestId: res.locals?.requestId, category,
    status: safeStatus(status), ...(error instanceof HttpError ? {} : origin(error)) }));
  res.status(status).json({ error: clientMessage, ...(details || {}) });
};
