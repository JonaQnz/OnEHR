import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PatientDetail from './PatientDetail';
import { AuthStateContext, type AuthState } from '../../App';

// PatientDetail mounts CompositionRuntime for the Cockpit tab - mocking it
// records every form it was actually handed, so a test can tell a Cockpit
// mounted during the runtime-defaults request (or after it failed) apart from
// the one the setting really selects.
const mounted = vi.hoisted(() => [] as string[]);
vi.mock('../CompositionRuntime', () => ({
  default: ({ formId }: { formId?: string }) => {
    mounted.push(String(formId));
    return <div data-testid="cockpit-runtime">{formId}</div>;
  },
}));

// PatientDetail reads useAuth() - App.tsx's useAuth() throws outside a real
// <AuthGate>, so every render needs this provider (same shape as
// CompositionRuntime.test.tsx).
const mockAuthState: AuthState = { loading: false, authenticated: true, mode: 'local', user: { id: 'test-user', displayName: 'Test User', authSource: 'local' }, roles: ['USER'], permissions: ['form.execute'], reload: async () => {} };

const COMPOSITION = { extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [] } } };
const form = (id: string, parent_id: string, name: string) => ({ id, parent_id, name, version: '1', status: 'published', createdAt: '2026-01-01T00:00:00.000Z', canonical_json: COMPOSITION });
const LEGACY = form('legacy-1', 'line-a', 'Klinisches Cockpit');
const LINE_B = form('cockpit-b-1', 'line-b', 'Cockpit B');
const PATIENT = { id: 'pat-1', patientId: 'P-1', firstName: 'Erika', lastName: 'Muster', ehrId: 'ehr-1', createdAt: '2026-01-01T00:00:00.000Z' };

interface Deferred {
  promise: Promise<Response>;
  resolve: (value: Response) => void;
}

function deferred(): Deferred {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as Response;
}

// GET /config/runtime-defaults is deliberately deferred: while it runs the
// Cockpit setting is "not loaded yet", which is exactly the state the fix has
// to treat differently from "loaded and empty".
function stubBackend(config: Deferred): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/config/runtime-defaults')) return config.promise;
    if (url.endsWith('/patients/pat-1')) return jsonResponse(PATIENT);
    if (url.endsWith('/forms')) return jsonResponse([LEGACY, LINE_B]);
    if (url.includes('/form-sessions') || url.includes('/composition-sessions') || url.endsWith('/compositions')) return jsonResponse([]);
    return jsonResponse({});
  }));
}

