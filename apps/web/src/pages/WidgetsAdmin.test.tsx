import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WidgetsAdmin from './WidgetsAdmin';

const renderPage = () => render(<MemoryRouter><WidgetsAdmin /></MemoryRouter>);

function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as Response;
}

const storedQuery = {
  id: 'aql-1', packageName: 'org.example', name: 'vitals', description: '', enabled: true, ehrbaseVersion: '1.0.0',
  query: 'SELECT o/data/value/magnitude AS pulse, o/data/time/value FROM EHR e CONTAINS OBSERVATION o WHERE e/ehr_id/value = $ehr_id',
};

function stubApi() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/widgets')) return jsonResponse({ widgets: [] });
    if (url.endsWith('/functions/aql')) return jsonResponse({ functions: [storedQuery] });
    if (url.endsWith('/plugins/widget-packages')) return jsonResponse({ packages: [] });
    if (url.endsWith('/patients')) return jsonResponse([]);
    if (url.endsWith('/config/preview-defaults')) return jsonResponse({ defaultEhrId: '' });
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function pickStoredQuery() {
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: /Stored Query von EHRbase wählen/ }));
  fireEvent.click(await screen.findByRole('option', { name: /vitals/ }));
}

const mappingSlot = (label: string) => screen.getByText(label, { selector: '.wa-mapping-slot span' }).parentElement as HTMLElement;

describe('WidgetsAdmin column mapping', () => {
  it('lists aliased and technical columns and maps a role with one click', async () => {
    stubApi();
    await pickStoredQuery();

    // The second column has no alias: EHRbase names it by its position.
    const table = screen.getByRole('table', { name: 'AQL-Ergebnisspalten' });
    expect(within(table).getByText('pulse')).toBeInTheDocument();
    expect(within(table).getByText('#1')).toBeInTheDocument();
    expect(within(table).getByText('technisch')).toBeInTheDocument();

    const [pulseRow, timeRow] = within(table).getAllByRole('row');
    fireEvent.click(within(pulseRow).getByRole('button', { name: 'pulse als Wert verwenden' }));
    fireEvent.click(within(timeRow).getByRole('button', { name: '#1 als Zeit verwenden' }));
    expect(within(mappingSlot('Wert')).getByText('pulse')).toBeInTheDocument();
    expect(within(mappingSlot('Zeit')).getByText('#1')).toBeInTheDocument();

    // Clicking the active role again clears it.
    fireEvent.click(within(pulseRow).getByRole('button', { name: 'Wert entfernen (pulse)' }));
    expect(within(mappingSlot('Wert')).getByText('—')).toBeInTheDocument();
  });

  it('naming a technical column rewrites the AQL and moves its mapping to the alias', async () => {
    stubApi();
    await pickStoredQuery();
    const table = screen.getByRole('table', { name: 'AQL-Ergebnisspalten' });
    const timeRow = within(table).getAllByRole('row')[1];
    fireEvent.click(within(timeRow).getByRole('button', { name: '#1 als Zeit verwenden' }));

    fireEvent.click(within(timeRow).getByRole('button', { name: 'Alias vergeben für #1' }));
    const input = screen.getByLabelText('Alias für Spalte #1');
    fireEvent.change(input, { target: { value: 'measuredAt' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(within(mappingSlot('Zeit')).getByText('measuredAt')).toBeInTheDocument();
    expect(screen.getByText(/geändert · Speichern legt neue Version an/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /AQL anzeigen/ }));
    expect((screen.getByLabelText('AQL') as HTMLTextAreaElement).value).toContain('o/data/time/value AS measuredAt FROM');
  });

  it('keeps Speichern disabled until a data source is chosen', async () => {
    stubApi();
    renderPage();
    const save = await screen.findByRole('button', { name: /Speichern/ });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Stored Query von EHRbase wählen/ }));
    fireEvent.click(await screen.findByRole('option', { name: /vitals/ }));
    expect(save).toBeEnabled();
  });
});

