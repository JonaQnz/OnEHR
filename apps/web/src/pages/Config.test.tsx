import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Config from './Config';

const connection = { id: 'one', name: 'Testsystem', url: 'https://ehr.example', authPlugin: 'none' };
const initial = {
  ehrbaseConnections: [connection], activeEhrbaseConnectionId: 'one', userAuthMode: 'local',
  sessionLifetimeMinutes: 480, patientSyncIntervalSeconds: 60, autosaveDebounceMsDefault: 2500,
  patientCockpitFormParentId: 'old', scriptAiApiKey: '***',
};
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const button = (name: string) => screen.getByRole('button', { name });
async function setup(extra = {}, fail = false) {
  const posts: Record<string, unknown>[] = [];
  const config = { ...initial, ...extra };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/config') && init?.method === 'POST') {
      const changes = JSON.parse(String(init.body));
      posts.push(changes);
      return fail ? response({ error: 'Wert ungültig' }, 400) : response({ config: { ...config, ...changes } });
    }
    if (url.endsWith('/config')) return response(config);
    if (url.includes('/forms?')) return response([{ kind: 'composition', name: 'Cockpit', version: '2', id: 'copy', parent_id: 'line' }]);
    if (url.endsWith('/hub.json')) return response({ sources: [], submissionRepository: '' });
    if (url.endsWith('/check/template')) return response({ state: 'error', message: 'Fehlt (HTTP 403)' });
    if (url.endsWith('/check/terminology')) return response({ state: 'warning', message: 'Keine Kataloge' });
    if (url.endsWith('/plugins')) return response({ contributions: [{ pluginId: 'hapi-terminology', extensionPoint: 'settings', scope: 'global',
      key: 'hapi', propertySchema: { properties: { baseUrl: { title: 'HAPI-URL', type: 'string' } } } }] });
    return response({});
  }));
  render(<Config/>);
  await screen.findByRole('heading', { name: 'Übersicht' });
  return posts;
}
afterEach(() => vi.unstubAllGlobals());