function renderPage(): void {
  render(
    <AuthStateContext.Provider value={mockAuthState}>
      <MemoryRouter initialEntries={['/patients/pat-1']}>
        <Routes>
          <Route path="/patients/:id" element={<PatientDetail />} />
        </Routes>
      </MemoryRouter>
    </AuthStateContext.Provider>,
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function resolveSetting(config: Deferred, response: Response): Promise<void> {
  await act(async () => {
    config.resolve(response);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  mounted.length = 0;
});

describe('PatientDetail cockpit gating on runtime-defaults', () => {
  it('a: mounts no Cockpit while the runtime-defaults request is still pending', async () => {
    const config = deferred();
    stubBackend(config);
    renderPage();

    await screen.findByRole('tab', { name: 'Formulare und Dokumente' });
    await flush();

    expect(screen.queryByRole('tab', { name: 'Klinisches Cockpit' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('cockpit-runtime')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Formulare und Dokumente' })).toHaveAttribute('aria-selected', 'true');
    expect(mounted).toEqual([]);
  });

  it('b: mounts only the form of the configured line once loaded', async () => {
    const config = deferred();
    stubBackend(config);
    renderPage();

    await screen.findByRole('tab', { name: 'Formulare und Dokumente' });
    await flush();
    await resolveSetting(config, jsonResponse({ patientCockpitFormParentId: 'line-b' }));

    expect(await screen.findByTestId('cockpit-runtime')).toHaveTextContent('cockpit-b-1');
    expect(screen.getByRole('tab', { name: 'Klinisches Cockpit' })).toHaveAttribute('aria-selected', 'true');
    expect(mounted).not.toContain('legacy-1');
  });

  it('c: falls back to the documents tab when the configured line has no form', async () => {
    const config = deferred();
    stubBackend(config);
    renderPage();

    await screen.findByRole('tab', { name: 'Formulare und Dokumente' });
    await flush();
    await resolveSetting(config, jsonResponse({ patientCockpitFormParentId: 'line-x' }));

    expect(screen.queryByRole('tab', { name: 'Klinisches Cockpit' })).not.toBeInTheDocument();
    expect(mounted).toEqual([]);
    expect(screen.getByRole('tab', { name: 'Formulare und Dokumente' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).not.toBeEmptyDOMElement();
  });

  it('d: an empty setting keeps the legacy name match', async () => {
    const config = deferred();
    stubBackend(config);
    renderPage();

    await screen.findByRole('tab', { name: 'Formulare und Dokumente' });
    await flush();
    await resolveSetting(config, jsonResponse({ patientCockpitFormParentId: '' }));

    expect(await screen.findByTestId('cockpit-runtime')).toHaveTextContent('legacy-1');
  });

  it('e: stays on the documents tab when runtime-defaults fails', async () => {
    const config = deferred();
    stubBackend(config);
    renderPage();

    await screen.findByRole('tab', { name: 'Formulare und Dokumente' });
    await flush();
    await resolveSetting(config, { ok: false, status: 500, json: async () => ({}) } as Response);

    expect(screen.queryByRole('tab', { name: 'Klinisches Cockpit' })).not.toBeInTheDocument();
    expect(mounted).toEqual([]);
    expect(screen.getByRole('tab', { name: 'Formulare und Dokumente' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).not.toBeEmptyDOMElement();
  });
});

it('distinguishes a new composition from resuming the selected patient draft', async () => {
  const config = deferred();
  stubBackend(config);
  const previous = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).includes('/composition-sessions?')) return jsonResponse([{
      id: 'chosen', compositionFormId: LINE_B.id, compositionVersion: '1', mode: 'create',
      patientId: PATIENT.patientId, ehrId: PATIENT.ehrId, status: 'draft',
      progress: { total: 1, started: 1, ready: 0, submitted: 0 }, updatedAt: PATIENT.createdAt,
    }]);
    return previous(input, init);
  });
  renderPage();
  fireEvent.click(await screen.findByText('Cockpit B'));
  expect(screen.getByText('Fortsetzen').closest('a')?.search).toContain('sessionId=chosen');
  fireEvent.click(screen.getByText('Neues Formular'));
  const link = screen.getAllByText('Cockpit B').map(item => item.closest('a')).find(Boolean);
  expect(link?.search).toContain('forceNew=true');
});

it('embeds the published host for a KIS action and keeps it mounted while switching tabs', async () => {
  const config = deferred();
  stubBackend(config);
  const previous = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).endsWith('/forms')) return jsonResponse([
      { ...LINE_B, canonical_json: { extensions: { 'watehr.composition': {
        schemaVersion: '1.0', pages: [{ id: 'one', title: 'Labor', blocks: [
          { type: 'form', id: 'lab', formId: 'section', title: 'Auftrag' },
        ] }],
      } } } },
      { ...form('section', 'section', 'Formularteil'), canonical_json: { sourceTemplates: [{ id: 'test_ServiceRequest.v1.1.1' }] } },
    ]);
    return previous(input, init);
  });
  renderPage();
  fireEvent.click(await screen.findByRole('tab', { name: 'KIS-Arbeitsplatz' }));
  fireEvent.click(await screen.findByText('Cockpit B öffnen'));
  const host = await screen.findByTestId('cockpit-runtime');
  expect(host).toHaveTextContent(LINE_B.id);
  fireEvent.click(screen.getByRole('tab', { name: 'Formulare und Dokumente' }));
  expect(host).not.toBeVisible();
  fireEvent.click(screen.getByRole('tab', { name: 'KIS-Arbeitsplatz' }));
  expect(host).toBeVisible();
  expect(mounted).not.toContain('section');
});

it.each(['ServiceRequest.v2.0.0', 'clinic_ServiceRequest.v1', 'onehr_ServiceRequest.v1.1.1'])('finds the form of a shortcut by the name of its template (%s)', async templateId => {
  stubBackend(deferred());
  const previous = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/forms') ? jsonResponse([
    { ...LINE_B, canonical_json: { extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{ id: 'one', title: 'Labor', blocks: [
      { type: 'form', id: 'lab', formId: 'section', title: 'Auftrag' }] }] } } } },
    { ...form('section', 'section', 'Formularteil'), canonical_json: { sourceTemplates: [{ id: templateId }] } },
  ]) : previous(input, init));
  renderPage();
  fireEvent.click(await screen.findByRole('tab', { name: 'KIS-Arbeitsplatz' }));
  expect(await screen.findByText('Cockpit B öffnen')).toBeInTheDocument();
});

