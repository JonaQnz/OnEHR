import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Plugins from './Plugins';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const icd = { packageName: 'formbuilder-plugin-icd10gm', label: 'ICD-10-GM-Import (BfArM)', description: 'Lädt die ICD-10-GM', version: '1.0.0', category: 'Terminologie',
  permissions: ['network:request'], requires: [{ type: 'terminologyProvider', capability: 'import', plugin: 'formbuilder-plugin-hapi-terminology' }], openAt: '/terminology' };
const hapi = { packageName: 'formbuilder-plugin-hapi-terminology', label: 'Terminologieserver', description: 'HAPI', version: '1.0.0', category: 'Terminologie', permissions: ['network:request'],
  services: [{ name: 'HAPI-FHIR-Server', text: 'Mit Docker starten', check: 'terminology' }], provides: ['Codesuche'], steps: ['Server starten'] };
const scores = { packageName: 'formbuilder-plugin-clinical-scores', label: 'Klinische Scores', version: '1.0.0', category: 'Berechnung', permissions: [], builtIn: true };

const bodies: Record<string, unknown>[] = [];
function server({ local = [] as Record<string, unknown>[], plugins = [] as object[], file = '', repository = '', broken = '', health = 'ok' } = {}) {
  const on = new Set<string>();
  const sent: string[] = [];
  bodies.length = 0;
  let submission: Record<string, unknown> | undefined;
  let packages: Record<string, unknown>[] = [icd, hapi, scores];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/config/plugin-hub')) return Response.json({ sources: plugins.length ? [{ name: 'Klinik', url: 'https://example.org/hub/registry.json' }] : [], submissionRepository: repository });
    if (url.endsWith('/config/check/terminology')) return Response.json({ state: health });
    if (url.endsWith('/registry.json')) return Response.json({ schema: 1, packages: [], plugins });
    if (url.startsWith('https://example.org/hub/')) return new Response(file);
    if (url.endsWith('/source')) return Response.json({ format: 'onehr.plugin', formatVersion: 1, files: [{ path: 'package.json', content: '{}' }, { path: 'screenshots/a.png', content: 'iVBORw0KGgoAAAA', encoding: 'base64' }] });
    if (url.includes('/plugin-hub')) {
      const body = init?.body && JSON.parse(String(init.body));
      if (url.endsWith('/install')) {
        const item = local.find((entry) => url.includes(`/${entry.id}/`))!;
        if (item.packageName === broken) return Response.json({ error: 'Auf diesem Server fehlt: x' }, { status: 422 });
        packages = [...packages.filter((entry) => entry.packageName !== item.packageName), { ...item, label: item.name, fromHub: true }];
        sent.push(`install ${item.packageName} ${item.version}`);
        return Response.json({ packages: packages.map((entry) => ({ ...entry, enabled: on.has(String(entry.packageName)) })), contributions: [] }, { status: 201 });
      }
      if (url.endsWith('/decision')) { submission = { ...submission, ...body }; sent.push(`decision ${body.status}`); return Response.json({ status: body.status }); }
      if (body) { bodies.push(body); submission = { ...offer({}), id: 'a1', mine: true, status: 'pending', submittedAt: '2026-12-24T10:00:00Z', sha256: 'f00' }; sent.push('submit ' + (body.packageName || body.plugin.format)); return Response.json({ id: 'a1' }, { status: 201 }); }
      if (url.endsWith('/a1')) return Response.json({ plugin: { files: [{ path: 'src/index.ts', content: 'export const labor = 1;' }] } });
      const own = local.find((entry) => url.endsWith('/' + entry.id));
      if (own) return Response.json({ plugin: { files: [{ path: 'package.json', content: own.packageName === 'formbuilder-plugin-karte' ? '{"exports":{"./frontend":"./src/frontend.tsx"}}' : '{}' }] } });
      return Response.json({ canReview: true, items: [...local, ...(submission ? [submission] : [])] });
    }
    if (init?.method === 'DELETE') { packages = packages.filter((entry) => !url.endsWith('/' + entry.packageName)); sent.push('remove'); }
    if (init?.method === 'POST') {
      const { packageName } = JSON.parse(String(init.body));
      if (packageName === broken) return Response.json({ error: 'startet nicht' }, { status: 400 });
      if (url.endsWith('/load')) on.add(packageName); else on.delete(packageName);
      sent.push(`${url.split('/plugins')[1]} ${packageName}`);
    }
    return Response.json({ packages: packages.map((item) => ({ ...item, enabled: on.has(String(item.packageName)) })),
      contributions: on.has(hapi.packageName) ? [{ pluginId: 'hapi', extensionPoint: 'terminology', key: 'hapi', capabilities: ['search', 'import'] }] : [] });
  }));
  render(<MemoryRouter><Plugins /></MemoryRouter>);
  return sent;
}
const card = async (name: string) => within((await screen.findByRole('heading', { name })).closest('article')!);

