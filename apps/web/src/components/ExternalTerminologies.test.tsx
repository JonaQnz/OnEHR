import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExternalTerminologies } from './ExternalTerminologies';

afterEach(() => vi.unstubAllGlobals());
const icd = { key: 'icd', providerId: 'hapi-terminology', label: 'ICD-10-GM', namespace: 'http://fhir.de/icd', bindingId: 'http://fhir.de/vs/icd', state: 'missing', canImport: true, usedBy: ['Hauptdiagnose', 'Nebendiagnose'] };
const file = (content: BlobPart, name: string) => new File([content], name);

it('uploads a missing terminology after a preview, under the address the forms use', async () => {
  let stored = false;
  const sent: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json([stored ? { ...icd, state: 'available', version: '2026' } : icd]);
    sent.push(JSON.parse(String(init.body))); stored = true;
    return Response.json({ conceptCount: 2, version: '2026' }, { status: 201 });
  }));
  render(<ExternalTerminologies canUpload />);
  expect(await screen.findByText('Fehlt noch')).toBeInTheDocument();
  expect(screen.getByText('Verwendet in: Hauptdiagnose, Nebendiagnose')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Hochladen'));
  const input = screen.getByLabelText(/Datei mit den Codes/);

  fireEvent.change(input, { target: { files: [file('a;b;c;d;e', 'x.csv')] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('Spalten');

  // "code;text", then "I10;Bösartige Hypertonie" in the Windows encoding.
  const windows = Uint8Array.from('code;text\nI10;B\u00f6sartige Hypertonie\nE11;Diabetes', (char) => char.charCodeAt(0));
  fireEvent.change(input, { target: { files: [file(windows, 'icd10gm2026.csv')] } });
  expect(await screen.findByText('2 Codes erkannt.')).toBeInTheDocument();
  expect(screen.getByText(/Bösartige Hypertonie/)).toBeInTheDocument();
  expect(screen.getByLabelText(/Version/)).toHaveValue('2026');
  fireEvent.click(screen.getByText('Hochladen'));
  expect(await screen.findByText('Vorhanden')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('ICD-10-GM 2026 ist mit 2 Codes hochgeladen');
  expect(sent).toEqual([{ namespace: icd.namespace, bindingId: icd.bindingId, label: 'ICD-10-GM', version: '2026', concepts: [{ code: 'I10', display: 'Bösartige Hypertonie' }, { code: 'E11', display: 'Diabetes' }] }]);
  expect(screen.getByText('Neue Version')).toBeInTheDocument();
});

it('shows the state without an upload to those who may not publish', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([icd])));
  render(<ExternalTerminologies canUpload={false} />);
  expect(await screen.findByText('Fehlt noch')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('Hochladen')).toBeNull());
});
