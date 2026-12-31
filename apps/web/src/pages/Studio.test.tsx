import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DraftNavigation } from '../hooks/useDraftGuard';
import FormExport from './FormExport';
import Dashboard from './Dashboard';
import TerminologyAdmin from './TerminologyAdmin';
import FunctionsAdmin from './FunctionsAdmin';
import PatientList from './patients/PatientList';
import LiveForms from './LiveForms';

const permissions = ['form.execute'];
vi.mock('../App', () => ({ useAuth: () => ({ permissions }) }));
afterEach(() => { vi.unstubAllGlobals(); permissions.splice(1); });
const json = (data: unknown) => new Response(JSON.stringify(data));
function mount(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: '/', element: <DraftNavigation>{page}</DraftNavigation> }]);
  render(<RouterProvider router={router} />);
}
const catalog = (label: string) => ({ label, terminologyId: label, bindingId: 'urn:' + label, status: 'draft' });
const provider = { id: 'local', displayName: 'Lokal', capabilities: ['manage'] };
const form = (id: string, status: string) => ({
  id, status, name: id, parent_id: 'group', updatedAt: '2026-01-01', createdAt: status === 'deleted' ? '2026-01-02' : '2026-01-01',
  canonical_json: { extensions: { 'watehr.composition': {} } },
});

it('ignores a late response and protects an unsaved concept when switching catalogs', async () => {
  let finish!: (response: Response) => void;
  const late = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/providers')) return json([provider]);
    if (url.includes('/Alpha/concepts')) return late.then(response => response.clone());
    if (url.includes('/Beta/concepts')) return json([{ code: 'B', display: 'Beta-Wert' }]);
    return json(['Alpha', 'Beta'].map(catalog));
  }));
  mount(<TerminologyAdmin />);
  fireEvent.click(await screen.findByText('Alpha'));
  fireEvent.click(screen.getByText('Beta'));
  await screen.findByText('Beta-Wert');
  await act(async () => finish(json([{ code: 'A', display: 'Alpha-Wert' }])));
  expect(screen.queryByText('Alpha-Wert')).toBeNull();
  fireEvent.change(screen.getByLabelText('Konzepte durchsuchen'), { target: { value: 'xyz' } });
  expect(screen.queryByText('Beta-Wert')).toBeNull();
  fireEvent.change(screen.getByPlaceholderText('Code'), { target: { value: 'neu' } });
  fireEvent.click(screen.getByText('Alpha'));
  fireEvent.click(screen.getByText('Weiter bearbeiten'));
  expect(screen.getByDisplayValue('neu')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Alpha'));
  fireEvent.click(screen.getByText('Änderungen verwerfen und verlassen'));
  await screen.findByText('Alpha-Wert');
});

