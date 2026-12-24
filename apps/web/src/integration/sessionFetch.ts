/**
 * What every call to the onEHR API passes through. It sends the session cookie,
 * and if the session ended meanwhile it lets the person sign in again and then
 * repeats the call. A form being filled in keeps its entries, and its saving
 * goes on where it stopped.
 */

/** Asks the person to sign in again. True: the same person is back, so the call may be repeated. */
type AskAgain = () => Promise<boolean>;
let askAgain: AskAgain | undefined;

/** Registers who asks. Returns how to stop asking. */
export function onSessionEnd(ask: AskAgain): () => void {
  askAgain = ask;
  return () => { if (askAgain === ask) askAgain = undefined; };
}

/** Only onEHR's own "please sign in", not a refusal that merely has the same number. */
async function sessionHasEnded(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const body = await response.clone().json().catch(() => null) as { authRequired?: unknown } | null;
  return body?.authRequired === true;
}

const aborted = (signal?: AbortSignal | null) => new Promise<boolean>((resolve) => {
  if (signal?.aborted) resolve(true);
  else signal?.addEventListener('abort', () => resolve(true), { once: true });
});

export function createSessionFetch(nativeFetch: typeof fetch, apiOrigin: string, pageOrigin: string): typeof fetch {
  return async (input, init) => {
    // Keep the credentials policy of callers that pass a Request object intact.
    if (input instanceof Request) return nativeFetch(input, init);
    const url = typeof input === 'string' ? input : input.toString();
    if (!url.startsWith('/api/') && new URL(url, pageOrigin).origin !== apiOrigin) return nativeFetch(input, init);
    const send = () => nativeFetch(input, init?.credentials === undefined ? { ...init, credentials: 'include' } : init);
    const response = await send();
    if (!askAgain || !(await sessionHasEnded(response))) return response;
    // The refused call changed nothing on the server, so sending it again is safe. A call
    // given up while waiting is sent too: fetch then reports that it was aborted.
    return await Promise.race([askAgain(), aborted(init?.signal)]) ? send() : response;
  };
}
