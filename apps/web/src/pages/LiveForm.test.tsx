import { stubFormWorker } from './formWorker.test-helper';
import { DraftNavigation } from '../hooks/useDraftGuard';
import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Link, RouterProvider, MemoryRouter, Route, Routes } from 'react-router-dom';
import LiveForm from './LiveForm';
import { FORM_LAUNCH_PROTOCOL_VERSION } from 'core';

const definition = {
  id: 'section-v1', name: 'Anamnese', version: '1.0.0', locales: { de: {} }, bindings: {},
  sourceTemplates: [{ alias: 'demo', id: 'demo.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  settings: { runtime: { autosaveEnabled: false } },
  layout: { type: 'form', children: [{
    type: 'input-text', id: 'notes', label: 'Notiz',
    binding: { templateAlias: 'demo', path: '/content/data/items[at0001]', rmType: 'DV_TEXT' },
  }] },
};
const session = {
  id: 'draft', formId: definition.id, patientId: 'patient', mode: 'create',
  status: 'in_progress', values: { notes: 'Anfang' }, revision: 3,
  lifecycleState: 'incomplete', runtimeContext: { aql: {}, codeFunctions: [] },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function openForm(write: (url: string, body: Record<string, unknown>) => Promise<Response>, query = 'sessionId=draft', scripted = false) {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (init?.body) return write(input, JSON.parse(String(init.body)));
    if (input.endsWith('/form-sessions/draft')) return json(session);
    if (input.endsWith('/forms/section-v1')) return json({ ...definition, canonical_json: scripted ? { ...definition, formScript: { compiled: 'test' } } : definition });
    return json({});
  }));
  render(<MemoryRouter initialEntries={[`/live/section-v1?${query}&returnUrl=/patients/p`]}>
    <Routes>
      <Route path="/live/:parentId" element={<LiveForm />} />
      <Route path="/patients/p" element={<p>Patientenakte</p>} />
    </Routes>
  </MemoryRouter>);
  return screen.findByRole('textbox');
}

afterEach(() => vi.unstubAllGlobals());

it('pins the session schema and keeps edits typed while saving, then uses the acknowledged revision', async () => {
  let finish!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { finish = resolve; });
  const save = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(json({ ...session, revision: 5, values: { notes: 'B' } }));
  const input = await openForm(save);
  expect(screen.getAllByText('Anamnese')).toHaveLength(1);
  expect(input).toHaveValue('Anfang');
  fireEvent.change(input, { target: { value: 'A' } });
  fireEvent.click(screen.getByText('Entwurf speichern'));
  fireEvent.change(input, { target: { value: 'B' } });
  finish(json({ ...session, revision: 4, values: { notes: 'A' } }));
  await screen.findByText('Ungespeicherte Änderungen');
  expect(input).toHaveValue('B');
  fireEvent.click(screen.getByText('Entwurf speichern'));
  await screen.findByText(/Gespeichert um/);
  expect(save.mock.calls[1][1]).toMatchObject({ expectedRevision: 4, values: { notes: 'B' } });
});

it('keeps the editor mounted when finalization fails and supports retry', async () => {
  let attempts = 0;
  const input = await openForm(async url => {
    if (url.endsWith('/provider/submit')) {
      if (++attempts === 1) return json({ error: 'Dienst nicht erreichbar' }, 503);
      return json({ session: { ...session, lifecycleState: 'complete', status: 'submitted' } });
    }
    return json({ ...session, revision: 4 });
  });
  fireEvent.click(screen.getByText('Finalisieren'));
  await screen.findByText('Dienst nicht erreichbar');
  expect(input).toHaveValue('Anfang');
  fireEvent.click(screen.getByText('Finalisieren'));
  await screen.findByText('Finalisiert');
  expect(attempts).toBe(2);
});

it('stays on the draft when saving before navigation fails', async () => {
  const input = await openForm(async () => json({ error: 'Offline' }, 503));
  fireEvent.change(input, { target: { value: 'Lokal' } });
  fireEvent.click(screen.getByText('Zurück zur Übersicht'));
  fireEvent.click(screen.getByText('Entwurf speichern und verlassen'));
  await screen.findByText('Offline');
  expect(input).toHaveValue('Lokal');
  expect(screen.queryByText('Patientenakte')).toBeNull();
});

