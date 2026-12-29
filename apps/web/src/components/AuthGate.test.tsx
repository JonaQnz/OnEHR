import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSessionFetch } from '../integration/sessionFetch';
import { API_ORIGIN } from '../integration/apiBaseUrl';
import AuthGate from './AuthGate';
import { useAuth } from './authState';

type Person = { id: string; displayName: string } | null;
let session: Person; let loginAs: Person; let reachable: boolean; let saves: string[];
// jsdom has the element but not what opens it.
HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  session = { id: 'anna', displayName: 'Anna' }; loginAs = session; reachable = true; saves = [];
  const server = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!reachable) throw new TypeError('Failed to fetch');
    const path = String(input).replace(/^.*\/api/, '');
    if (path === '/auth/me') return json(200, session ? { authenticated: true, mode: 'local', user: session, roles: [], permissions: [] } : { authenticated: false, mode: 'local' });
    if (path === '/auth/config') return json(200, { providers: [] });
    if (path === '/auth/login') { if (!loginAs) return json(401, { error: 'Benutzername oder Passwort ist falsch.' }); session = loginAs; return json(200, {}); }
    if (path === '/auth/logout') { session = null; return json(200, {}); }
    if (!session) return json(401, { error: 'Authentication required', authRequired: true });
    saves.push(`${session.id}: ${init?.body}`);
    return json(200, {});
  };
  vi.stubGlobal('fetch', createSessionFetch(server as typeof fetch, API_ORIGIN, window.location.origin));
});
afterEach(() => vi.unstubAllGlobals());

function Page() {
  const auth = useAuth();
  const save = async () => { const text = (document.getElementById('pain') as HTMLInputElement).value; await fetch(`${API_ORIGIN}/api/save`, { method: 'PUT', body: text }); };
  return <div data-testid="page">
    <p>Angemeldet: {auth.user?.displayName}</p>
    <label>Schmerz<input id="pain" defaultValue="" /></label>
    <button onClick={() => void save()}>Speichern</button>
    <button onClick={async () => { await fetch(`${API_ORIGIN}/api/auth/logout`, { method: 'POST' }).catch(() => undefined); await auth.reload(); }}>Abmelden</button>
  </div>;
}
const pain = () => screen.getByLabelText('Schmerz') as HTMLInputElement;
const open = async () => { render(<AuthGate><Page /></AuthGate>); await screen.findByText('Angemeldet: Anna'); };
const again = () => screen.findByRole('dialog', { name: 'Erneut anmelden' });
const signIn = (dialog: HTMLElement) => {
  fireEvent.change(within(dialog).getByLabelText('Benutzername'), { target: { value: 'x' } });
  fireEvent.change(within(dialog).getByLabelText('Passwort'), { target: { value: 'y' } });
  fireEvent.submit(within(dialog).getByLabelText('Passwort').closest('form')!);
};
const loseSession = async () => { fireEvent.change(pain(), { target: { value: '7' } }); session = null; fireEvent.click(screen.getByText('Speichern')); return again(); };

it('asks for the password on top of the page, keeps what was entered and then saves it', async () => {
  await open();
  document.title = 'Max Muster · OnEHR';
  const dialog = await loseSession();
  expect(dialog).toHaveTextContent('Melden Sie sich als Anna an');
  expect(document.title).toBe('Anmelden · OnEHR');
  expect(pain().value).toBe('7');
  loginAs = null; signIn(dialog);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(/ist falsch/);
  expect(saves).toEqual([]);
  loginAs = { id: 'anna', displayName: 'Anna' };
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Anmelden' })).toBeEnabled());
  signIn(dialog);
  await waitFor(() => expect(saves).toEqual(['anna: 7']));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(pain().value).toBe('7');
  expect(document.title).toBe('Max Muster · OnEHR');
});

it('starts afresh for someone else and saves nothing of the first person', async () => {
  await open();
  const dialog = await loseSession();
  loginAs = { id: 'ben', displayName: 'Ben' };
  signIn(dialog);
  await screen.findByText('Angemeldet: Ben');
  expect(pain().value).toBe('');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(saves).toEqual([]);
});

it('cannot be closed without signing in', async () => {
  await open();
  const dialog = await loseSession();
  const cancel = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(cancel);
  expect(cancel.defaultPrevented).toBe(true);
});

it('shows the plain sign-in page after signing out', async () => {
  await open();
  fireEvent.click(screen.getByText('Abmelden'));
  expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument();
  expect(screen.queryByTestId('page')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('says that the server does not answer instead of asking for a password', async () => {
  reachable = false;
  render(<AuthGate><Page /></AuthGate>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Der Server ist nicht erreichbar');
  expect(screen.queryByLabelText('Passwort')).toBeNull();
  reachable = true;
  fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
  await screen.findByText('Angemeldet: Anna');
  reachable = false;
  fireEvent.click(screen.getByText('Abmelden'));
  await screen.findByRole('alert');
  expect(screen.queryByTestId('page')).toBeNull();
});
