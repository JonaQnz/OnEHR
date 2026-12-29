import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthStateContext, NotFound, type AuthState } from '../App';
import PluginSettingsHost from '../components/PluginSettingsHost';
import Login from './Login';
import UsersAdmin from './UsersAdmin';

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
afterEach(() => vi.unstubAllGlobals());

it('says why a sign-in failed: wrong password, blocked, service down, no server', async () => {
  const done = vi.fn();
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValueOnce(reply(200, { providers: [] })); // which other ways to sign in there are
  render(<Login mode="platform" onAuthenticated={done} />);
  type('Benutzername', 'anna'); type('Passwort', 'x');
  for (const [answer, text] of [
    [reply(401, { error: 'Benutzername oder Passwort ist falsch.' }), /ist falsch/],
    [reply(429, { error: 'Zu viele fehlgeschlagene Anmeldungen.' }), /Zu viele/],
    [reply(503, { error: 'Der Anmeldedienst antwortet nicht.' }), /antwortet nicht/],
    [reply(502, null), /gerade nicht möglich/],
    [new TypeError('Failed to fetch'), /Server ist nicht erreichbar/],
  ] as const) {
    if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer); else fetchMock.mockResolvedValueOnce(answer);
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
  }
  expect(done).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(reply(200, {}));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Anmelden' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
});

const auth = (mode: 'local' | 'platform'): AuthState => ({ loading: false, authenticated: true, mode, user: { id: 'me', displayName: 'Ich', authSource: 'local' }, roles: ['ADMIN'], permissions: ['user.manage'], reload: async () => undefined }) as AuthState;
const usersPage = (mode: 'local' | 'platform') => render(<AuthStateContext.Provider value={auth(mode)}><UsersAdmin /></AuthStateContext.Provider>);

it('manages accounts, and a new password is typed hidden, never into a browser prompt', async () => {
  const sent: Array<[string, string, unknown]> = [];
  const prompt = vi.fn(); vi.stubGlobal('prompt', prompt);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.method && init.method !== 'GET') sent.push([init.method, url.split('/admin/users')[1]!, init.body ? JSON.parse(String(init.body)) : undefined]);
    if (url.endsWith('/deactivate')) return reply(409, { error: 'Der letzte aktive Administrator lässt sich nicht sperren.' });
    if (url.endsWith('/reset-password')) return reply(204, undefined);
    return reply(200, { users: [{ id: 'u1', username: 'anna', displayName: 'Anna', status: 'active', roles: ['USER'] }] });
  }));
  usersPage('local');
  const anna = within(await screen.findByRole('region', { name: 'Anna' }));
  fireEvent.click(anna.getByRole('button', { name: 'Passwort ändern' }));
  const field = anna.getByLabelText(/Neues Passwort/);
  expect(field).toHaveAttribute('type', 'password');
  fireEvent.change(field, { target: { value: 'ein-langes-kennwort' } });
  fireEvent.click(anna.getByRole('button', { name: 'Speichern' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Neues Passwort für Anna gespeichert.');
  expect(anna.queryByLabelText(/Neues Passwort/)).toBeNull();
  fireEvent.click(anna.getByRole('button', { name: 'Sperren' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('letzte aktive Administrator');
  expect(sent).toEqual([['POST', '/u1/reset-password', { password: 'ein-langes-kennwort' }], ['POST', '/u1/deactivate', undefined]]);
  expect(prompt).not.toHaveBeenCalled();
});

it('leaves accounts, passwords and roles to the platform where people sign in through it', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => reply(200, { users: [{ id: 'u1', displayName: 'Anna', status: 'active', roles: ['ADMIN'] }] })));
  usersPage('platform');
  const anna = within(await screen.findByRole('region', { name: 'Anna' }));
  expect(anna.getByText(/über die Plattform · Administrator/)).toBeInTheDocument();
  expect(anna.getAllByRole('button').map((button) => button.textContent)).toEqual(['Überall abmelden', 'Sperren']);
  expect(screen.queryByText('Benutzer anlegen')).toBeNull();
});

it('says what an empty secret means, and typing over a stored one replaces it', async () => {
  const contribution = { key: 'k', pluginId: 'p', extensionPoint: 'settings', scope: 'global', label: 'P', secretKeys: ['kept', 'none'], propertySchema: { type: 'object', properties: { kept: { type: 'string', title: 'Schlüssel' }, none: { type: 'string', title: 'Kennwort' } } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/settings/') ? reply(200, { settings: { kept: '***', none: '' }, contribution }) : reply(200, { contributions: [contribution] }))));
  render(<MemoryRouter><PluginSettingsHost pluginId="p" /></MemoryRouter>);
  const kept = await screen.findByLabelText(/^Schlüssel/) as HTMLInputElement;
  expect(screen.getByText(/zum Entfernen leeren/)).toBeInTheDocument();
  expect(screen.getByLabelText(/^Kennwort/)).toHaveAttribute('placeholder', 'Nicht hinterlegt');
  expect(screen.queryByPlaceholderText(/Leer lassen/)).toBeNull();
  kept.focus(); fireEvent.focus(kept);
  expect([kept.selectionStart, kept.selectionEnd]).toEqual([0, 3]);
});

it('an unknown address shows a page with a way back', () => {
  render(<MemoryRouter><NotFound /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Diese Seite gibt es nicht' })).toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/');
});
