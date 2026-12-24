import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Login from './Login';

afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('offers other ways to sign in and brings people back to the open page', async () => {
  window.history.replaceState(null, '', '/patients/7?tab=a&sso=not-allowed');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ providers: [{ id: 'oidc', label: 'Klinikkonto', url: 'https://onehr.example/api/auth/sso/oidc/start' }] })));
  render(<Login mode="local" onAuthenticated={() => undefined} />);
  expect(screen.getByRole('alert')).toHaveTextContent('nicht freigeschaltet');
  expect(window.location.search).toBe('?tab=a');
  expect(await screen.findByRole('link', { name: 'Klinikkonto' })).toHaveAttribute('href', 'https://onehr.example/api/auth/sso/oidc/start?returnTo=%2Fpatients%2F7%3Ftab%3Da');
});

it('works with name and password alone, also when nothing answers', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('away'); }));
  render(<Login mode="local" onAuthenticated={() => undefined} />);
  expect(await screen.findByLabelText('Passwort')).toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('on top of a page it opens the other service in a new tab and goes on once the person is back', async () => {
  let signedIn = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(String(url).endsWith('/auth/me')
    ? { authenticated: signedIn } : { providers: [{ id: 'oidc', label: 'Klinikkonto', url: 'https://onehr.example/start' }] })));
  const done = vi.fn();
  render(<Login mode="local" title="Bitte erneut anmelden" onAuthenticated={done} />);
  const link = await screen.findByRole('link', { name: 'Klinikkonto' });
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('href', 'https://onehr.example/start?returnTo=%2F');
  link.addEventListener('click', (event) => event.preventDefault()); // jsdom cannot open tabs
  fireEvent.click(link);
  fireEvent.focus(window); // back too early
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(done).not.toHaveBeenCalled();
  signedIn = true;
  await waitFor(() => { fireEvent.focus(window); expect(done).toHaveBeenCalledOnce(); });
});
