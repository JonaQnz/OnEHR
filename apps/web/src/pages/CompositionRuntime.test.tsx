import { setDebugMode } from '../hooks/useDebugMode';
import { stubFormWorker } from './formWorker.test-helper';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, within, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import CompositionRuntime from './CompositionRuntime';
import CompositionRuntimeRoute from './CompositionRuntimeRoute';
import { AuthStateContext, type AuthState } from '../App';
import { activateCompositionDataCacheScope, clearCompositionDataCache, compositionSessionScope, loadCachedBlockData, saveCachedBlockData } from '../integration/compositionDataCache';

// CompositionRuntime reads useAuth() (to scope its client-side data cache
// per user) - App.tsx's useAuth() throws "Auth state unavailable" outside
// a real <AuthGate>, so every render below needs this mock provider.
const mockAuthState: AuthState = { loading: false, authenticated: true, mode: 'local', user: { id: 'test-user', displayName: 'Test User', authSource: 'local' }, roles: ['USER'], permissions: ['form.execute'], reload: async () => {} };
function renderWithAuth(ui: React.ReactElement) {
  return render(<AuthStateContext.Provider value={mockAuthState}>{ui}</AuthStateContext.Provider>);
}

// Covers the component-only refactor: CompositionRuntime takes every bit of
// context as props (formId/initial*/embedded/returnUrl/forceNew) and reads
// the router nowhere - the standalone /compositions/:id route goes through
// CompositionRuntimeRoute, which owns useParams/useSearchParams, while an
// embedding host (PatientDetail) mounts CompositionRuntime directly. Both
// paths have to keep working.

const FORM_ID = 'cockpit-1';

function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as Response;
}

function stubBackend() {
  const composition = {
    id: FORM_ID,
    name: 'Klinisches Cockpit',
    canonical_json: {
      extensions: {
        'watehr.composition': {
          schemaVersion: '1.0',
          pages: [{ id: 'page-1', title: 'Übersicht', blocks: [] }],
        },
      },
    },
  };
  const session = {
    id: 'session-1',
    patientId: 'p1',
    mode: 'create',
    status: 'draft',
    childSessions: {},
    children: [],
    progress: { total: 0, started: 0, ready: 0, submitted: 0 },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(`/forms/${FORM_ID}`)) return jsonResponse(composition);
    if (url.endsWith('/patients')) return jsonResponse([]);
    if (url.endsWith('/composition-sessions') && init?.method === 'POST') return jsonResponse(session);
    if (url.includes(`/composition-sessions/${session.id}`)) return jsonResponse(session);
    return jsonResponse({});
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CompositionRuntime embedding', () => {
  it('embedded: hides its own back-link and outer chrome, and formId overrides the route id', async () => {
    stubBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={['/patients/some-other-id']}>
        <Routes>
          {/* Route param "id" deliberately does NOT match FORM_ID - proves
              the formId prop, not useParams(), wins when both are present. */}
          <Route
            path="/patients/:id"
            element={<CompositionRuntime formId={FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Klinisches Cockpit')).toBeInTheDocument());
    expect(screen.queryByText('Zurück zur Patientenakte')).not.toBeInTheDocument();
    expect(screen.queryByText('Alle finalisieren')).toBeNull();
    expect(screen.queryByText('Alle prüfen')).toBeNull();
  });

  it('standalone route: shows its own back-link when not embedded', async () => {
    stubBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${FORM_ID}?patientId=p1&ehrId=ehr1`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Klinisches Cockpit')).toBeInTheDocument());
    expect(screen.getByText('Zurück zur Patientenakte')).toBeInTheDocument();
  });

  it('technical details need both the administrator permission and the debug mode', async () => {
    const show = async (permissions: string[], debug: boolean) => {
      stubBackend();
      setDebugMode(debug);
      const view = render(
        <AuthStateContext.Provider value={{ ...mockAuthState, permissions }}>
          <MemoryRouter initialEntries={[`/compositions/${FORM_ID}?patientId=p1&ehrId=ehr1`]}>
            <Routes><Route path="/compositions/:id" element={<CompositionRuntimeRoute />} /></Routes>
          </MemoryRouter>
        </AuthStateContext.Provider>,
      );
      await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/composition-sessions') && init?.method === 'POST')).toBe(true));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      const shown = screen.queryByText('Technische Details') !== null;
      view.unmount();
      return shown;
    };
    expect(await show(['form.execute'], true)).toBe(false);
    expect(await show(['form.execute', 'system.configure'], false)).toBe(false);
    expect(await show(['form.execute', 'system.configure'], true)).toBe(true);
    setDebugMode(false);
  });
});

// The standalone /compositions/:id route now reads the URL in
// CompositionRuntimeRoute and hands everything to CompositionRuntime as
// props - routed launches must keep working (query mode, returnUrl, patient
// context), while an embedding host's own route/query string must not leak
// into the runtime.
describe('CompositionRuntimeRoute routing', () => {
  const ROUTE_FORM_ID = 'routed-1';

  function stubRoutedBackend() {
    const postBodies: Array<{ patientId?: string; mode?: string; forceNew?: boolean }> = [];
    const composition = {
      id: ROUTE_FORM_ID,
      name: 'Routentest',
      canonical_json: {
        extensions: {
          'watehr.composition': {
            schemaVersion: '1.0',
            pages: [{ id: 'page-1', title: 'Übersicht', blocks: [] }],
          },
        },
      },
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/forms/${ROUTE_FORM_ID}`)) return jsonResponse(composition);
      if (url.endsWith('/patients')) return jsonResponse([
        { patientId: 'p1', ehrId: 'other', firstName: 'Andere', lastName: 'Person' },
        { patientId: 'p1', ehrId: 'ehr1', firstName: 'Greta', lastName: 'Musterfall' },
      ]);
      if (url.endsWith('/composition-sessions') && init?.method === 'POST') {
        const body = JSON.parse((init.body as string) || '{}');
        postBodies.push(body);
        return jsonResponse({ id: 'routed-session-1', patientId: body.patientId ?? 'p1', mode: body.mode, status: 'draft', childSessions: {}, children: [], progress: { total: 0, started: 0, ready: 0, submitted: 0 } });
      }
      if (url.includes('/composition-sessions/')) return jsonResponse({ id: 'routed-session-1', patientId: 'p1', mode: 'create', status: 'draft', childSessions: {}, children: [], progress: { total: 0, started: 0, ready: 0, submitted: 0 } });
      return jsonResponse({});
    }));
    return postBodies;
  }

  it('routed: query mode=view, returnUrl and patient context reach the runtime', async () => {
    const postBodies = stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p1&ehrId=ehr1&mode=view&returnUrl=/patients/x`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Routentest')).toBeInTheDocument());
    await waitFor(() => expect(postBodies.length).toBeGreaterThan(0));
    expect(await screen.findByText('Greta Musterfall · p1')).toBeInTheDocument();
    expect(postBodies[0].mode).toBe('view');
    expect(postBodies[0].patientId).toBe('p1');
    expect(screen.getByText('Zurück zur Patientenakte').closest('a')).toHaveAttribute('href', '/patients/x');
  });

  it('opens the selected draft instead of creating or choosing another session', async () => {
    const postBodies = stubRoutedBackend();
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/composition-sessions/selected')) {
        return jsonResponse({
          id: 'selected', compositionFormId: ROUTE_FORM_ID, mode: 'create', patientId: 'p1', ehrId: 'ehr1',
          children: [], childSessions: {}, progress: { total: 1, started: 1, submitted: 0, ready: 0 },
        });
      }
      return previous(input, init);
    });
    renderWithAuth(<MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?sessionId=selected&patientId=p1&ehrId=ehr1`]}>
      <Routes><Route path="/compositions/:id" element={<CompositionRuntimeRoute />} /></Routes>
    </MemoryRouter>);
    await screen.findByText('Alle prüfen');
    expect(postBodies).toEqual([]);
  });

  it('routed: returnUrl //evil is rejected', async () => {
    stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p1&ehrId=ehr1&returnUrl=//evil`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Routentest')).toBeInTheDocument());
    expect(screen.getByText('Zurück zur Patientenakte').closest('a')).toHaveAttribute('href', '/');
  });

  it('embedded: host route query (?mode=view&forceNew=true) is ignored', async () => {
    const postBodies = stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={['/patients/some-other-id?mode=view&forceNew=true']}>
        <Routes>
          <Route
            path="/patients/:id"
            element={<CompositionRuntime formId={ROUTE_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Routentest')).toBeInTheDocument());
    await waitFor(() => expect(postBodies.length).toBeGreaterThan(0));
    expect(postBodies[0].mode).toBe('create');
    expect(postBodies[0].forceNew).toBe(false);
  });

  it('routed: forceNew=true reaches the session request', async () => {
    const postBodies = stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p-force&ehrId=ehr1&forceNew=true`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(postBodies.length).toBeGreaterThan(0));
    expect(postBodies[0].forceNew).toBe(true);
    expect(postBodies[0].patientId).toBe('p-force');
  });

  it('routed: forceNew other than "true" is ignored', async () => {
    const postBodies = stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p-force1&ehrId=ehr1&forceNew=1`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(postBodies.length).toBeGreaterThan(0));
    expect(postBodies[0].forceNew).toBe(false);
  });

  it('routed: embedded=1 hides the back-link', async () => {
    stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p-embed&ehrId=ehr1&embedded=1`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Routentest')).toBeInTheDocument());
    expect(screen.queryByText('Zurück zur Patientenakte')).not.toBeInTheDocument();
  });

  it('routed: embedded other than "1" keeps the back-link', async () => {
    stubRoutedBackend();
    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${ROUTE_FORM_ID}?patientId=p-embed2&ehrId=ehr1&embedded=true`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Routentest')).toBeInTheDocument());
    expect(screen.getByText('Zurück zur Patientenakte')).toBeInTheDocument();
  });
});

