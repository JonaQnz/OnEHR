import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Plugins from './Plugins';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const icd = { packageName: 'formbuilder-plugin-icd10gm', label: 'ICD-10-GM-Import (BfArM)', description: 'Lädt die ICD-10-GM', version: '1.0.0', category: 'Terminologie',
  permissions: ['network:request'], requires: [{ type: 'terminologyProvider', capability: 'import', plugin: 'formbuilder-plugin-hapi-terminology' }], openAt: '/terminology' };
const hapi = { packageName: 'formbuilder-plugin-hapi-terminology', label: 'Terminologieserver', description: 'HAPI', version: '1.0.0', category: 'Terminologie', permissions: ['network:request'], services: ['HAPI-FHIR-Server'] };
const scores = { packageName: 'formbuilder-plugin-clinical-scores', label: 'Klinische Scores', version: '1.0.0', category: 'Berechnung', permissions: [], builtIn: true };

function server({ plugins = [] as object[], file = '', repository = '' } = {}) {
  const on = new Set<string>();
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/config/hub')) return Response.json({ sources: plugins.length ? [{ name: 'Klinik', url: 'https://example.org/hub/registry.json' }] : [], submissionRepository: repository });
    if (url.endsWith('/registry.json')) return Response.json({ schema: 1, packages: [], plugins });
    if (url.startsWith('https://example.org/hub/')) return new Response(file);
    if (url.endsWith('/source')) return Response.json({ format: 'onehr.plugin', formatVersion: 1, files: [{ path: 'package.json', content: '{}' }] });
    if (init?.method === 'POST') {
      const { packageName } = JSON.parse(String(init.body));
      if (url.endsWith('/load')) on.add(packageName); else on.delete(packageName);
      sent.push(`${url.split('/plugins')[1]} ${packageName}`);
    }
    return Response.json({ packages: [icd, hapi, scores].map((item) => ({ ...item, enabled: on.has(item.packageName) })),
      contributions: on.has(hapi.packageName) ? [{ pluginId: 'hapi', extensionPoint: 'terminology', key: 'hapi', capabilities: ['search', 'import'] }] : [] });
  }));
  render(<MemoryRouter><Plugins /></MemoryRouter>);
  return sent;
}
const card = async (name: string) => within((await screen.findByRole('heading', { name })).closest('article')!);

it('shows rights and missing dependencies before a plugin is switched on', async () => {
  const sent = server();
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  expect(sent).toEqual([]);
  expect(screen.getByText('Andere Server im Netzwerk oder Internet aufrufen')).toBeInTheDocument();
  expect(screen.getByText('Fehlt')).toBeInTheDocument();

  fireEvent.click(screen.getByText('Terminologieserver ansehen'));
  expect(screen.getByText('HAPI-FHIR-Server')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Rechte bestätigen und einschalten'));
  expect(await screen.findByText('Terminologieserver wurde eingeschaltet.')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Zurück'));

  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  expect(screen.getByText('Vorhanden')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Rechte bestätigen und einschalten'));
  expect(await screen.findByText('Einrichten und benutzen')).toHaveAttribute('href', '/terminology');
  fireEvent.click(screen.getByText('Zurück'));

  fireEvent.click((await card(hapi.label)).getByText('Ausschalten'));
  expect(await screen.findByText('Abhängigkeit fehlt, siehe Details.')).toBeInTheDocument();
  expect(sent).toEqual([`/load ${hapi.packageName}`, `/load ${icd.packageName}`, `/unload ${hapi.packageName}`]);
});

it('offers no switch for functions that are part of the app', async () => {
  server();
  const entry = await card(scores.label);
  expect(entry.getByText('Fest eingebaut')).toBeInTheDocument();
  fireEvent.click(entry.getByText('Details'));
  expect(screen.queryByText(/einschalten$/i)).toBeNull();
});

const offer = (over: object) => ({ packageName: 'formbuilder-plugin-labor', name: 'Laborwerte', version: '1.2.0', description: 'Labor', category: 'Daten', permissions: ['ehrbase:read'],
  requires: [], services: [], author: 'Klinik', license: 'MIT', language: 'DE', ...over });

it('lists hub plugins and updates, hands out the checked file and never installs it', async () => {
  const { webcrypto, createHash } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const file = '{"format":"onehr.plugin"}';
  const hash = (text: string) => { const sha256 = createHash('sha256').update(text).digest('hex'); return { sha256, file: sha256 + '.json' }; };
  URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const sent = server({ file, plugins: [offer(hash(file)), offer({ ...hash('changed'), packageName: icd.packageName, name: 'ICD', version: '1.10.0' })] });

  expect((await card(icd.label)).getByText('Version 1.10.0 im Hub')).toBeInTheDocument();
  fireEvent.click((await card('Laborwerte')).getByText('Details'));
  expect(screen.getByText('Daten aus EHRbase lesen')).toBeInTheDocument();
  expect(screen.getByText(/add-plugin.mjs formbuilder-plugin-labor-1.2.0.json --sha256/)).toBeInTheDocument();
  expect(screen.queryByText(/einschalten$/i)).toBeNull();
  fireEvent.click(screen.getByText('Plugin-Datei herunterladen'));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByText('Zurück'));
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  expect(screen.getByText(/ --replace$/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Plugin-Datei herunterladen'));
  expect(await screen.findByText(/stimmt nicht mit der Prüfsumme/)).toBeInTheDocument();
  expect(click).toHaveBeenCalledOnce();
  expect(sent).toEqual([]);
});

it('keeps working when a catalogue is broken', async () => {
  server({ plugins: [offer({ sha256: 'x', file: 'https://other.invalid/x.json' })] });
  expect(await screen.findByText('Quelle nicht verfügbar oder ungültig · Klinik')).toBeInTheDocument();
  expect(await card(icd.label)).toBeTruthy();
});

it('prepares a submission as a file and links to the GitHub folder', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  server({ repository: 'klinik/hub' });
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  fireEvent.click(screen.getByText('Für den Hub vorbereiten'));
  for (const label of ['Autor oder Organisation', 'Lizenz']) fireEvent.change(screen.getByLabelText(label), { target: { value: 'Test' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Einreichung herunterladen'));
  expect(await screen.findByText('Datei auf GitHub einreichen ↗')).toHaveAttribute('href', 'https://github.com/klinik/hub/upload/main/submissions');
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  expect(JSON.parse(await blob.text())).toMatchObject({ metadata: { author: 'Test', license: 'Test', language: 'DE' }, plugin: { format: 'onehr.plugin' } });
});