it('keeps the active version visible and hides designer actions for read-only users', async () => {
  vi.stubGlobal('fetch', async (url: string) => json(url.endsWith('/forms') ? [form('Aktuell', 'published'), form('Alt', 'deleted')] : []));
  mount(<Dashboard />);
  await screen.findByText('Aktuell');
  expect(screen.queryByText('Neuer Entwurf')).toBeNull();
  expect(screen.queryByText('Importieren')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Papierkorb' }));
  expect(screen.getByText('Alt')).toBeInTheDocument();
  expect(screen.queryByText('Wiederherstellen')).toBeNull();
});

it('allows editing without showing publication or deletion to designers', async () => {
  permissions.push('form.design');
  vi.stubGlobal('fetch', async (url: string) => json(url.endsWith('/forms') ? [form('Test', 'draft')] : []));
  mount(<Dashboard />);
  await screen.findByText('Bearbeiten');
  expect(screen.queryByTitle('Veröffentlichen')).toBeNull();
  expect(screen.queryByTitle('Löschen')).toBeNull();
  fireEvent.click(screen.getByText('Neues Formular'));
  expect(await screen.findByText('Formular erstellen')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Baustein'));
  expect(screen.getByText('Baustein erstellen')).toBeInTheDocument();
});

it('requires confirmation before publishing and allows cancellation', async () => {
  permissions.push('form.design', 'form.publish');
  const fetcher = vi.fn(async (url: string) => json(url.endsWith('/forms') ? [form('Test', 'draft')] : []));
  vi.stubGlobal('fetch', fetcher);
  mount(<Dashboard />);
  fireEvent.click(await screen.findByTitle('Veröffentlichen'));
  fireEvent.click(await screen.findByText('Abbrechen'));
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/publish'))).toBe(false);
});

it('names the fields whose answers stay in onEHR before publishing, in the drafts published along too', async () => {
  permissions.push('form.design', 'form.publish');
  const field = (id: string, label: string, bound = false) => ({ type: 'input-text', id, label, ...(bound && { binding: { path: '/content[at0001]/value', flatPath: 'a/' + id, rmType: 'DV_TEXT' } }) });
  const layout = (...children: unknown[]) => ({ extensions: { 'watehr.composition': {} }, layout: { type: 'form', children } });
  const rows = [
    { ...form('Besuch', 'draft'), canonical_json: layout(field('notiz', 'Interne Notiz')) },
    { ...form('Block', 'draft'), parent_id: 'Block', canonical_json: { ...layout(field('befund', 'Befund', true), field('rueckruf', 'Rückruf'), field('summe', 'Summe')), extensions: {}, formScript: { source: 'form.computed("summe", {})' } } },
    { ...form('Fertig', 'draft'), parent_id: 'Fertig', canonical_json: layout(field('befund', 'Befund', true)) },
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url.endsWith('/forms') ? rows : url.endsWith('/Besuch/unpublished-parts') ? [{ id: 'Block', name: 'Block' }] : [])));
  mount(<Dashboard />);
  const [besuch, fertig] = await screen.findAllByTitle('Veröffentlichen');
  fireEvent.click(besuch!);
  expect((await screen.findByText(/Ohne Bindung an openEHR/)).textContent).toContain('Ohne Bindung an openEHR: „Rückruf“, „Interne Notiz“. Diese');
  fireEvent.click(screen.getByText('Abbrechen'));
  fireEvent.click(fertig!);
  await screen.findByText('„Fertig“ veröffentlichen?');
});

it('publishes the drafts a form is built from together with it, blocks first', async () => {
  permissions.push('form.design', 'form.publish');
  const rows = [form('Besuch', 'draft'), { ...form('Block', 'draft'), parent_id: 'Block', canonical_json: {} }];
  const fetcher = vi.fn(async (url: string) => json(url.endsWith('/forms') ? rows : url.endsWith('/unpublished-parts') ? [{ id: 'Block', name: 'Block' }] : url.endsWith('/publish') ? {} : []));
  vi.stubGlobal('fetch', fetcher);
  mount(<Dashboard />);
  fireEvent.click(await screen.findByTitle('Veröffentlichen'));
  expect(await screen.findByText(/verwendet einen Baustein, der noch ein Entwurf ist: „Block“/)).toBeInTheDocument();
  fireEvent.click(document.querySelector('dialog .btn:last-child')!);
  await screen.findByText(/„Besuch“ ist veröffentlicht/);
  expect(fetcher.mock.calls.map(([url]) => url).filter(url => url.endsWith('/publish')).map(url => url.split('/').at(-2))).toEqual(['Block', 'Besuch']);
});

it('retains the function edit when a switch is cancelled', async () => {
  vi.stubGlobal('fetch', async () => json({ functions: [] }));
  mount(<FunctionsAdmin />);
  fireEvent.click(screen.getByTitle('Neue Code-Funktion'));
  fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'modul' } });
  fireEvent.click(screen.getByTitle('Neue Code-Funktion'));
  fireEvent.click(screen.getByText('Weiter bearbeiten'));
  expect(screen.getByDisplayValue('modul')).toBeInTheDocument();
});

it('keeps live forms usable without links to protected resources', async () => {
  vi.stubGlobal('fetch', async () => json({ totals: {}, forms: [{
    ...form('Besuch', 'published'), kind: 'composition', sections: [], templates: [{templateId:'Untersuchung'}],
    widgets: [], usedBy: [], publishedAt: '2026-01-01', usage: { sessions: 0, submitted: 0, patients: 0, inProgress: 0, lastUsedAt: null },
  }] }));
  mount(<LiveForms />);
  await screen.findByText('Besuch');
  expect(screen.queryByText('Bearbeiten')).toBeNull();
  expect(screen.queryByRole('link', {name:'Untersuchung'})).toBeNull();
  expect(screen.getByText('Öffnen')).toBeInTheDocument();
});