// Covers the composition-data in-memory cache wiring end to end at the
// component level (see docs/features/composition-data-cache.md). The
// volatile cache only lives for the current authenticated page session, is
// scoped by session + full clinical context, and every fetch replaces the
// block's rows completely instead of merging an incremental delta.
describe('CompositionRuntime data cache wiring', () => {
  const DATA_FORM_ID = 'data-cache-1';
  const sessionScope = compositionSessionScope(mockAuthState);
  const blockContext = { sessionScope, formId: DATA_FORM_ID, blockId: 'block-labor', patientId: 'p1', namespace: '', ehrId: 'ehr1' };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
  }

  function stubBackendWithDataBlock(compositionDataHandler: (body: any) => Promise<Response>) {
    const composition = {
      id: DATA_FORM_ID,
      name: 'Datentest',
      canonical_json: {
        extensions: {
          'watehr.composition': {
            schemaVersion: '1.0',
            pages: [{ id: 'page-1', title: 'Übersicht', blocks: [
              { id: 'block-labor', type: 'data', title: 'Labor', display: 'list', widgetId: 'w1', timeColumn: 'recordedAt' },
            ] }],
          },
        },
      },
    };
    const session = { id: 'session-data-1', patientId: 'p1', mode: 'create', status: 'draft', childSessions: {}, children: [], progress: { total: 0, started: 0, ready: 0, submitted: 0 } };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/forms/${DATA_FORM_ID}`)) return jsonResponse(composition);
      if (url.endsWith('/patients')) return jsonResponse([]);
      if (url.endsWith('/composition-sessions') && init?.method === 'POST') {
        const body = JSON.parse((init.body as string) || '{}');
        return jsonResponse({ ...session, patientId: body.patientId, mode: body.mode || session.mode });
      }
      if (url.includes(`/composition-sessions/${session.id}`)) return jsonResponse(session);
      if (url.endsWith(`/forms/${DATA_FORM_ID}/composition-data`)) return compositionDataHandler(JSON.parse((init?.body as string) || '{}'));
      return jsonResponse({});
    }));
  }

  afterEach(() => { localStorage.clear(); clearCompositionDataCache(); });

  it('paints instantly from the in-memory cache, sends no `since`, and fully replaces rows on fetch', async () => {
    activateCompositionDataCacheScope(sessionScope);
    saveCachedBlockData(blockContext, { rows: [{ analyt: 'Hb', wert: 14, recordedAt: '2026-08-20T08:00:00Z' }, { analyt: 'OnlyCached', wert: 7 }] });
    const compositionDataCalls: any[] = [];
    const response = deferred<Response>();
    stubBackendWithDataBlock(async (body) => {
      compositionDataCalls.push(body);
      return response.promise;
    });

    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={DATA_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );

    // Instant paint from the cache - before the network round trip resolves.
    await waitFor(() => expect(screen.getByText('14')).toBeInTheDocument());
    expect(screen.getByText('OnlyCached')).toBeInTheDocument();
    await waitFor(() => expect(compositionDataCalls.length).toBeGreaterThan(0));
    // No incremental cursor any more: every load transfers the full result.
    expect(compositionDataCalls[0].since).toBeUndefined();

    response.resolve(jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 13.2, recordedAt: '2026-08-21T08:00:00Z' }] }));

    await waitFor(() => expect(screen.getByText('13,2')).toBeInTheDocument());
    // Replaced, not merged: the cached-only row and the old Hb value are gone.
    expect(screen.queryByText('OnlyCached')).not.toBeInTheDocument();
    expect(screen.queryByText('14')).not.toBeInTheDocument();
    expect(loadCachedBlockData(blockContext)?.rows).toEqual([{ analyt: 'Hb', wert: 13.2, recordedAt: '2026-08-21T08:00:00Z' }]);
  });

  it('surfaces a corrected value even when its timestamp is unchanged', async () => {
    activateCompositionDataCacheScope(sessionScope);
    const recordedAt = '2026-08-20T08:00:00Z';
    saveCachedBlockData(blockContext, { rows: [{ analyt: 'Hb', wert: 14, recordedAt }] });
    stubBackendWithDataBlock(async () => jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 14.2, recordedAt }] }));

    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={DATA_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('14,2')).toBeInTheDocument());
    expect(screen.queryByText('14')).not.toBeInTheDocument();
    expect(loadCachedBlockData(blockContext)?.rows).toEqual([{ analyt: 'Hb', wert: 14.2, recordedAt }]);
  });

  it('ignores a late response from a previous patient/namespace after a switch', async () => {
    const oldRequest = deferred<Response>();
    const calls: any[] = [];
    stubBackendWithDataBlock(async (body) => {
      calls.push(body);
      if (body.patient.id === 'p1') return oldRequest.promise;
      return jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 'p2-new', recordedAt: '2026-08-22T08:00:00Z' }] });
    });

    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${DATA_FORM_ID}`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    const patientInput = await screen.findByPlaceholderText('Patient-ID / EHR-ID');
    fireEvent.change(patientInput, { target: { value: 'p1' } });
    fireEvent.change(screen.getByLabelText('Namespace'), { target: { value: 'ns1' } });
    fireEvent.change(screen.getByLabelText('EHR-ID (optional)'), { target: { value: 'ehr1' } });
    await waitFor(() => expect(calls.some((body) => body.patient.id === 'p1')).toBe(true));

    // Switch to a different patient *and* namespace while the old request is
    // still in flight. Its response must not repopulate the UI or the cache.
    fireEvent.change(patientInput, { target: { value: 'p2' } });
    fireEvent.change(screen.getByLabelText('Namespace'), { target: { value: 'ns2' } });
    await waitFor(() => expect(screen.getByText('p2-new')).toBeInTheDocument());

    oldRequest.resolve(jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 'p1-stale', recordedAt: '2026-08-23T08:00:00Z' }] }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByText('p1-stale')).not.toBeInTheDocument();
    expect(loadCachedBlockData({ ...blockContext, namespace: 'ns1' })).toBeUndefined();
    expect(loadCachedBlockData({ ...blockContext, patientId: 'p2', namespace: 'ns2' })?.rows).toEqual([{ analyt: 'Hb', wert: 'p2-new', recordedAt: '2026-08-22T08:00:00Z' }]);
  });

  it('keeps the previous cache entry isolated when only the namespace changes', async () => {
    const oldRequest = deferred<Response>();
    const calls: any[] = [];
    stubBackendWithDataBlock(async (body) => {
      calls.push(body);
      if (body.patient.namespace === 'ns1') return oldRequest.promise;
      return jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 'ns2-new', recordedAt: '2026-08-22T08:00:00Z' }] });
    });

    renderWithAuth(
      <MemoryRouter initialEntries={[`/compositions/${DATA_FORM_ID}`]}>
        <Routes>
          <Route path="/compositions/:id" element={<CompositionRuntimeRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    const patientInput = await screen.findByPlaceholderText('Patient-ID / EHR-ID');
    fireEvent.change(patientInput, { target: { value: 'p1' } });
    fireEvent.change(screen.getByLabelText('Namespace'), { target: { value: 'ns1' } });
    fireEvent.change(screen.getByLabelText('EHR-ID (optional)'), { target: { value: 'ehr1' } });
    await waitFor(() => expect(calls.some((body) => body.patient.namespace === 'ns1')).toBe(true));

    fireEvent.change(screen.getByLabelText('Namespace'), { target: { value: 'ns2' } });
    await waitFor(() => expect(screen.getByText('ns2-new')).toBeInTheDocument());

    oldRequest.resolve(jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 'ns1-stale', recordedAt: '2026-08-23T08:00:00Z' }] }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByText('ns1-stale')).not.toBeInTheDocument();
    expect(loadCachedBlockData({ ...blockContext, namespace: 'ns1' })).toBeUndefined();
  });

  it('fetches everything on a genuinely first load and stores the result', async () => {
    const compositionDataCalls: any[] = [];
    stubBackendWithDataBlock(async (body) => {
      compositionDataCalls.push(body);
      return jsonResponse({ blockId: 'block-labor', rows: [{ analyt: 'Hb', wert: 14, recordedAt: '2026-08-20T08:00:00Z' }] });
    });

    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={DATA_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('14')).toBeInTheDocument());
    await waitFor(() => expect(compositionDataCalls.length).toBeGreaterThan(0));
    expect(compositionDataCalls[0].since).toBeUndefined();
    expect(loadCachedBlockData(blockContext)?.rows).toEqual([{ analyt: 'Hb', wert: 14, recordedAt: '2026-08-20T08:00:00Z' }]);
  });
});