describe('Systemeinstellungen', () => {
  it('uses the cockpit lineage and submits only the changed value from another panel', async () => {
    const posts = await setup();
    fireEvent.click(button('Patienten'));
    const select = screen.getByLabelText('Patienten-Cockpit');
    expect(select).toHaveValue('old');
    await screen.findByRole('option', { name: 'Cockpit · 2' });
    fireEvent.change(select, { target: { value: 'line' } });
    fireEvent.click(button('Sicherheit'));
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(button('System speichern'));
    await screen.findByText('Systemeinstellungen gespeichert.');
    expect(posts).toEqual([{ patientCockpitFormParentId: 'line' }]);
  });
  it('keeps unsaved values on rejection and exposes invalid hidden controls', async () => {
    const posts = await setup({}, true);
    fireEvent.click(button('Sicherheit'));
    const input = screen.getByLabelText(/Abmelden ohne Aktivität/);
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(button('Übersicht'));
    fireEvent.click(button('System speichern'));
    await screen.findByRole('alert');
    expect(input).toBeVisible();
    expect(posts).toHaveLength(0);
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Wert ungültig');
    expect(input).toHaveValue(20);
    fireEvent.click(button('Verwerfen'));
    expect(input).toHaveValue(480);
  });
  it('excludes injected profiles from the editable limit and exposes the FHIR mapping', async () => {
    const platform = { id: 'platform-keycloak', label: 'Plattform OAuth2', login: true, fhirPatient: true,
      fields: [{ key: 'keycloakRealm', label: 'Realm', required: true }] };
    await setup({ ehrbaseConnections: [connection, { ...connection, id: 'debug-ehrbase' }],
      connectionAuthMethods: [{ id: 'none', label: 'Keine', login: false, fhirPatient: false, fields: [] }, platform] });
    fireEvent.click(button('Verbindungen'));
    expect(button('System hinzufügen')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Authentifizierung'), { target: { value: 'platform-keycloak' } });
    expect(screen.getByLabelText('Realm')).toBeRequired();
    expect(await screen.findByText('FHIR-Dienst und Patientenanlage')).toBeVisible();
  });
  it('lets the mark as test system rest while the address is being changed', async () => {
    const posts = await setup({ ehrbaseConnections: [{ ...connection, systemPurpose: 'test' }] });
    fireEvent.click(button('Verbindungen'));
    const purpose = screen.getByLabelText(/Art des Systems/);
    expect(purpose).toHaveValue('test');
    const address = screen.getByLabelText('EHRbase REST-URL');
    fireEvent.change(address, { target: { value: 'https://other.example' } });
    expect(purpose).toBeDisabled();
    expect(purpose).toHaveValue('');
    fireEvent.change(address, { target: { value: connection.url } });
    expect(purpose).toHaveValue('test');
    fireEvent.change(purpose, { target: { value: 'production' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Systemeinstellungen gespeichert.');
    expect(posts).toEqual([{ ehrbaseConnections: [{ ...connection, systemPurpose: 'production' }] }]);
  });
  it('checks the list of mappings only where the sign-in method has one', async () => {
    const platform = { id: 'platform-keycloak', label: 'Plattform', login: true, fhirPatient: true, fields: [{ key: 'mappingBaseUrl', label: 'Mapping-Service-URL', type: 'url' }] };
    await setup({ connectionAuthMethods: [platform] });
    expect(screen.queryByText('FHIR-Mappings')).toBeNull();
    cleanup();
    await setup({ connectionAuthMethods: [platform], ehrbaseConnections: [{ ...connection, authPlugin: 'platform-keycloak' }] });
    expect(screen.getByText('FHIR-Mappings')).toBeVisible();
  });
  it('offers a sign-in method only while its plugin is on and flags a connection that still uses it', async () => {
    await setup({ ehrbaseConnections: [{ ...connection, authPlugin: 'platform-keycloak' }] });
    fireEvent.click(button('Verbindungen'));
    expect(screen.queryByRole('option', { name: 'Plattform OAuth2' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Unter „Plugins“ installieren oder einschalten');
  });
  it('checks the template of filled-in forms after a changed connection and offers it for download when it is missing', async () => {
    await setup();
    const checked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/check/template')).length;
    fireEvent.click(button('Sicherheit'));
    fireEvent.change(screen.getByLabelText(/Abmelden ohne Aktivität/), { target: { value: '60' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Systemeinstellungen gespeichert.');
    expect(checked()).toBe(0);
    fireEvent.click(button('Verbindungen'));
    expect(screen.queryByRole('link', { name: 'Template herunterladen (OPT)' })).toBeNull();
    fireEvent.change(screen.getByDisplayValue('https://ehr.example'), { target: { value: 'https://other.example' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Fehlt (HTTP 403)');
    expect(checked()).toBe(1);
    expect(screen.getByRole('link', { name: 'Template herunterladen (OPT)' })).toHaveAttribute('href', expect.stringMatching(/\/api\/config\/form-instance-template$/));
  });
  it('reports real check results and retains separate plugin changes across sections', async () => {
    await setup();
    fireEvent.click(within(screen.getByText('HAPI-Terminologie').closest('.cfg-probe') as HTMLElement).getByRole('button', { name: 'Prüfen' }));
    await screen.findByText('Keine Kataloge');
    fireEvent.click(button('Terminologien'));
    fireEvent.change(await screen.findByLabelText('HAPI-URL'), { target: { value: 'https://test.example' } });
    fireEvent.click(button('Plugins'));
    fireEvent.click(button('Terminologien'));
    expect(screen.getByLabelText('HAPI-URL')).toHaveValue('https://test.example');
    expect(button('System speichern')).toBeDisabled();
    await waitFor(() => expect(screen.getByText(/Ungespeichert/)).toBeVisible());
  });
  it('stores an explicit local hub override without publishing anything', async () => {
    const posts = await setup();
    fireEvent.click(button('Formular-Hub'));
    fireEvent.click(button('Eigene Konfiguration'));
    fireEvent.change(screen.getByLabelText(/GitHub-Ziel/), { target: { value: 'org/forms' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Systemeinstellungen gespeichert.');
    expect(posts).toEqual([{ hub: { sources: [], submissionRepository: 'org/forms' } }]);
  });

  it('keeps the plugin hub apart from the form hub', async () => {
    const posts = await setup({ pluginHub: { sources: [], submissionRepository: '' } });
    fireEvent.click(button('Plugin-Hub'));
    expect(screen.getByText(/Der lokale Plugin-Hub funktioniert ohne weitere Angaben/)).toBeInTheDocument();
    const target = screen.getAllByLabelText(/GitHub-Ziel/).at(-1)!;
    expect(target).toHaveValue('');
    fireEvent.change(target, { target: { value: 'org/plugins' } });
    fireEvent.click(button('System speichern'));
    await screen.findByText('Systemeinstellungen gespeichert.');
    expect(posts).toEqual([{ pluginHub: { sources: [], submissionRepository: 'org/plugins' } }]);
  });
  it('rebuilds the index of filled-in forms and shows how far it is', async () => {
    await setup();
    const runs = [
      { state: 'idle', read: 0, total: 0, unreadable: 0, forms: 12 },
      { state: 'running', read: 0, total: 0, unreadable: 0, forms: 12 }, { state: 'running', read: 25, total: 40, unreadable: 0, forms: 12 },
      { state: 'done', read: 40, total: 40, unreadable: 1, forms: 39 },
    ];
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method || 'GET'} ${url.split('/config/')[1]}`);
      return response(runs.length > 1 ? runs.shift() : runs[0]);
    }));
    fireEvent.click(button('Verbindungen'));
    const row = (await screen.findByText('12 Formulare bekannt')).closest('.cfg-probe') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Neu aufbauen' }));
    await screen.findByText('25 von 40 Formularen gelesen …');
    expect(within(row).getByRole('button')).toBeDisabled();
    await screen.findByText('Neu aufgebaut. 39 Formulare bekannt. 1 Formular ist unvollständig gespeichert und fehlt in der Liste.', undefined, { timeout: 4000 });
    expect(within(row).getByRole('button')).toBeEnabled();
    expect(calls.filter(call => call.startsWith('POST'))).toEqual(['POST form-instance-index/rebuild']);
  });
});

it.skipIf(!process.env.LAYOUT_BROWSER_TEST)('keeps all settings within phone and desktop widths', async () => {
  const { chromium } = await import('playwright');
  const { readFileSync } = await import('node:fs');
  const browser = await chromium.launch({ channel: process.env.LAYOUT_BROWSER_TEST === 'chrome' ? 'chrome' : undefined });
  try {
    await setup({ ehrbaseConnections: [{ ...connection, authPlugin: 'platform-keycloak' }] });
    const page = await browser.newPage();
    const css = ['src/index.css', 'src/pages/settings/settings.css'].map(path => readFileSync(path, 'utf8')).join('\n').replace(/@import[^;]*;/g, '');
    await page.route('**/*', route => route.abort());
    for (const name of ['Übersicht', 'Verbindungen', 'Patienten', 'Terminologien', 'Formular-Hub', 'Sicherheit']) {
      fireEvent.click(button(name));
      await page.setContent(`<style>${css}</style>${document.querySelector('.cfg')!.outerHTML}`);
      for (const width of [375, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(width);
        expect(await page.locator('.cfg-card h2').innerText()).toBe(name);
      }
    }
  } finally { await browser.close(); }
}, 30000);
