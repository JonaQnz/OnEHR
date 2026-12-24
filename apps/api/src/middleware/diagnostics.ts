import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { isAxiosError } from 'axios';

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

/** Where an unexpected error came from. Never its message, which may carry clinical content. */
export function errorOrigin(error: unknown): { type?: string; errorCode?: string; at?: string; upstreamStatus?: number } {
  if (!(error instanceof Error)) return {};
  const { code } = error as { code?: unknown };
  // The folder in front of dist/ or src/ names the package, so a plugin's own fault is told apart from onEHR's.
  const at = error.stack?.split('\n').filter((line) => !line.includes('node_modules')).map((line) => /((?:[\w.-]+\/)?(?:dist|src)\/[\w./-]+:\d+):\d+\)?$/.exec(line)?.[1]).find(Boolean);
  return {
    type: error.name,
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? { errorCode: code } : {}),
    ...(isAxiosError(error) && error.response ? { upstreamStatus: safeStatus(error.response.status) } : {}),
    ...(at ? { at } : {}),
  };
}

/** Their messages quote what they were given: a line of a file, or the values of a query. */
const QUOTES_ITS_INPUT = ['SyntaxError', 'PrismaClientValidationError'];

/**
 * The same for an error while the server starts, with its message: nobody has
 * sent anything yet, so it holds no clinical content. It may hold an address
 * with a password in it, which is taken out.
 */
export function startupError(error: unknown): ReturnType<typeof errorOrigin> & { message?: string } {
  if (error instanceof Error && QUOTES_ITS_INPUT.includes(error.name)) return errorOrigin(error);
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  // Prisma puts the query first and the reason last.
  return { ...errorOrigin(error), message: text.replace(/(\/\/)[^/\s@]*@/g, '$1***@').slice(-400) };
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
