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
  fireEvent.click(screen.getByText('Abbrechen'));
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/publish'))).toBe(false);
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