it('switches on what a plugin needs along with it, after showing the plan', async () => {
  const sent = server();
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  expect(screen.getByText('Andere Server im Netzwerk oder Internet aufrufen')).toBeInTheDocument();
  expect(screen.getByText('Ausgeschaltet')).toBeInTheDocument();
  expect(screen.getByText(/Wird beim Einschalten mit eingeschaltet/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Einschalten prüfen'));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getAllByText('wird eingeschaltet')).toHaveLength(2);
  expect(dialog.getByText('HAPI-FHIR-Server')).toBeInTheDocument();
  expect(sent).toEqual([]);

  fireEvent.click(dialog.getByText('Rechte bestätigen und einschalten'));
  expect(await screen.findByText('Terminologieserver wurde eingeschaltet. ICD-10-GM-Import (BfArM) wurde eingeschaltet.')).toBeInTheDocument();
  expect(sent).toEqual([`/load ${hapi.packageName}`, `/load ${icd.packageName}`]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('Einrichten und benutzen')).toHaveAttribute('href', '/terminology');

  fireEvent.click(screen.getByText('Ansehen'));
  expect(screen.getByText('Wird gebraucht von: ICD-10-GM-Import (BfArM).')).toBeInTheDocument();
  expect(await screen.findByText('Erreichbar')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Ausschalten'));
  await screen.findByText('Terminologieserver wurde ausgeschaltet.');
  fireEvent.click(screen.getByText('Zurück'));
  expect((await card(icd.label)).getByText('Abhängigkeit fehlt, siehe Details.')).toBeInTheDocument();
});

it('leaves the plugin off when something it needs does not start', async () => {
  const sent = server({ broken: hapi.packageName });
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  fireEvent.click(screen.getByText('Einschalten prüfen'));
  fireEvent.click(screen.getByText('Rechte bestätigen und einschalten'));
  expect(await screen.findByText('Terminologieserver: startet nicht')).toBeInTheDocument();
  expect(sent).toEqual([]);
});

it('shows pictures, contents, first steps and whether the service answers', async () => {
  server({ health: 'error' });
  fireEvent.click((await card(hapi.label)).getByText('Einschalten …'));
  expect(await screen.findByAltText('Terminologieserver, Bild 1')).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgoAAAA');
  for (const text of ['Codesuche', 'Server starten', 'Mit Docker starten', 'Nicht geprüft']) expect(screen.getByText(text)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Einschalten prüfen'));
  fireEvent.click(screen.getByText('Rechte bestätigen und einschalten'));
  expect(await screen.findByText('Nicht erreichbar')).toBeInTheDocument();
});

it('offers no switch for functions that are part of the app', async () => {
  server();
  const entry = await card(scores.label);
  expect(entry.getByText('Fest eingebaut')).toBeInTheDocument();
  fireEvent.click(entry.getByText('Details'));
  expect(screen.queryByText('Einschalten prüfen')).toBeNull();
});

it('hands out what a hub plugin needs from the hub as well', async () => {
  server({ file: '{"files":[]}', plugins: [offer({ sha256: 'a'.repeat(64), file: 'a'.repeat(64) + '.json', requires: [{ type: 'service', plugin: 'formbuilder-plugin-basis' }, { type: 'other', plugin: 'formbuilder-plugin-weg' }] }),
    offer({ sha256: 'b'.repeat(64), file: 'b'.repeat(64) + '.json', packageName: 'formbuilder-plugin-basis', name: 'Basis', version: '2.0.0' })] });
  vi.stubGlobal('crypto', { subtle: { digest: async () => new Uint8Array(32).fill(0xaa).buffer } });
  fireEvent.click((await card('Laborwerte')).getByText('Details'));
  const commands = await screen.findByText(/add-plugin.mjs formbuilder-plugin-basis-2.0.0.json/);
  expect(commands.textContent!.split('\n').map((line) => line.split(' ')[2])).toEqual(['formbuilder-plugin-basis-2.0.0.json', 'formbuilder-plugin-labor-1.2.0.json']);
  expect(screen.getByText('2 Plugin-Dateien herunterladen')).toBeInTheDocument();
  expect(screen.getByText('Weder hier noch im Hub: other.')).toBeInTheDocument();
});

const offer = (over: object) => ({ packageName: 'formbuilder-plugin-labor', name: 'Laborwerte', version: '1.2.0', description: 'Labor', category: 'Daten', permissions: ['ehrbase:read'],
  requires: [], services: [], author: 'Klinik', license: 'MIT', language: 'DE', ...over });

const approved = (over: object) => ({ ...offer({}), mine: true, status: 'approved', submittedAt: '2026-12-24T10:00:00Z', sha256: 'f00', ...over });
const basis = approved({ id: 'b1', packageName: 'formbuilder-plugin-basis', name: 'Basis', version: '2.0.0', services: ['Laborserver'] });
const labor = approved({ id: 'c1', requires: [{ type: 'service', plugin: 'formbuilder-plugin-basis' }] });

it('installs an approved plugin with what it needs, after showing the plan, and removes it again', async () => {
  const sent = server({ local: [labor, basis] });
  fireEvent.click((await card('Laborwerte')).getByText('Details'));
  expect(screen.getByText(/Im Hub, wird mit installiert/)).toBeInTheDocument();
  fireEvent.click(await screen.findByText('Installieren prüfen'));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('heading', { name: 'Plugins installieren' })).toBeInTheDocument();
  expect(dialog.getAllByText('wird installiert und eingeschaltet')).toHaveLength(2);
  expect(dialog.getAllByText(/Rechte: Daten aus EHRbase lesen/)).toHaveLength(2);
  expect(dialog.getByText('Laborserver')).toBeInTheDocument();
  expect(sent).toEqual([]);
  fireEvent.click(dialog.getByText('Rechte bestätigen und installieren'));
  expect(await screen.findByText('Basis wurde installiert und eingeschaltet. Laborwerte wurde installiert und eingeschaltet.')).toBeInTheDocument();
  expect(sent).toEqual(['install formbuilder-plugin-basis 2.0.0', '/load formbuilder-plugin-basis', 'install formbuilder-plugin-labor 1.2.0', '/load formbuilder-plugin-labor']);

  expect(screen.queryByText('Entfernen')).toBeNull();
  fireEvent.click(screen.getByText('Ausschalten'));
  fireEvent.click(await screen.findByText('Entfernen'));
  expect(await screen.findByText('Laborwerte wurde entfernt.')).toBeInTheDocument();
  expect((await card('Laborwerte')).getByText('Im Hub')).toBeInTheDocument();
});

it('says why a plugin cannot be installed and does not switch it on', async () => {
  const sent = server({ local: [basis], broken: String(basis.packageName) });
  fireEvent.click((await card('Basis')).getByText('Details'));
  fireEvent.click(await screen.findByText('Installieren prüfen'));
  fireEvent.click(screen.getByText('Rechte bestätigen und installieren'));
  expect(await screen.findByText('Basis: Auf diesem Server fehlt: x')).toBeInTheDocument();
  expect(sent).toEqual([]);
});

it('updates without switching on, and leaves plugins with their own pages to the next image', async () => {
  const sent = server({ local: [approved({ id: 'd1', packageName: scores.packageName + '-x', name: 'Neu', version: '1.0.0' }), approved({ id: 'e1', packageName: hapi.packageName, name: 'Terminologieserver', version: '1.1.0', requires: [] }),
    approved({ id: 'f1', packageName: 'formbuilder-plugin-karte', name: 'Karte' })] });
  fireEvent.click((await card('Karte')).getByText('Details'));
  expect(await screen.findByText(/bringt eigene Oberfläche mit/)).toBeInTheDocument();
  expect(screen.queryByText('Installieren prüfen')).toBeNull();
  fireEvent.click(screen.getByText('Zurück'));
  fireEvent.click((await card(hapi.label)).getByText('Einschalten …'));
  fireEvent.click(await screen.findByText('Update prüfen'));
  expect(within(screen.getByRole('dialog')).getByText('1.0.0 → 1.1.0')).toBeInTheDocument();
  expect(screen.getByText('wird aktualisiert')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Rechte bestätigen und aktualisieren'));
  expect(await screen.findByText('Terminologieserver 1.1.0 wurde installiert.')).toBeInTheDocument();
  expect(sent).toEqual([`install ${hapi.packageName} 1.1.0`]);
});

it('lists plugins from other hubs, hands out the checked file and installs them only after a review here', async () => {
  const { webcrypto, createHash } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const file = '{"format":"onehr.plugin","files":[]}';
  const hash = (text: string) => { const sha256 = createHash('sha256').update(text).digest('hex'); return { sha256, file: sha256 + '.json' }; };
  URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const sent = server({ file, plugins: [offer(hash(file)), offer({ ...hash('changed'), packageName: icd.packageName, name: 'ICD', version: '1.10.0' })] });

  expect((await card(icd.label)).getByText('Version 1.10.0 im Hub')).toBeInTheDocument();
  fireEvent.click((await card('Laborwerte')).getByText('Details'));
  expect(screen.getByText('Daten aus EHRbase lesen')).toBeInTheDocument();
  expect(await screen.findByText(/add-plugin.mjs formbuilder-plugin-labor-1.2.0.json --sha256/)).toBeInTheDocument();
  expect(screen.queryByText('Einschalten prüfen')).toBeNull();
  fireEvent.click(await screen.findByText('Plugin-Datei herunterladen'));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(screen.queryByText('Installieren prüfen')).toBeNull();
  fireEvent.click(screen.getByText('Zur Prüfung übernehmen'));
  expect(await screen.findByText('Plugin zur Prüfung übernommen.')).toBeInTheDocument();
  expect(bodies[0]).toEqual({ metadata: { author: 'Klinik', license: 'MIT', language: 'DE' }, plugin: JSON.parse(file) });

  fireEvent.click(screen.getByText('Katalog'));
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  expect(await screen.findByText(/stimmt nicht mit der Prüfsumme/)).toBeInTheDocument();
  expect(screen.queryByText('Plugin-Datei herunterladen')).toBeNull();
  expect(sent).toEqual(['submit onehr.plugin']);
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

it('submits, reviews and lists a plugin on this server without GitHub', async () => {
  const sent = server();
  fireEvent.click((await card(icd.label)).getByText('Einschalten …'));
  fireEvent.click(screen.getByText('Für den Hub vorbereiten'));
  for (const label of ['Autor oder Organisation', 'Lizenz']) fireEvent.change(screen.getByLabelText(label), { target: { value: 'Test' } });
  fireEvent.click(screen.getByRole('checkbox'));
  const pictures = screen.getByLabelText(/^Screenshots/);
  expect(screen.getByText(/Braucht außerdem: Terminologieserver/)).toBeInTheDocument();
  fireEvent.change(pictures, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
  fireEvent.click(screen.getByText('Im lokalen Hub einreichen'));
  expect(await screen.findByText('Bitte nur PNG-Dateien bis 2 MB auswählen.')).toBeInTheDocument();
  fireEvent.change(pictures, { target: { files: [new File(['abc'], 'a.png', { type: 'image/png' })] } });
  fireEvent.click(screen.getByText('Im lokalen Hub einreichen'));
  expect(await screen.findByText('Plugin zur Prüfung eingereicht.')).toBeInTheDocument();
  expect(bodies[0].screenshots).toEqual([btoa('abc')]);

  fireEvent.click(await screen.findByText('Ansehen'));
  expect(await screen.findByText('export const labor = 1;')).toBeInTheDocument();
  expect(screen.queryByText('Plugin-Datei herunterladen')).toBeNull();
  expect(screen.getByText('Zurückgeben')).toBeDisabled();
  fireEvent.click(screen.getByText('Für lokalen Hub freigeben'));
  expect(await screen.findByText(/steht jetzt im lokalen Hub/)).toBeInTheDocument();

  fireEvent.click(screen.getByText('Katalog'));
  const entry = await card('Laborwerte');
  expect(entry.getByText('Lokaler Hub · Klinik')).toBeInTheDocument();
  fireEvent.click(entry.getByText('Details'));
  expect(await screen.findByText('Plugin-Datei herunterladen')).toBeInTheDocument();
  expect(screen.queryByText('Einschalten prüfen')).toBeNull();
  expect(sent).toEqual([`submit ${icd.packageName}`, 'decision approved']);
});

it('takes a prepared file from another server and nothing else', async () => {
  const sent = server();
  fireEvent.click(await screen.findByText(/^Einreichungen/));
  const input = screen.getByLabelText('Vorbereitete Datei');
  const choose = (content: string) => fireEvent.change(input, { target: { files: [new File([content], 'x.json')] } });
  choose('{"format":"onehr.plugin"}');
  expect(await screen.findByText(/keine vorbereitete Einreichung/)).toBeInTheDocument();
  choose(JSON.stringify({ metadata: {}, plugin: { format: 'onehr.plugin' } }));
  expect(await screen.findByText('Plugin zur Prüfung eingereicht.')).toBeInTheDocument();
  expect(sent).toEqual(['submit onehr.plugin']);
});
