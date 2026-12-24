import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const scopes = new Set([
  'auth', 'health', 'form-sessions', 'composition-sessions', 'form-launches', 'data-providers',
  'patients', 'script-connectors', 'functions', 'widgets', 'terminology', 'admin', 'forms',
  'templates', 'hub', 'plugins', 'config', 'ehrbase',
]);

export function safeMethod(value: unknown) {
  const method = typeof value === 'string' ? value.toUpperCase() : '';
  return methods.has(method) ? method : 'OTHER';
}

export function safeStatus(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : 0;
}

function requestScope(req: Request) {
  const [, prefix, scope] = req.path.split('/', 3);
  return prefix === 'api' && scopes.has(scope) ? scope : 'other';
}

// Never copy request paths, query strings, caller IDs or exception text into logs.
export const requestDiagnostics: RequestHandler = (req, res, next) => {
  const requestId = randomUUID();
  const scope = requestScope(req);
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  const start = performance.now();
  function record(aborted: boolean) {
    res.off('finish', finish);
    res.off('close', close);
    const status = aborted ? 0 : safeStatus(res.statusCode);
    const category = aborted ? 'connection_closed'
      : status === 401 || status === 403 ? 'access_denied' : res.locals.failureCategory;
    const durationMs = Math.round(performance.now() - start);
    console.info('[API]', JSON.stringify({ requestId, scope, method: safeMethod(req.method), status, category, durationMs }));
  }
  const finish = () => record(false);
  const close = () => record(!res.writableFinished);
  res.once('finish', finish);
  res.once('close', close);
  next();
};