it('keeps both versions separate on conflict until an explicit reload', async () => {
  const input = await openForm(async () => json({ code: 'SESSION_REVISION_CONFLICT', error: 'Veraltet' }, 409));
  fireEvent.change(input, { target: { value: 'Lokal' } });
  fireEvent.click(screen.getByText('Entwurf speichern'));
  const reload = await screen.findByText('Lokale Änderungen verwerfen und neu laden');
  expect(input).toHaveValue('Lokal');
  expect(screen.getByText('Finalisieren')).toBeDisabled();
  fireEvent.click(reload);
  await waitFor(() => expect(input).toHaveValue('Anfang'));
});

it('reconciles a draft changed in another window without losing the own input', async () => {
  let saves = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const input = await openForm(async (_url, body) => {
    bodies.push(body);
    if (++saves === 1) return json({ code: 'SESSION_REVISION_CONFLICT', error: 'Veraltet' }, 409);
    return json({ ...session, revision: 8, values: body.values });
  });
  fireEvent.change(input, { target: { value: 'Lokal' } });
  fireEvent.click(screen.getByText('Entwurf speichern'));
  const compare = await screen.findByText('Änderungen vergleichen');
  const previous = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => (!init?.body && String(url).endsWith('/form-sessions/draft')
    ? json({ ...session, revision: 7, values: { notes: 'Anderes Fenster' } }) : previous(url, init)));
  fireEvent.click(compare);
  await screen.findByText('Anderes Fenster');
  expect(screen.getByText('von beiden geändert')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(/Meine Eingabe/));
  fireEvent.click(screen.getByText('Übernehmen und weiter bearbeiten'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(bodies[1]).toMatchObject({ values: { notes: 'Lokal' }, expectedRevision: 7 });
  expect(input).toHaveValue('Lokal');
  expect(screen.getByText('Finalisieren')).toBeEnabled();
});

it('keeps the decisions of a conflict when applying them fails', async () => {
  let saves = 0;
  const input = await openForm(async () => (++saves === 1
    ? json({ code: 'SESSION_REVISION_CONFLICT', error: 'Veraltet' }, 409) : json({ error: 'Dienst nicht erreichbar' }, 503)));
  fireEvent.change(input, { target: { value: 'Lokal' } });
  fireEvent.click(screen.getByText('Entwurf speichern'));
  const compare = await screen.findByText('Änderungen vergleichen');
  const previous = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => (!init?.body && String(url).endsWith('/form-sessions/draft')
    ? json({ ...session, revision: 7, values: { notes: 'Anderes Fenster' } }) : previous(url, init)));
  fireEvent.click(compare);
  fireEvent.click(await screen.findByLabelText(/Aktueller Stand/));
  fireEvent.click(screen.getByText('Übernehmen und weiter bearbeiten'));
  await screen.findByText('Dienst nicht erreichbar');
  expect(screen.getByLabelText(/Aktueller Stand/)).toBeChecked();
  expect(screen.getByText('Übernehmen und weiter bearbeiten')).toBeEnabled();
});

it('renders inline and only acknowledges the parent after staging its current values', async () => {
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal('parent', parent);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const save = vi.fn(async () => json({ ...session, revision: 4, values: { notes: 'Neu' } }));
  const input = await openForm(save, `sessionId=draft&hostOrigin=${encodeURIComponent(window.location.origin)}`);
  expect(screen.queryByText('Finalisieren')).toBeNull();
  expect(screen.queryByText('Anamnese')).toBeNull();
  fireEvent.change(input, { target: { value: 'Neu' } });
  const { port1, port2 } = new MessageChannel();
  const reply = vi.fn();
  port1.onmessage = event => reply(event.data);
  const command = (source: Window) => new MessageEvent('message', {
    source, origin: window.location.origin, ports: [port2],
    data: { protocolVersion: FORM_LAUNCH_PROTOCOL_VERSION, type: 'FORM_COMMAND', command: 'flush' },
  });
  act(() => { window.dispatchEvent(command(window)); });
  expect(save).not.toHaveBeenCalled();
  act(() => { window.dispatchEvent(command(window.parent)); });
  await waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(save).toHaveBeenCalledWith(expect.stringMatching(/form-sessions\/draft$/), expect.objectContaining({
    values: { notes: 'Neu' }, expectedRevision: 3,
  }));
  port1.close();
});

