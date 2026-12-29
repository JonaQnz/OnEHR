import { afterEach, expect, it, vi } from 'vitest';
import { createSessionFetch, onSessionEnd } from './sessionFetch';

const API = 'https://api.example';
const PAGE = 'https://web.example';
const ended = () => new Response(JSON.stringify({ error: 'Authentication required', authRequired: true }), { status: 401 });
const saved = () => new Response('{"saved":true}', { status: 200 });
const setUp = (...answers: Response[]) => {
  const native = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return answers.shift() ?? saved();
  });
  return { native, call: createSessionFetch(native as unknown as typeof fetch, API, PAGE) };
};
let stop = () => {};
afterEach(() => { stop(); stop = () => {}; });

it('sends the session cookie to onEHR only', async () => {
  const { native, call } = setUp();
  await call(`${API}/api/forms`); await call('/api/forms', { method: 'PUT' }); await call(`${API}/api/x`, { credentials: 'omit' }); await call('https://other.example/api/forms');
  expect(native.mock.calls.map(([, init]) => init?.credentials)).toEqual(['include', 'include', 'omit', undefined]);
});

it('repeats a call unchanged once the same person signed in again', async () => {
  const { native, call } = setUp(ended());
  let signedIn!: (same: boolean) => void;
  stop = onSessionEnd(() => new Promise((resolve) => { signedIn = resolve; }));
  const init = { method: 'PATCH', body: '{"pain":7}' };
  const answer = call(`${API}/api/form-sessions/1`, init);
  await vi.waitFor(() => expect(signedIn).toBeTypeOf('function'));
  expect(native).toHaveBeenCalledOnce();
  signedIn(true);
  expect((await answer).status).toBe(200);
  expect(native.mock.calls[1]).toEqual(native.mock.calls[0]);
  expect(native.mock.calls[1][1]).toMatchObject(init);
});

it('sends nothing for someone else, and never asks twice for one call', async () => {
  const other = setUp(ended());
  stop = onSessionEnd(async () => false);
  const refused = await other.call(`${API}/api/x`);
  expect(refused.status).toBe(401);
  expect(await refused.json()).toMatchObject({ authRequired: true });
  expect(other.native).toHaveBeenCalledOnce();
  stop();
  const ask = vi.fn(async () => true);
  stop = onSessionEnd(ask);
  const again = setUp(ended(), ended());
  expect((await again.call(`${API}/api/x`)).status).toBe(401);
  expect(ask).toHaveBeenCalledOnce();
});

it('leaves other refusals alone, such as a wrong password or a page without sign-in', async () => {
  const ask = vi.fn(async () => true);
  stop = onSessionEnd(ask);
  const wrong = setUp(new Response('{"error":"Benutzername oder Passwort ist falsch."}', { status: 401 }), new Response('no json', { status: 401 }), new Response('{"authRequired":true}', { status: 403 }));
  for (const status of [401, 401, 403]) expect((await wrong.call(`${API}/api/auth/login`)).status).toBe(status);
  expect(ask).not.toHaveBeenCalled();
  stop();
  expect((await setUp(ended()).call(`${API}/api/guest/x`)).status).toBe(401);
});

it('ends a call that was given up while the person signs in', async () => {
  const { call } = setUp(ended());
  const ask = vi.fn(() => new Promise<boolean>(() => {}));
  stop = onSessionEnd(ask);
  const control = new AbortController();
  const answer = call(`${API}/api/x`, { signal: control.signal });
  await vi.waitFor(() => expect(ask).toHaveBeenCalled());
  control.abort();
  await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
});
