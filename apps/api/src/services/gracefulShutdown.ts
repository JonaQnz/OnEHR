import type { Server, ServerResponse } from 'node:http';
import { errorOrigin } from '../middleware/diagnostics';

/** How long running requests may still take. */
export const DRAIN_MS = 7_000;
/** How long each step of closing up may take afterwards. All together stays below the 10 seconds after which Docker kills the process. */
export const CLOSE_STEP_MS = 1_000;

/** Whether the work was done in time. */
async function within(work: Promise<unknown>, milliseconds: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), milliseconds); });
  try { return await Promise.race([work.then(() => true), late]); } finally { clearTimeout(timer); }
}

/**
 * Prepares the orderly end of a server and returns what starts it: no new
 * connections, running requests are answered until the time is up, and only
 * then `steps` close what those requests needed, one after the other.
 */
export function gracefulShutdown(server: Server, steps: ReadonlyArray<() => Promise<unknown>>, { drainMs = DRAIN_MS, stepMs = CLOSE_STEP_MS } = {}): () => Promise<void> {
  const running = new Set<ServerResponse>();
  let stopping: Promise<void> | undefined;
  let allAnswered = () => {};
  // Otherwise a browser or proxy would send its next request over the same connection.
  const lastOnItsConnection = (res: ServerResponse) => { if (!res.headersSent) res.setHeader('Connection', 'close'); };

  server.prependListener('request', (_req, res) => {
    running.add(res);
    if (stopping) lastOnItsConnection(res);
    res.once('close', () => { running.delete(res); if (!running.size) allAnswered(); });
  });

  async function stop(): Promise<void> {
    console.log('[API] stopping', JSON.stringify({ runningRequests: running.size }));
    server.close();
    server.closeIdleConnections();
    running.forEach(lastOnItsConnection);
    const answered = new Promise<void>((resolve) => { allAnswered = resolve; if (!running.size) resolve(); });
    if (!await within(answered, drainMs)) console.warn('[API] Time is up, requests are cut off', JSON.stringify({ runningRequests: running.size }));
    server.closeAllConnections();
    for (const step of steps) {
      try {
        if (!await within(step(), stepMs)) console.warn('[API] Closing up took too long');
      } catch (error) { console.warn('[API] Closing up failed', JSON.stringify(errorOrigin(error))); }
    }
  }
  return () => (stopping ??= stop());
}