it('protects links and history navigation, including a failed save followed by retry', async () => {
  let offline = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return offline ? json({ error: 'Offline' }, 503) : json({ ...session, revision: 4, values: { notes: 'Lokal' } });
    }
    if (url.endsWith('/form-sessions/draft')) return json(session);
    if (url.endsWith('/forms/section-v1')) return json({ ...definition, canonical_json: definition });
    return json({});
  }));
  const router = createMemoryRouter([
    { path: '/patients', element: <p>Patientenakte</p> },
    { path: '/live/:parentId', element: <DraftNavigation><Link to="/patients">Übersicht</Link><LiveForm /></DraftNavigation> },
  ], { initialEntries: ['/patients', '/live/section-v1?sessionId=draft'] });
  render(<RouterProvider router={router} />);
  const input = await screen.findByDisplayValue('Anfang');
  fireEvent.change(input, { target: { value: 'Lokal' } });
  fireEvent.click(screen.getByText('Übersicht'));
  fireEvent.click(await screen.findByText('Weiter bearbeiten'));
  expect(input).toHaveValue('Lokal');
  await act(async () => { await router.navigate(-1); });
  fireEvent.click(await screen.findByText('Entwürfe speichern und verlassen'));
  await screen.findByText('Offene Änderungen konnten nicht gespeichert werden.');
  expect(input).toHaveValue('Lokal');
  expect(screen.queryByText('Patientenakte')).toBeNull();
  offline = false;
  fireEvent.click(screen.getByText('Entwürfe speichern und verlassen'));
  await screen.findByText('Patientenakte');
  router.dispose();
});

it.each(['external', 'single'])('honours beforeSubmit cancellation on %s submit', async mode => {
  const events = stubFormWorker();
  const write = vi.fn();
  const embedded = mode === 'external';
  if (embedded) {
    vi.stubGlobal('parent', { postMessage: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  }
  await openForm(write, 'sessionId=draft' + (embedded ? '&hostOrigin=' + encodeURIComponent(window.location.origin) : ''), true);
  if (embedded) {
    act(() => { window.dispatchEvent(new MessageEvent('message', {
      source: window.parent, origin: window.location.origin, data: { type: 'EXTERNAL_FORM_SUBMIT' },
    })); });
  } else fireEvent.click(screen.getByText('Finalisieren'));
  await screen.findByText('Freigabe fehlt');
  expect(events.slice(-3)).toEqual(['validate', 'onValidation', 'beforeSubmit']);
  expect(write).not.toHaveBeenCalled();
});

it.each([
  ['a new form', { mode: 'create' }, 'keine bekannt'],
  ['a copy of an earlier document', { mode: 'prefill', providerReference: 'doc::sys::1' }, 'keine bekannt'],
  ['an existing document', { mode: 'edit', providerReference: 'doc::sys::1', lifecycleState: 'complete' }, ''],
  ['a document only shown', { mode: 'view', providerReference: 'doc::sys::1', lifecycleState: 'complete' }, ''],
  ['a finalized form', { mode: 'create', status: 'submitted', lifecycleState: 'complete' }, ''],
])('shows the default of an empty field only for new input: %s', async (_case, record, expected) => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.endsWith('/form-sessions/draft')) return json({ ...session, values: {}, ...record });
    if (input.endsWith('/forms/section-v1')) {
      return json({ ...definition, canonical_json: { ...definition, layout: { type: 'form', children: [{ ...definition.layout.children[0], defaultValue: 'keine bekannt' }] } } });
    }
    return json({});
  }));
  render(<MemoryRouter initialEntries={['/live/section-v1?sessionId=draft']}>
    <Routes><Route path="/live/:parentId" element={<LiveForm />} /></Routes>
  </MemoryRouter>);
  expect((await screen.findAllByRole('textbox')).find((input) => input.closest('.clinical-fields'))).toHaveValue(expected);
});

it('shows what was stored once finalized, before the script gets afterSubmit and without starting it again', async () => {
  const events = stubFormWorker(false);
  const input = await openForm(async (url, body) => (url.endsWith('/provider/submit')
    ? json({ session: { ...session, status: 'submitted', lifecycleState: 'complete', values: { notes: 'Vom Server' }, runtimeContext: { aql: {}, codeFunctions: [] } } })
    : json({ ...session, revision: 4, values: body.values })), 'sessionId=draft', true);
  await waitFor(() => expect(events).toContain('afterLoad'));
  fireEvent.change(input, { target: { value: 'Eingabe' } });
  fireEvent.click(screen.getByText('Finalisieren'));
  await screen.findByText('Finalisiert');
  await waitFor(() => expect(events.at(-1)).toBe('afterSubmit'));
  expect(input).toHaveValue('Vom Server');
  expect(events.slice(-2)).toEqual(['final', 'afterSubmit']);
  expect(events.filter((event) => event === 'afterLoad')).toHaveLength(1);
});