describe('WidgetsAdmin actions', () => {
  const query = { ...storedQuery, query: 'SELECT c/uid/value AS uid, c/name/value AS name FROM EHR e CONTAINS COMPOSITION c' };
  const forms = [
    { id: 'old', parent_id: 'line', name: 'Diagnose', version: '1.0.0', status: 'archived', kind: 'form' },
    { id: 'new', parent_id: 'line', name: 'Diagnose', version: '1.1.0', status: 'published', kind: 'form' },
    { id: 'admission', name: 'Aufnahmediagnose', version: '2.0.0', status: 'published', kind: 'form' },
    { id: 'host', name: 'Aufnahme', version: '1.0.0', status: 'published', kind: 'composition' },
  ];
  function stub(widgets: unknown[] = [], fields: Record<string, unknown[]> = {}) {
    const fetchMock = stubApi();
    const base = fetchMock.getMockImplementation()!;
    const saved: any[] = [];
    fetchMock.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/widgets')) { saved.push(JSON.parse(init.body as string)); return jsonResponse({ id: 'w', ...saved[0] }); }
      if (url.endsWith('/widgets')) return jsonResponse({ widgets });
      if (url.endsWith('/functions/aql')) return jsonResponse({ functions: [query] });
      if (url.includes('/forms?')) return jsonResponse(forms);
      const form = url.match(/\/forms\/([^/?]+)$/)?.[1];
      if (form) return jsonResponse({ id: form, canonical_json: { layout: { type: 'form', children: fields[form] || [] }, locales: {} } });
      return base(input);
    }) as typeof base);
    return saved;
  }

  it('suggests the UID column, asks for a form section and saves both', async () => {
    const saved = stub();
    await pickStoredQuery();
    fireEvent.click(screen.getByRole('checkbox', { name: /Bearbeiten/ }));
    expect(screen.getByText(/zu welchem Formularteil/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Speichern/ })).toBeDisabled();
    const target = screen.getByLabelText('Formular der Dokumente');
    expect(within(target).queryByText(/Aufnahme ·/)).toBeNull();
    expect(within(target).queryByText(/1\.0\.0/)).toBeNull();
    fireEvent.change(target, { target: { value: 'new' } });
    expect(screen.getByLabelText('Dokument-UID')).toHaveValue('uid');
    fireEvent.click(screen.getByRole('button', { name: /Speichern/ }));
    await screen.findByText(/Widget gespeichert/);
    expect(saved[0].configuration.actions).toEqual({ formId: 'new', edit: true, referenceColumn: 'uid' });
  });

  it('maps the fields of a document onto a new one and names what is missing', async () => {
    const field = (id: string, extra = {}) => ({ id, name: id, label: id, type: 'input-text', ...extra });
    const saved = stub([], { new: [field('Diagnose'), field('Notiz')], admission: [field('Diagnose', { required: true }), field('Rolle', { required: true }), field('Fall')] });
    await pickStoredQuery();
    fireEvent.click(screen.getByRole('checkbox', { name: /Übernehmen/ }));
    fireEvent.change(screen.getByLabelText('Formular der Dokumente'), { target: { value: 'new' } });
    expect(screen.getByRole('button', { name: /Speichern/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Übernehmen in'), { target: { value: 'admission' } });
    expect(await screen.findByText(/Pflichtfeld „Diagnose“ ist nicht zugeordnet/)).toHaveTextContent('Pflichtfeld „Rolle“');
    fireEvent.click(screen.getByRole('button', { name: 'Gleiche Felder zuordnen (1)' }));
    expect(screen.getByLabelText('Wert für Diagnose')).toHaveValue('from:Diagnose');
    fireEvent.change(screen.getByLabelText('Wert für Rolle'), { target: { value: 'fixed' } });
    fireEvent.change(screen.getByLabelText('Fester Wert für Rolle'), { target: { value: 'Aufnahmediagnose' } });
    expect(screen.queryByText(/bleibt gesperrt/)).toBeNull();
    expect(screen.queryByLabelText('Wert für Fall')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alle 3 Felder zeigen' }));
    fireEvent.change(screen.getByLabelText('Wert für Fall'), { target: { value: 'case' } });
    fireEvent.click(screen.getByRole('button', { name: /Speichern/ }));
    await screen.findByText(/Widget gespeichert/);
    expect(saved[0].configuration.actions).toEqual({ formId: 'new', referenceColumn: 'uid', take: { formId: 'admission', fields: [
      { to: 'Diagnose', from: 'Diagnose' }, { to: 'Rolle', value: 'Aufnahmediagnose' }, { to: 'Fall', fromCase: true },
    ] } });
  });

  it('shows the published version of a form that was republished since', async () => {
    stub([{ id: 'w1', name: 'Diagnosen', description: '', aqlFunctionId: 'aql-1', enabled: true, configuration: { display: 'table', valueColumn: 'name', actions: { formId: 'old', create: true } } }]);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Diagnosen/ }));
    expect(await screen.findByDisplayValue('Diagnose · 1.1.0')).toBeInTheDocument();
    expect(screen.queryByLabelText('Dokument-UID')).toBeNull();
  });
});
