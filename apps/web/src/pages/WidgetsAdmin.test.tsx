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
