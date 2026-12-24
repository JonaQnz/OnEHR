import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TerminologySources } from './TerminologySources';

afterEach(() => vi.unstubAllGlobals());
const source = { id: 'icd10gm', label: 'ICD-10-GM', description: 'Amtlich', terms: { label: 'Downloadbedingungen des BfArM', url: 'https://www.bfarm.de/bedingungen' }, manual: { url: 'https://www.bfarm.de/downloads', hint: 'ICD-10-GM ClaML/XML (ZIP)' } };
const versions = [{ version: '2026', label: '2026', detail: '17 MB', stored: false }, { version: '2025', label: '2025', stored: true }];

function server(answers: { list?: unknown; versions?: () => Response; import?: () => Response }) {
  const sent: Array<{ url: string; type: string; body: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { sent.push({ url, type: (init.headers as any)['Content-Type'], body: init.body }); return answers.import!(); }
    if (url.includes('/versions')) return answers.versions ? answers.versions() : Response.json(versions);
    return Response.json(answers.list ?? { sources: [source], providers: [{ id: 'hapi-terminology', displayName: 'HAPI' }] });
  }));
  return sent;
}

it('downloads a version only after the terms were accepted', async () => {
  const sent = server({ import: () => Response.json({ version: '2026', conceptCount: 16500, notes: ['Vorabfassung'] }, { status: 201 }) });
  const onImported = vi.fn();
  render(<TerminologySources canImport onImported={onImported} />);
  fireEvent.click(await screen.findByText('Einspielen'));
  const start = await screen.findByText('Herunterladen und einspielen');
  expect(screen.getByLabelText(/Version/)).toHaveValue('2026');
  expect(start).toBeDisabled();
  expect(screen.getByText('Downloadbedingungen des BfArM')).toHaveAttribute('href', source.terms.url);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(start).toBeEnabled();
  fireEvent.change(screen.getByLabelText(/Version/), { target: { value: '2025' } });
  expect(start).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Version/), { target: { value: '2026' } });
  fireEvent.click(start);
  expect(await screen.findByRole('status')).toHaveTextContent('ICD-10-GM 2026 ist mit 16.500 Codes eingespielt');
  expect(screen.getByRole('status')).toHaveTextContent('Hinweis: Vorabfassung');
  expect(sent.map(({ url, body }) => [url.split('/terminology')[1], JSON.parse(body)])).toEqual([['/sources/icd10gm/import?provider=hapi-terminology', { version: '2026', acceptTerms: true }]]);
  expect(onImported).toHaveBeenCalledOnce();
});

it('still takes a file when the publisher cannot be reached', async () => {
  const sent = server({ versions: () => Response.json({ error: 'Das BfArM ist nicht erreichbar.' }, { status: 502 }), import: () => Response.json({ error: 'Keine ZIP-Datei.' }, { status: 400 }) });
  render(<TerminologySources canImport onImported={() => undefined} />);
  fireEvent.click(await screen.findByText('Einspielen'));
  expect(await screen.findByRole('alert')).toHaveTextContent('nicht erreichbar');
  expect(screen.getByText('Erneut abfragen')).toBeInTheDocument();
  const file = new File(['PK'], 'icd.zip');
  fireEvent.change(screen.getByLabelText('Katalogdatei'), { target: { files: [file] } });
  fireEvent.click(screen.getByText('Datei einspielen'));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Keine ZIP-Datei.'));
  expect(sent).toEqual([expect.objectContaining({ type: 'application/octet-stream', body: file })]);
});

it('explains a missing terminology server and stays away without a plugin or the right', async () => {
  server({ list: { sources: [source], providers: [] } });
  const view = render(<TerminologySources canImport onImported={() => undefined} />);
  expect(await screen.findByText(/fehlt ein Terminologieserver/)).toBeInTheDocument();
  expect(screen.queryByText('Einspielen')).toBeNull();
  view.unmount();
  server({});
  const reader = render(<TerminologySources canImport={false} onImported={() => undefined} />);
  expect(await screen.findByText('ICD-10-GM')).toBeInTheDocument();
  expect(screen.queryByText('Einspielen')).toBeNull();
  reader.unmount();
  server({ list: { sources: [], providers: [] } });
  const { container } = render(<TerminologySources canImport onImported={() => undefined} />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});