it('groups only attached sessions, keeping independent drafts and repeated sections distinct', async () => {
  stubBackend(deferred());
  const previous = vi.mocked(fetch).getMockImplementation()!;
  const rows = ['one', 'two', 'three', 'separate'].map(id => ({
    id, patientId: PATIENT.patientId, patientNamespace: 'clinic-a', formId: 'vitals', formVersion: '1', status: 'in_progress',
    updatedAt: id === 'two' ? '2026-03-01T00:00:00Z' : '2026-02-01T00:00:00Z',
  }));
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/patients/pat-1')) return jsonResponse({ ...PATIENT, patientNamespace: 'clinic-a' });
    if (url.endsWith('/forms')) return jsonResponse([LINE_B, form('vitals', 'line-v', 'Vitalwerte')]);
    if (url.includes('/form-sessions?')) return jsonResponse(rows);
    if (url.includes('/composition-sessions?')) return jsonResponse([{
      id: 'chosen', compositionFormId: LINE_B.id, compositionVersion: '1', mode: 'create',
      patientId: PATIENT.patientId, patientNamespace: 'clinic-a', ehrId: PATIENT.ehrId, status: 'draft', updatedAt: PATIENT.createdAt,
      children: rows.slice(0, 3).map((row, i) => ({
        sessionId: row.id, blockId: i ? 'repeat' : 'primary', formId: row.formId, instanceIndex: i || undefined,
      })),
    }]);
    return previous(input, init);
  });
  renderPage();
  await screen.findByText('2 Dokumente');
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getAllByRole('article')[0]).toHaveTextContent('Cockpit B');
  expect(screen.getAllByText('Vitalwerte')).toHaveLength(1);
  fireEvent.click(screen.getByText('Cockpit B'));
  expect(screen.getByRole('list', { name: 'Formularteile' })).toHaveTextContent('Vitalwerte #2');
  const links = screen.getAllByRole('link', { name: 'Weiter bearbeiten' });
  expect(links).toHaveLength(3);
  const target = new URL((links[2] as HTMLAnchorElement).href);
  const requests = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.includes('-sessions?'));
  expect(requests).toHaveLength(2);
  expect(requests.every(url => url.includes('patientNamespace=clinic-a'))).toBe(true);
  expect(target.searchParams.get('patientNamespace')).toBe('clinic-a');
  expect(target.pathname).toBe('/compositions/' + LINE_B.id);
  expect(target.searchParams.get('sessionId')).toBe('chosen');
  expect(target.searchParams.get('blockId')).toBe('repeat');
  expect(target.searchParams.get('childSessionId')).toBe('three');
  expect(target.searchParams.has('forceNew')).toBe(false);
});

it('opens the record without EHRbase, and never calls an unread archive empty', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/compositions')) return { ok: false, status: 503, json: async () => ({ error: 'Ein angebundenes System ist gerade nicht erreichbar.' }) } as Response;
    if (url.endsWith('/patients/pat-1')) return jsonResponse(PATIENT);
    if (url.endsWith('/forms') || url.includes('-sessions')) return jsonResponse([]);
    return jsonResponse({});
  }));
  renderPage();
  expect(await screen.findByRole('heading', { name: /Erika Muster/ })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Dokumente aus EHRbase fehlen gerade');
  fireEvent.click(screen.getByRole('tab', { name: 'Klinische Compositions' }));
  expect(screen.getByRole('tabpanel')).toHaveTextContent('Nicht geladen');
  expect(screen.queryByText('Keine Compositions vorhanden.')).toBeNull();
});
