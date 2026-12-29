import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Login from '../pages/Login';

const accounts = [{ username: 'demo', displayName: 'Demo-Administration', admin: true }, { username: 'klinik', displayName: 'Demo-Klinik', admin: false }];
const calls: Array<{ url: string; body?: unknown }> = [];
const serve = (config: () => unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url).replace(/^.*\/api/, ''), body: init?.body });
  return String(url).endsWith('/auth/demo-login') ? Response.json({}, { status }) : Response.json(config());
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); calls.length = 0; window.history.replaceState(null, '', '/'); });

it('an ordinary server offers no sign-in without a password', async () => {
  serve(() => ({ providers: [] }));
  render(<Login mode="local" onAuthenticated={() => undefined} />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await act(async () => undefined);
  expect(screen.queryByLabelText('Demo-Anmeldung')).not.toBeInTheDocument();
});

it('the demo signs in with one click and stays on the page that was asked for', async () => {
  window.history.replaceState(null, '', '/patients/DEMO-001');
  serve(() => ({ providers: [], demo: { ready: true, done: 2, total: 2, accounts } }));
  const done = vi.fn();
  render(<Login mode="local" onAuthenticated={done} />);
  fireEvent.click(await screen.findByRole('button', { name: /Demo-Klinik/ }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(calls.at(-1)).toEqual({ url: '/auth/demo-login', body: '{"username":"klinik"}' });
  expect(window.location.pathname).toBe('/patients/DEMO-001');
  expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
});

it('waits for the demo data and then offers the accounts', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let done = 3;
  serve(() => ({ providers: [], demo: { ready: done === 28, done, total: 28, accounts } }));
  render(<Login mode="local" onAuthenticated={() => undefined} />);
  expect(await screen.findByText(/3 von 28 Dokumenten/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Demo-Administration/ })).not.toBeInTheDocument();
  done = 28;
  await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  expect(await screen.findByRole('button', { name: /Demo-Administration/ })).toBeEnabled();
});

it('says what to do when the sign-in fails', async () => {
  serve(() => ({ providers: [], demo: { ready: true, done: 1, total: 1, accounts } }), 404);
  const done = vi.fn();
  render(<Login mode="local" onAuthenticated={done} />);
  const button = await screen.findByRole('button', { name: /Demo-Administration/ });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('npm run demo:status');
  expect(done).not.toHaveBeenCalled();
  expect(button).toBeEnabled();
});