it('finds patients by German date and full name', async () => {
  vi.stubGlobal('fetch', async (url: string) => json(url.endsWith('/patients') ? [{
    id: 'demo', firstName: 'Lina', lastName: 'Test', birthDate: '2000-03-20',
    patientId: 'A', ehrId: 'example', hasPersonArchetype: true,
  }] : {}));
  mount(<PatientList />);
  await screen.findByText('Lina Test');
  const input = screen.getByLabelText('Patienten durchsuchen');
  for (const value of ['20.03.2000', 'lina test', '2000-03-20']) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText('Lina Test')).toBeInTheDocument();
  }
  fireEvent.change(input, { target: { value: '01.01.2000' } });
  expect(screen.queryByText('Lina Test')).toBeNull();
});

it('never offers an HTTP error as a downloadable backup', async () => {
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/full')
    ? new Response(JSON.stringify({message: 'Sicherung nicht verfügbar'}), {status: 503})
    : json({name: 'Demo'}));
  render(<RouterProvider router={createMemoryRouter([{path:'/forms/:id/export', element:<FormExport />}],
    { initialEntries: ['/forms/demo/export'] })} />);
  await screen.findByText('Sicherung nicht verfügbar');
  expect(screen.getByText('Sicherung herunterladen')).toBeDisabled();
  expect(screen.getAllByText('Herunterladen')[0]).toBeEnabled();
});

it('checks direct catalog usage on demand and distinguishes providers', async () => {
  const field = (providerId: string) => ({ id: 'value', type: 'input-text', codeMappings: {
    enabled: true, terminologies: [{providerId, bindingId: 'urn:Alpha'}],
  } });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/providers')) return json([provider]);
    if (url.endsWith('/forms')) return json(['local', 'external'].map(name => ({
      id: name, name, version: '1', canonical_json: { layout: {type: 'container', children: [field(name)]} },
    })));
    if (url.includes('/concepts')) return json([]);
    return json([catalog('Alpha')]);
  });
  mount(<TerminologyAdmin />);
  fireEvent.click(await screen.findByText('Alpha'));
  fireEvent.click(screen.getByText('Verwendung in Formularen prüfen'));
  await screen.findByText('local · v1');
  expect(screen.queryByText('external · v1')).toBeNull();
});

it('opens the record of a new patient when no master data form is published, else the chosen form', async () => {
  localStorage.removeItem('defaultPatientFormId');
  let published: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => json(url.includes('/forms?') ? published : init?.method === 'POST' ? { patient: { id: 'p1', patientId: 'LIVE-1' } } : []));
  const create = async () => {
    const router = createMemoryRouter([{ path: '/patients', element: <PatientList /> }, { path: '*', element: <p>Ziel</p> }], { initialEntries: ['/patients'] });
    const view = render(<RouterProvider router={router} />);
    if (published.length) {
      fireEvent.click(await screen.findByTitle('Einstellungen'));
      await screen.findByText(/Aufnahme \(1\.0\.0\)/);
      fireEvent.change(screen.getByLabelText('Formular nach dem Anlegen'), { target: { value: 'line' } });
    }
    fireEvent.click(await screen.findByText('Patient anlegen'));
    for (const [label, value] of [['Vorname *', 'Erika'], ['Nachname *', 'Testfrau'], ['Patienten-ID *', 'LIVE-1']]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByText(published.length ? 'Speichern & „Aufnahme“ öffnen' : 'Speichern'));
    await screen.findByText('Ziel');
    view.unmount();
    return router.state.location.pathname;
  };
  expect(await create()).toBe('/patients/p1');
  published = [{ id: 'v2', parent_id: 'line', name: 'Aufnahme', version: '1.0.0', kind: 'composition' }];
  expect(await create()).toBe('/compositions/v2');
});