// Covers the manualAdd ("+"-button) repeatable-block feature: a block
// flagged manualAdd in the Composition definition must never auto-start
// like an ordinary form block, must offer an explicit "+ hinzufügen"
// control instead, and clicking it must attach a new instance via the
// dedicated .../instances endpoint (which appends) rather than the plain
// PUT .../blocks/:blockId endpoint (which would overwrite).
describe('CompositionRuntime manualAdd (repeatable) blocks', () => {
  const MANUAL_FORM_ID = 'manual-add-1';

  function stubBackendWithManualBlock(sessionOverrides: Partial<Record<string, unknown>> = {}, requireAtLeastOne = false) {
    const composition = {
      id: MANUAL_FORM_ID,
      name: 'Entlassung',
      canonical_json: {
        extensions: {
          'watehr.composition': {
            schemaVersion: '1.0',
            pages: [{ id: 'page-1', title: 'Übersicht', blocks: [
              { id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose', manualAdd: true, ...(requireAtLeastOne ? { requireAtLeastOne: true } : {}) },
            ] }],
          },
        },
      },
    };
    let session: any = { id: 'manual-session-1', patientId: 'p1', mode: 'create', status: 'draft', childSessions: {}, childSessionGroups: {}, children: [], progress: { total: 0, started: 0, ready: 0, submitted: 0 }, ...sessionOverrides };
    const launchCalls: any[] = [];
    const instanceCalls: any[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/forms/diagnosis-form')) {
        return jsonResponse({
          id: 'diagnosis-form', name: 'Diagnose', canonical_json: {
            id: 'diagnosis-form', name: 'Diagnose', version: '1', bindings: {}, locales: {},
            settings: { runtime: { autosaveEnabled: false } },
            sourceTemplates: [{ alias: 'demo', id: 'demo.v1', version: '1', type: 'openEhrWebTemplate' }],
            layout: { type: 'form', children: [{
              id: 'notes', type: 'input-text', label: 'Notiz',
              binding: { templateAlias: 'demo', path: '/content/data/items[at0001]', rmType: 'DV_TEXT' },
            }] },
          },
        });
      }
      if (url.includes('/form-sessions/')) {
        const id = url.split('/').pop();
        if (id === 'two' && init?.method === 'PATCH') return new Response(JSON.stringify({ error: 'Offline' }), { status: 503 });
        return jsonResponse({
          id, patientId: 'p1', formId: 'diagnosis-form', mode: 'create', status: 'in_progress',
          revision: 1, values: { notes: id === 'one' ? 'Erste' : 'Zweite' }, runtimeContext: { aql: {} },
        });
      }
      if (url.endsWith(`/forms/${MANUAL_FORM_ID}`)) return jsonResponse(composition);
      if (url.endsWith('/patients')) return jsonResponse([]);
      if (url.endsWith('/composition-sessions') && init?.method === 'POST') return jsonResponse(session);
      if (url.endsWith('/form-launches') && init?.method === 'POST') {
        launchCalls.push(JSON.parse((init.body as string) || '{}'));
        return jsonResponse({ session: { id: 'diag-instance-1' }, launchUrl: '/embed/forms/diagnosis-form?sessionId=diag-instance-1' });
      }
      if (url.includes(`/composition-sessions/${session.id}/blocks/diagnosis/instances`) && init?.method === 'POST') {
        instanceCalls.push(JSON.parse((init.body as string) || '{}'));
        session = { ...session, childSessionGroups: { diagnosis: ['diag-instance-1'] }, children: [{ blockId: 'diagnosis', sessionId: 'diag-instance-1', formId: 'diagnosis-form', status: 'in_progress', manualAdd: true, instanceIndex: 1 }], progress: { total: 1, started: 1, ready: 0, submitted: 0 } };
        return jsonResponse(session);
      }
      if (url.includes(`/composition-sessions/${session.id}`)) return jsonResponse(session);
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);
    return { launchCalls, instanceCalls };
  }

  it('resumes a native section with its local labels alongside a dashboard widget', async () => {
    const { launchCalls } = stubBackendWithManualBlock({
      childSessions: { diagnosis: 'one' },
      children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one', status: 'in_progress' }],
      progress: { started: 1, total: 1, ready: 0, submitted: 0 },
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/composition-data')) {
        return jsonResponse({ blockId: 'labor', rows: [{ analyt: 'Hb', wert: 13.2 }] });
      }
      const result = await previous(input, init);
      if (!String(input).endsWith(`/forms/${MANUAL_FORM_ID}`)) return result;
      const definition = await result.json();
      const blocks = definition.canonical_json.extensions['watehr.composition'].pages[0].blocks;
      blocks[0].manualAdd = false;
      blocks[0].fieldLabelOverrides = { notes: 'Entlassungsnotiz' };
      blocks.push({ id: 'labor', type: 'data', title: 'Labor', display: 'list', widgetId: 'w1' });
      return jsonResponse(definition);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    await screen.findByDisplayValue('Erste');
    await screen.findByText('13,2');
    expect(screen.getByText('Entlassungsnotiz')).toBeInTheDocument();
    expect(document.querySelector('iframe')).toBeNull();
    expect(launchCalls).toHaveLength(0);
  });

  it('opens the linked instance on its own tab without starting the first page', async () => {
    const { launchCalls } = stubBackendWithManualBlock({
      compositionFormId: MANUAL_FORM_ID, ehrId: 'ehr1',
      childSessionGroups: { diagnosis: ['one', 'two'] },
      children: ['one', 'two'].map((sessionId, i) => ({
        sessionId, blockId: 'diagnosis', formId: 'diagnosis-form', manualAdd: true,
        instanceIndex: i + 1, status: 'in_progress',
      })),
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const result = await previous(input, init);
      if (!String(input).endsWith(`/forms/${MANUAL_FORM_ID}`)) return result;
      const definition = await result.json();
      definition.canonical_json.extensions['watehr.composition'].pages.unshift({
        id: 'first', title: 'Start', blocks: [{ id: 'other', type: 'form', formId: 'other-form' }],
      });
      return jsonResponse(definition);
    });
    const url = `/compositions/${MANUAL_FORM_ID}?sessionId=manual-session-1&patientId=p1&ehrId=ehr1&blockId=diagnosis&childSessionId=two`;
    renderWithAuth(<MemoryRouter initialEntries={[url]}>
      <Routes><Route path="/compositions/:id" element={<CompositionRuntimeRoute />} /></Routes>
    </MemoryRouter>);
    const second = await screen.findByDisplayValue('Zweite');
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(second);
    expect(launchCalls).toEqual([]);
  });

  it('never auto-starts a manualAdd block - only an explicit "+ hinzufügen" control is offered', async () => {
    const { launchCalls } = stubBackendWithManualBlock();
    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={MANUAL_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(/Diagnose hinzufügen/i)).toBeInTheDocument());
    // No launch/attach happened just from opening the page - manualAdd
    // blocks are opt-in, never auto-created like an ordinary form block.
    expect(launchCalls.length).toBe(0);
    expect(screen.getByText('Noch kein Eintrag')).toBeInTheDocument();
  });

  it('clicking "+" launches and attaches a new instance via POST .../instances, not PUT .../blocks/:blockId', async () => {
    const { launchCalls, instanceCalls } = stubBackendWithManualBlock();
    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={MANUAL_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );
    const addButton = await screen.findByText(/Diagnose hinzufügen/i);
    fireEvent.click(addButton);

    await waitFor(() => expect(instanceCalls.length).toBe(1));
    expect(launchCalls.length).toBe(1);
    expect(instanceCalls[0]).toEqual({ childSessionId: 'diag-instance-1' });
    await waitFor(() => expect(screen.getByText('Diagnose #1')).toBeInTheDocument());
  });

  it('stages the current input before the shared transaction and refreshes the child afterwards', async () => {
    stubBackendWithManualBlock({
      childSessionGroups: { diagnosis: ['one'] },
      children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one',
        manualAdd: true, instanceIndex: 1, status: 'in_progress' }],
      progress: { started: 1, total: 1, ready: 0, submitted: 0 },
    });
    const steps: string[] = [];
    const events = stubFormWorker(false);
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/forms/diagnosis-form')) {
        const form = await (await previous(input, init)).json();
        form.canonical_json.formScript = { compiled: 'test' };
        return jsonResponse(form);
      }
      if (String(input).endsWith('/form-sessions/one')) {
        if (init?.method === 'PATCH') {
          expect(JSON.parse(String(init.body)).values).toEqual({ notes: 'Geändert' });
          steps.push('flush');
        } else if (steps.includes('commit')) steps.push('refresh');
        if (steps.length) {
          const child = await (await previous(input, init)).json();
          return jsonResponse({ ...child, values: { notes: 'Geändert' }, revision: 2,
            status: steps.includes('commit') ? 'submitted' : 'in_progress' });
        }
      }
      if (String(input).endsWith('/transaction')) {
        expect(JSON.parse(String(init?.body)).expectedRevisions).toEqual({ one: 2 });
        steps.push('prepare');
        return jsonResponse({ id: 'group' });
      }
      if (String(input).endsWith('/group/commit')) {
        steps.push('commit');
        return jsonResponse({ status: 'committed', operations: [{ status: 'committed' }] });
      }
      return previous(input, init);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    const input = await screen.findByDisplayValue('Erste');
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent.change(input, { target: { value: 'Geändert' } });
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText('1 Dokument wurde gespeichert.');
    expect(steps).toEqual(['flush', 'prepare', 'commit', 'refresh']);
    expect(events.filter(event => ['beforeSubmit', 'beforeSave', 'afterSave', 'afterSubmit'].includes(event)))
      .toEqual(['beforeSubmit', 'beforeSave', 'afterSave', 'afterSubmit']);
  });

  it('autosaves correction details on the child draft without contacting the provider', async () => {
    stubBackendWithManualBlock({
      childSessionGroups: { diagnosis: ['one'] },
      children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one',
        manualAdd: true, instanceIndex: 1, status: 'in_progress' }],
      progress: { started: 1, total: 1, ready: 0, submitted: 0 },
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    const patches: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const result = await previous(input, init);
      if (String(input).endsWith('/forms/diagnosis-form')) {
        const form = await result.json();
        form.canonical_json.settings.runtime = { autosaveEnabled: true, autosaveDebounceMs: 20 };
        return jsonResponse(form);
      }
      if (String(input).endsWith('/form-sessions/one')) {
        const patch = init?.body ? JSON.parse(String(init.body)) : {};
        if (init?.method === 'PATCH') patches.push(patch);
        return jsonResponse({ ...await result.json(), mode: 'edit', lifecycleState: 'complete',
          changeType: 'amendment', changeDescription: 'Vorher', ...patch });
      }
      return result;
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    const reason = await screen.findByDisplayValue('Vorher');
    expect(screen.getByLabelText('Korrektur eines Dokumentationsfehlers')).toBeChecked();
    fireEvent.change(reason, { target: { value: 'Korrigiert' } });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ changeType: 'amendment', changeDescription: 'Korrigiert', expectedRevision: 1 });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/provider/'))).toBe(false);
  });

  it('retries just the unavailable section without replacing edits in its sibling', async () => {
    const ids = ['one', 'two'];
    stubBackendWithManualBlock({
      childSessionGroups: { diagnosis: ids },
      children: ids.map((sessionId, index) => ({
        blockId: 'diagnosis', formId: 'diagnosis-form', sessionId,
        manualAdd: true, instanceIndex: index + 1, status: 'in_progress',
      })),
      progress: { started: 2, total: 2, ready: 0, submitted: 0 },
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    let unavailable = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (unavailable && String(input).endsWith('/form-sessions/two')) {
        unavailable = false;
        return new Response(JSON.stringify({ error: 'Offline' }), { status: 503 });
      }
      return previous(input, init);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    const first = await screen.findByDisplayValue('Erste');
    fireEvent.change(first, { target: { value: 'In Arbeit' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Erneut laden' }));
    await screen.findByDisplayValue('Zweite');
    expect(screen.getByDisplayValue('In Arbeit')).toBe(first);
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('keeps repeated sections independent and stops a group commit if either draft fails', async () => {
    const ids = ['one', 'two'];
    stubBackendWithManualBlock({
      childSessionGroups: { diagnosis: ids },
      children: ids.map((sessionId, index) => ({
        blockId: 'diagnosis', formId: 'diagnosis-form', sessionId,
        manualAdd: true, instanceIndex: index + 1, status: 'in_progress',
      })),
      progress: { started: 2, total: 2, ready: 0, submitted: 0 },
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    const first = await screen.findByDisplayValue('Erste');
    const second = await screen.findByDisplayValue('Zweite');
    expect(first.closest('form')?.id).not.toEqual(second.closest('form')?.id);
    fireEvent.change(second, { target: { value: 'Geändert' } });
    expect(first).toHaveValue('Erste');
    const toggle = screen.getByRole('button', { name: '2 Formularteile' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    const overview = screen.getByRole('list', { name: 'Status der Formularteile' });
    expect(within(overview).getByText('Diagnose #2').closest('li')).toHaveTextContent('Ungespeichert');
    expect(within(overview).getByText('Diagnose #1').closest('li')).toHaveTextContent('In Bearbeitung');
    expect(overview).not.toHaveTextContent('diagnosis-form');
    fireEvent.click(toggle);
    expect(screen.queryByRole('list', { name: 'Status der Formularteile' })).toBeNull();
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText(/Diagnose #2: Offene Änderungen/);
    expect(second).toHaveValue('Geändert');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/transaction'))).toBe(false);
    expect(screen.getByText('Alle finalisieren')).toBeEnabled();
  });

  it('checks a repeated editor on an inactive tab and opens it when its script blocks submission', async () => {
    const events = stubFormWorker();
    stubBackendWithManualBlock({
      childSessionGroups: { diagnosis: ['one'] },
      children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one',
        manualAdd: true, instanceIndex: 1, status: 'in_progress' }],
      progress: { started: 1, total: 1, ready: 0, submitted: 0 },
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const result = await previous(input, init);
      if (!String(input).includes('/forms/')) return result;
      const form = await result.json();
      if (form.id === MANUAL_FORM_ID) {
        form.canonical_json.extensions['watehr.composition'].pages.push({ id: 'other', title: 'Abschluss', blocks: [] });
      } else form.canonical_json.formScript = { compiled: 'test' };
      return jsonResponse(form);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    const field = await screen.findByDisplayValue('Erste');
    fireEvent.click(screen.getByRole('tab', { name: 'Abschluss' }));
    await waitFor(() => expect(field).not.toBeVisible());
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText(/Diagnose #1: Freigabe fehlt/);
    expect(field).toBeVisible();
    expect(events.slice(-3)).toEqual(['validate', 'onValidation', 'beforeSubmit']);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/transaction'))).toBe(false);
  });

  // Two ordinary blocks: a required one with a preset field and an optional one on a page nobody opens.
  function stubOptionalSection(mode: 'create' | 'edit', plan: Record<string, unknown>) {
    const calls: Array<{ path: string; body?: any }> = [];
    const child = { blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one', status: 'in_progress' };
    stubBackendWithManualBlock({
      mode, childSessions: { diagnosis: 'one' },
      children: [child, { blockId: 'extra', formId: 'diagnosis-form', status: 'not_started', optional: true }],
      progress: { started: 1, total: 2, ready: 0, submitted: 0 },
    });
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ path: `${init?.method || 'GET'} ${url.split('/api/').pop()}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/save-plan')) return jsonResponse({ children: [{ ...child, plan }, { blockId: 'extra', status: 'not_started', optional: true, plan: { state: 'empty', operation: 'skip' } }] });
      if (url.endsWith('/transaction')) return jsonResponse({ id: 'group' });
      if (url.endsWith('/group/commit')) {
        const saved = plan.operation !== 'skip';
        return jsonResponse({ status: 'committed', operations: saved ? [{ status: 'committed' }] : [], skipped: saved ? [{ blockId: 'extra' }] : [{ blockId: 'diagnosis' }, { blockId: 'extra' }] });
      }
      const result = await (await previous(input, init)).json();
      if (url.endsWith(`/forms/${MANUAL_FORM_ID}`)) {
        result.canonical_json.extensions['watehr.composition'].pages = [
          { id: 'page-1', title: 'Übersicht', blocks: [{ id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose' }] },
          { id: 'page-2', title: 'Weiteres', blocks: [{ id: 'extra', type: 'form', formId: 'diagnosis-form', title: 'Zusatz', optional: true }] },
        ];
      } else if (url.endsWith('/forms/diagnosis-form')) {
        result.canonical_json.layout.children[0].defaultValue = 'Vorbelegt';
      } else if (url.endsWith('/form-sessions/one')) {
        return jsonResponse({ ...result, mode, ...(mode === 'edit' ? { providerReference: 'doc::sys::1' } : {}), values: init?.body ? JSON.parse(String(init.body)).values : calls.some(call => call.path.startsWith('PATCH')) ? { notes: 'Vorbelegt' } : {} });
      }
      return jsonResponse(result);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID} initialMode={mode}
      initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    return calls;
  }

  it('finalizes without opening an optional section and stores displayed defaults of a required one', async () => {
    const calls = stubOptionalSection('create', { state: 'dirty', operation: 'creation' });
    await screen.findByDisplayValue('Vorbelegt');
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText('1 Dokument wurde gespeichert. 1 Formularteil ohne neue Angaben.');
    expect(calls.filter(call => call.path.startsWith('PATCH')).map(call => call.body.values)).toEqual([{ notes: 'Vorbelegt' }]);
    expect(calls.some(call => call.path.includes('form-launches'))).toBe(false);
  });

  it('adds no defaults to an unchanged existing document and reports that nothing had to be saved', async () => {
    const calls = stubOptionalSection('edit', { state: 'unchanged', operation: 'skip' });
    expect(await screen.findByRole('textbox')).toHaveValue('');
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText('Es gab nichts zu speichern. Alle Dokumente sind unverändert.');
    expect(calls.some(call => call.path.startsWith('PATCH'))).toBe(false);
  });

  // One section with its own data behaviour; `respond` answers what the case is about.
  function stubSection(block: Record<string, unknown>, session: Record<string, unknown>, respond: (url: string, body?: any) => unknown, morePages: Array<Record<string, unknown>> = []) {
    const calls: Array<{ path: string; body?: any }> = [];
    stubBackendWithManualBlock(session);
    const previous = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: `${init?.method || 'GET'} ${url.split('/api/').pop()}`, body });
      const answer = respond(url, body);
      if (answer instanceof Response) return answer;
      if (answer) return jsonResponse(answer);
      const result = await (await previous(input, init)).json();
      if (url.endsWith(`/forms/${MANUAL_FORM_ID}`)) {
        result.canonical_json.extensions['watehr.composition'].pages[0].blocks = [{ id: 'diagnosis', type: 'form', formId: 'diagnosis-form', title: 'Diagnose', ...block }];
        result.canonical_json.extensions['watehr.composition'].pages.push(...morePages);
      }
      return jsonResponse(result);
    });
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={MANUAL_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded /></MemoryRouter>);
    return calls;
  }

  it('asks which document to edit and opens exactly the chosen one', async () => {
    const candidates = [
      { reference: 'a::sys::1', summary: 'Diagnose: Hypertonie', time: '2024-03-01T10:00:00Z', author: 'Dr. A' },
      { reference: 'b::sys::2', summary: 'Diagnose: Diabetes' },
    ];
    const calls = stubSection({ mode: 'edit' }, { children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', status: 'not_started' }], progress: { total: 1, started: 0, ready: 0, submitted: 0 } },
      (url, body) => url.endsWith('/form-launches') && !body.providerReference
        ? new Response(JSON.stringify({ code: 'COMPOSITION_AMBIGUOUS', error: 'Mehrere Dokumente', candidates }), { status: 409 }) : undefined);
    const choice = await screen.findByRole('button', { name: /Diabetes/ });
    expect(screen.getByRole('button', { name: /Hypertonie.*Dr\. A/ })).toBeInTheDocument();
    fireEvent.click(choice);
    await screen.findByDisplayValue('Zweite');
    expect(screen.queryByText(/Es gibt mehrere Dokumente/)).toBeNull();
    const launches = calls.filter((call) => call.path.endsWith('form-launches')).map((call) => call.body);
    expect(launches).toHaveLength(2);
    expect(launches[0]).toMatchObject({ mode: 'edit', load: 'provider', onMultiple: 'ask' });
    expect(launches[1]).toMatchObject({ mode: 'edit', providerReference: 'b::sys::2', forceNew: true });
  });

  it('reloads a section that only shows data and never lets it hold up finalizing', async () => {
    const calls = stubSection({ mode: 'view' }, {
      childSessions: { diagnosis: 'one' },
      children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one', status: 'in_progress', readOnly: true }],
    }, (url) => {
      if (url.endsWith('/form-sessions/diag-instance-1')) {
        return { id: 'diag-instance-1', patientId: 'p1', formId: 'diagnosis-form', mode: 'view', status: 'in_progress', revision: 1, values: { notes: 'Aktuell' }, providerReference: 'a::sys::1', runtimeContext: { aql: {} } };
      }
    });
    const input = await screen.findByDisplayValue('Aktuell');
    expect(input).toBeDisabled();
    expect(calls.filter((call) => call.path.endsWith('form-launches')).map((call) => call.body.mode)).toEqual(['view']);
    expect(screen.getByText('Nur Anzeige')).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('PATCH'))).toBe(false);
  });

  it('changes the page after saving without complaining, even if the server stored something else', async () => {
    const child = { blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one', status: 'in_progress' };
    let saved = false;
    stubSection({}, { childSessions: { diagnosis: 'one' }, children: [child], progress: { total: 1, started: 1, ready: 0, submitted: 0 } }, (url) => {
      if (url.endsWith('/form-sessions/one')) return { id: 'one', patientId: 'p1', formId: 'diagnosis-form', mode: 'create', status: saved ? 'submitted' : 'in_progress', revision: saved ? 3 : 1, values: { notes: saved ? 'Vom Server ergänzt' : 'Erste' }, runtimeContext: { aql: {} } };
      if (url.endsWith('/transaction')) return { id: 'group' };
      if (url.endsWith('/group/commit')) { saved = true; return { status: 'committed', operations: [{ status: 'committed' }] }; }
    }, [{ id: 'other', title: 'Abschluss', blocks: [] }]);
    await screen.findByDisplayValue('Erste');
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText('1 Dokument wurde gespeichert.');
    fireEvent.click(screen.getByRole('tab', { name: 'Abschluss' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Abschluss' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('settles a document changed elsewhere in the dialog and keeps the own input', async () => {
    const child = { blockId: 'diagnosis', formId: 'diagnosis-form', sessionId: 'one', status: 'in_progress' };
    let rebased: any;
    let refused = false;
    const calls = stubSection({ mode: 'edit' }, { childSessions: { diagnosis: 'one' }, children: [child], progress: { total: 1, started: 1, ready: 0, submitted: 0 } }, (url, body) => {
      if (url.endsWith('/save-plan')) return { children: [{ ...child, plan: { state: 'dirty', operation: 'modification' } }] };
      if (url.includes('/provider/current')) return { reference: 'a::sys::2', values: { notes: 'Von anderen' }, baseValues: { notes: 'Alt' }, author: 'Dr. B' };
      const record = { id: 'one', patientId: 'p1', formId: 'diagnosis-form', mode: 'edit', status: 'in_progress', providerReference: 'a::sys::1', runtimeContext: { aql: {} } };
      if (url.endsWith('/provider/rebase')) { rebased = body; return { ...record, revision: 6, values: body.values, providerReference: body.reference }; }
      // The refused save has already moved the draft's revision on.
      if (url.endsWith('/form-sessions/one')) return { ...record, revision: rebased ? 6 : refused ? 5 : 1, values: rebased?.values || { notes: 'Erste' }, providerReference: rebased?.reference || 'a::sys::1' };
      if (url.endsWith('/transaction')) {
        if (rebased) return { id: 'group' };
        refused = true;
        return new Response(JSON.stringify({ error: 'Konflikt', messages: [{ code: 'COMPOSITION_VERSION_CONFLICT', path: 'diagnosis', sessionId: 'one', message: 'Inzwischen geändert' }] }), { status: 409 });
      }
      if (url.endsWith('/group/commit')) return { status: 'committed', operations: [{ status: 'committed' }] };
    });
    await screen.findByDisplayValue('Erste');
    fireEvent.click(screen.getByText('Alle finalisieren'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Von anderen')).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/commit'))).toBe(false);
    fireEvent.click(dialog.getByLabelText(/Meine Eingabe/));
    fireEvent.click(dialog.getByText('Übernehmen und weiter bearbeiten'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rebased).toMatchObject({ reference: 'a::sys::2', values: { notes: 'Erste' }, expectedRevision: 5 });
    expect(screen.getByDisplayValue('Erste')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Alle finalisieren'));
    await screen.findByText('1 Dokument wurde gespeichert.');
  });

  it('a block with requireAtLeastOne and zero instances shows the outstanding-required hint', async () => {
    stubBackendWithManualBlock({ children: [{ blockId: 'diagnosis', formId: 'diagnosis-form', status: 'not_started', manualAdd: true }], progress: { total: 1, started: 0, ready: 0, submitted: 0 } }, true);
    renderWithAuth(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route path="/x" element={<CompositionRuntime formId={MANUAL_FORM_ID} initialPatientId="p1" initialEhrId="ehr1" embedded />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(/Diagnose hinzufügen/i)).toBeInTheDocument());
    expect(screen.getByText('Noch kein Eintrag')).toBeInTheDocument();
    expect(screen.getByText(/mindestens 1 erforderlich/i)).toBeInTheDocument();
  });
});

describe('Widget actions in the running form', () => {
  const HOST = 'widget-host';
  const section = {
    id: 'diagnosis-form', name: 'Diagnose', canonical_json: {
      id: 'diagnosis-form', name: 'Diagnose', version: '1', bindings: {}, locales: {}, sourceTemplates: [],
      settings: { runtime: { autosaveEnabled: false } },
      layout: { type: 'form', children: [{ id: 'notes', type: 'input-text', label: 'Notiz' }] },
    },
  };
  /** A form consisting of one widget with two stored documents. */
  function stub({ mode = 'edit', opened = 'doc-a::sys::2', actions = {} as Record<string, unknown>, refuseTake = false } = {}) {
    const calls: Array<{ method: string; url: string; body: any }> = [];
    const sessions: Record<string, any> = {};
    let session: any = { id: 'parent', compositionFormId: HOST, patientId: 'p1', ehrId: 'ehr1', mode, status: 'draft', childSessions: {}, childSessionGroups: {}, children: [], progress: { total: 0, started: 0, ready: 0, submitted: 0 } };
    const withChildren = (children: any[]) => { session = { ...session, children, childSessionGroups: { list: children.map((child) => child.sessionId) }, progress: { ...session.progress, total: children.length } }; };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).replace(/^.*\/api/, ''); const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      if (method !== 'GET') calls.push({ method, url, body });
      if (url.endsWith(`/forms/${HOST}`)) return jsonResponse({ id: HOST, name: 'Übersicht', canonical_json: { extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: [{ id: 'p', title: 'p', blocks: [{ id: 'list', type: 'data', title: 'Diagnosen', display: 'list', widgetId: 'w' }] }] } } } });
      if (url.includes('/forms/')) {
        if (url.endsWith('/composition-data')) return jsonResponse({ rows: [{ name: 'Hypertonie', uid: 'doc-a::sys::1' }, { name: 'Asthma', uid: 'doc-b::sys::1' }], actions: { formId: 'diagnosis-form', referenceColumn: 'uid', create: true, open: true, edit: true, take: { formId: 'admission-form', fields: [] }, ...actions } });
        return jsonResponse(section);
      }
      if (url.endsWith('/form-launches')) {
        if (body.takeFrom && refuseTake) return new Response(JSON.stringify({ error: 'Das Dokument wurde inzwischen geändert.', code: 'SOURCE_OUTDATED' }), { status: 409 });
        const id = `s${Object.keys(sessions).length + 1}`;
        sessions[id] = { ...(body.takeFrom ? { sourceReference: body.takeFrom } : {}), id, patientId: 'p1', formId: 'diagnosis-form', mode: body.mode, status: 'in_progress', revision: 1, values: { notes: `Inhalt ${id}` }, runtimeContext: { aql: {} }, ...(body.mode === 'create' ? {} : { providerReference: body.mode === 'edit' && body.providerReference.startsWith('doc-a') ? opened : body.providerReference }) };
        return jsonResponse({ session: sessions[id] });
      }
      if (url.includes('/form-sessions/')) return jsonResponse(sessions[url.split('/form-sessions/')[1].split('/')[0]]);
      if (url.endsWith('/instances')) {
        const child = sessions[body.childSessionId];
        withChildren([...session.children, { blockId: 'list', sessionId: child.id, formId: 'diagnosis-form', status: 'in_progress', manualAdd: true, optional: true, instanceIndex: session.children.length + 1, mode: child.mode, reference: child.providerReference, source: child.sourceReference }]);
        return jsonResponse(session);
      }
      if (method === 'DELETE') { withChildren(session.children.filter((child: any) => !url.endsWith(child.sessionId))); return jsonResponse(session); }
      if (url.endsWith('/save-plan')) return jsonResponse({ children: session.children.map((child: any) => ({ ...child, plan: child.mode === 'edit' ? { state: 'unchanged', operation: 'skip' } : { state: 'changed', operation: 'creation' } })) });
      if (url.endsWith('/transaction')) return jsonResponse({ id: 't', status: 'prepared', operations: [] });
      if (url.endsWith('/commit')) return jsonResponse({ id: 't', status: 'committed', operations: [{ id: 'o' }] });
      if (url.includes('/composition-sessions')) return jsonResponse(session);
      if (url.endsWith('/patients')) return jsonResponse([]);
      return jsonResponse({});
    }));
    renderWithAuth(<MemoryRouter><CompositionRuntime formId={HOST} initialPatientId="p1" initialEhrId="ehr1" initialMode={mode as 'edit'} embedded /></MemoryRouter>);
    return { calls, launches: () => calls.filter((call) => call.url.endsWith('/form-launches')).map((call) => call.body), of: (suffix: string) => calls.filter((call) => call.url.endsWith(suffix)) };
  }
  const buttons = (name: string) => screen.findAllByRole('button', { name });

  it('opens a row read-only in its version without adding it to the form', async () => {
    const backend = stub();
    fireEvent.click((await buttons('Öffnen'))[0]);
    await screen.findByDisplayValue('Inhalt s1');
    expect(backend.launches()[0]).toMatchObject({ mode: 'view', load: 'provider', forceNew: true, providerReference: 'doc-a::sys::1', formId: 'diagnosis-form', compositionContext: { compositionSessionId: 'parent', blockId: 'list' } });
    expect(backend.of('/instances')).toEqual([]);
    const shown = screen.getByRole('region', { name: 'Geöffnetes Dokument' });
    expect(shown).toHaveTextContent('Nur Anzeige · Version 1');
    fireEvent.click(within(shown).getByRole('button', { name: 'Schließen' }));
    expect(screen.queryByDisplayValue('Inhalt s1')).toBeNull();
  });

  it('keeps a wide table inside its own card on pages with two columns', async () => {
    stub();
    const card = (await buttons('Öffnen'))[0].closest('.card')!;
    expect((card.parentElement as HTMLElement).style.gridTemplateColumns).toBe('minmax(0, 1fr)');
  });

  it('edits a document once and says when the list was outdated', async () => {
    const backend = stub();
    fireEvent.click((await buttons('Bearbeiten'))[0]);
    await screen.findByDisplayValue('Inhalt s1');
    expect(screen.getByText(/inzwischen geändert/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Bearbeiten' })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Bearbeiten' })[0]);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-section', 'list:s1'));
    expect(backend.launches()).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Bearbeiten' })[1]);
    await screen.findByDisplayValue('Inhalt s2');
    expect(screen.getAllByText(/inzwischen geändert/)).toHaveLength(1);
  });

  it('takes a document over once, names its version and marks it in the overview', async () => {
    const backend = stub();
    fireEvent.click((await buttons('Übernehmen'))[0]);
    await screen.findByDisplayValue('Inhalt s1');
    const launch = backend.launches()[0];
    expect(launch).toMatchObject({ formId: 'admission-form', mode: 'create', load: 'never', takeFrom: 'doc-a::sys::1', compositionContext: { compositionSessionId: 'parent', blockId: 'list' } });
    expect(launch).not.toHaveProperty('providerReference');
    expect(launch).not.toHaveProperty('initialValues');
    expect(screen.getByText('Übernommen #1 · aus Version 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Übernommen' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Übernehmen' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /finalisieren/i }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(/Übernommen/);
  });

  it('refreshes the list when the document changed since', async () => {
    const backend = stub({ refuseTake: true });
    fireEvent.click((await buttons('Übernehmen'))[0]);
    await screen.findByText('Das Dokument wurde inzwischen geändert.');
    await waitFor(() => expect(backend.of('/composition-data').length).toBeGreaterThan(1));
    expect(backend.of('/instances')).toEqual([]);
  });

  it('locks only taking over while the mapping is incomplete', async () => {
    stub({ actions: { takeUnavailable: 'Übernehmen ist gesperrt: Es fehlt ein Feld.' } });
    expect((await buttons('Übernehmen'))[0]).toBeDisabled();
    expect(screen.getByText('Übernehmen ist gesperrt: Es fehlt ein Feld.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Öffnen' })[0]).toBeEnabled();
  });

  it('shows what will be saved before saving', async () => {
    const backend = stub();
    fireEvent.click(await screen.findByRole('button', { name: 'Neu' }));
    await screen.findByDisplayValue('Inhalt s1');
    expect(backend.launches()[0]).toMatchObject({ mode: 'create', load: 'never' });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Bearbeiten' })[1]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Bearbeiten' })[1]);
    await screen.findByDisplayValue('Inhalt s2');
    // A document that is only shown takes no part in saving.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Öffnen' })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Öffnen' })[0]);
    await screen.findByDisplayValue('Inhalt s3');
    fireEvent.click(screen.getByRole('button', { name: /Alle finalisieren/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('1 Dokument wird gespeichert');
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringMatching(/Inhalt s1.*Neu$/), expect.stringMatching(/Inhalt s2.*Unverändert$/)]);
    expect(backend.of('/transaction')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(backend.of('/commit')).toHaveLength(1));
    expect(backend.of('/transaction')[0].body.expectedRevisions).toEqual({ s1: 1, s2: 1 });
  });

  it('a form that is only viewed offers opening, nothing else', async () => {
    const backend = stub({ mode: 'view' });
    await buttons('Öffnen');
    expect(screen.queryByRole('button', { name: 'Neu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull();
    expect(backend.of('/composition-sessions')).toEqual([]);
  });
});
