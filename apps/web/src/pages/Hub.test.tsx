import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { admission, basics, catalogue, example, histories, hubConfig, installState, loadPackage, starters } from '../integration/hub';
import { HubSubmission } from '../components/HubSubmission';
import Hub from './Hub';

afterEach(() => vi.unstubAllGlobals());

it('previews the bundled form and requires confirmation for a draft-only import', async () => {
  const writes: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/config/hub')) return Response.json(null);
    if (url === '/hub.json') return Response.json({ sources: [] });
    if (init?.method !== 'POST') return Response.json([]);
    writes.push(url);
    expect(JSON.parse(String(init.body)).manifest.name).toBe(example.name);
    return Response.json(url.endsWith('/plan') ? {
      valid: true, bundle: example, entries: [], errors: [],
      summary: { create: 1, reuse: 0, conflict: 0, reference: 0, blocking: 0 },
    } : { rootFormId: 'imported' });
  }));
  render(<MemoryRouter><Hub/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Pakete suchen'), {target:{value:'xyz'}});
  expect(await screen.findByText(/Keine passenden/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Pakete suchen'), {target:{value:'Mobilität'}});
  fireEvent.click(screen.getByText('Details'));
  expect(screen.getByText('So testest du den Verlauf')).toBeInTheDocument();
  expect(await screen.findByText('onehr_mobilitaet.v1')).toBeInTheDocument();
  expect(screen.queryByText(/test_/i)).toBeNull();
  fireEvent.click(await screen.findByText('Import prüfen'));
  await screen.findByRole('dialog');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatch(/bundle\/plan$/);
  fireEvent.click(screen.getByText('Import bestätigen'));
  expect(await screen.findByText(/wurde importiert/)).toBeInTheDocument();
  expect(writes[1]).toMatch(/import\/bundle$/);
});

it('recognizes imported lines, numeric updates and changed content', () => {
  const origin = { lineage: example.lineage, version: '1.2.0', checksum: example.rootHash };
  const entry = { ...example, version:'1.2.0' };
  expect(installState(entry, [{bundleOrigin:origin}])).toBe('Installiert');
  expect(installState({...entry,version:'1.10.0'}, [{bundleOrigin:origin}])).toBe('Update verfügbar');
  expect(installState(entry, [{bundleOrigin:{...origin,checksum:'different'}}])).toBe('Andere Version');
});

it('rejects catalog downloads that leave the configured origin', async () => {
  vi.stubGlobal('fetch', async () => Response.json({schema:1,packages:[{...example,file:'https://other.invalid/file'}]}));
  await expect(catalogue({name:'Test',url:'https://example.org/registry.json'})).rejects.toThrow(/Katalogeintrag/);
});

it('prepares an offline submission without exporting the source address', async () => {
  const bundle = await loadPackage(example);
  vi.stubGlobal('fetch', async () => Response.json({ sources: [] }));
  const save = vi.fn();
  render(<HubSubmission bundle={bundle} download={save}/>);
  fireEvent.click(screen.getByText('Für den Hub vorbereiten'));
  for (const label of ['Kategorie','Autor oder Organisation','Lizenz','Beschreibung'])
    fireEvent.change(screen.getByLabelText(label),{target:{value:'Test'}});
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Einreichung herunterladen'));
  await waitFor(()=>expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0].bundle.manifest.source.instance).toBe('OnEHR Hub');
  expect(save.mock.calls[0][0].metadata.packageId).toBe('form.'+example.lineage);
});

it('loads the mobility package from a registry and blocks a changed download', async () => {
  const { webcrypto, createHash } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const raw = JSON.stringify(await loadPackage(example));
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const source = { name:'Local registry', url:'https://example.org/hub/registry.json' };
  const entry = { ...example, sha256, file: sha256 + '.json' };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ schema:1, packages:[entry] }))
    .mockResolvedValueOnce(new Response(raw))
    .mockResolvedValueOnce(new Response(raw + ' '));
  vi.stubGlobal('fetch', fetcher);
  const [record] = await catalogue(source);
  expect(record.file).toBe('https://example.org/hub/' + entry.file);
  expect((await loadPackage(record)).manifest.items).toHaveLength(7);
  expect(fetcher.mock.calls[1][1].credentials).toBe('omit');
  await expect(loadPackage(record)).rejects.toThrow(/Prüfsumme/);
});

it('submits a selected local version and allows review before catalog installation', async () => {
  const bundle = await loadPackage(example);
  let status = '';
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url:string, init?:RequestInit) => {
    if (url.endsWith('/config/hub')) return Response.json(null);
    if (url === '/hub.json') return Response.json({sources:[]});
    if (url.endsWith('/export/bundle')) return Response.json(bundle);
    if (url.endsWith('/hub/test')) return Response.json({bundle});
    if (init?.method === 'POST') {
      calls.push(url);
      const data = JSON.parse(String(init.body));
      if (url.endsWith('/decision')) status = data.status;
      else {
        expect(data.formId).toBe(bundle.manifest.source.formId);
        expect(data.bundle).toBeUndefined();
        status = 'pending';
      }
      return Response.json({status});
    }
    if (url.endsWith('/hub')) return Response.json({canReview:true,items:status?[{
      ...example,id:'test',name:'Teamversion',mine:true,submittedAt:new Date().toISOString(),status,
    }]:[]});
    return Response.json([{id:'version',name:'Mein Formular',version:'1.0.0',kind:'composition',status:'published'}]);
  }));
  render(<MemoryRouter><Hub/></MemoryRouter>);
  fireEvent.click(screen.getByText('Formular einreichen'));
  await screen.findByText(/Mein Formular/);
  fireEvent.change(screen.getByLabelText('Formularversion'),{target:{value:'version'}});
  await screen.findByText('Im lokalen Hub einreichen');
  for (const label of ['Kategorie','Autor oder Organisation','Lizenz','Beschreibung'])
    fireEvent.change(screen.getByLabelText(label),{target:{value:'Test'}});
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Im lokalen Hub einreichen'));
  fireEvent.click(await screen.findByText('Ansehen'));
  expect(screen.queryByText('Import prüfen')).toBeNull();
  fireEvent.click(await screen.findByText('Für lokalen Katalog freigeben'));
  await screen.findByText(/Paket für den lokalen Katalog freigegeben/);
  await waitFor(()=>expect(screen.getByText('Teamversion').closest('article')).toBeInTheDocument());
  expect(calls.map(c=>c.slice(c.lastIndexOf('/')))).toEqual(['/hub','/decision']);
});

it('uses saved sources, respects an empty override and falls back to hub.json only when unset', async () => {
  const values = { sources: [{ name: 'Team', url: '/catalogue.json' }], submissionRepository: 'team/hub' };
  const blank = { sources: [], submissionRepository: '' };
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(values)).mockResolvedValueOnce(Response.json(blank))
    .mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(Response.json(values));
  vi.stubGlobal('fetch', fetchMock);
  expect(await hubConfig()).toEqual(values);
  expect(await hubConfig()).toEqual(blank);
  expect(await hubConfig()).toEqual(values);
  expect(fetchMock.mock.calls.map(call => call[0].endsWith('/hub.json'))).toEqual([false,false,false,true]);
});

it('marks ICD-10-GM of the family history as something to supply later', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/config/hub')) return Response.json(null);
    if (url === '/hub.json') return Response.json({ sources: [] });
    if (url.endsWith('/terminology/providers')) return Response.json([{ id: 'hapi-terminology' }]);
    if (url.includes('/terminology/bindings/')) return Response.json(null);
    return Response.json([]);
  }));
  render(<MemoryRouter><Hub/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Pakete suchen'), {target:{value:'org.onehr.familie'}});
  fireEvent.click(await screen.findByText('Details'));
  for (const name of ['Familiäre Erkrankung','später ladbar','EHRbase','HAPI-Terminologie-Plugin'])
    expect(await screen.findByText(name)).toBeInTheDocument();
  expect(await screen.findByText('Vorhanden')).toBeInTheDocument();
  expect(await screen.findByText('Nach dem Import hochladen')).toHaveAttribute('href', '/terminology');
});

it.each(histories)('opens the bundled history $name with its own template', async entry => {
  const bundle = await loadPackage(entry);
  expect(bundle.manifest.items.map(i => i.name)).toContain('onehr_' + entry.packageId.split('.').pop() + '.v1');
  expect(bundle.warnings).toEqual([]);
  expect(entry.example).toBeTruthy();
});

it.each(basics)('offers $name with a hint and its contents', async entry => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/config/hub')) return Response.json(null);
    if (url === '/hub.json') return Response.json({ sources: [] });
    if (url.endsWith('/hub')) return Response.json({ items: [], canReview: false });
    return Response.json([]);
  }));
  render(<MemoryRouter><Hub/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Pakete suchen'), {target:{value:entry.packageId}});
  expect(screen.getByRole('heading', { name: entry.name })).toBeInTheDocument();
  fireEvent.click(screen.getByText('Details'));
  expect(screen.getByText(entry.example!)).toBeInTheDocument();
  expect(await screen.findByText('Import prüfen')).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
  // Complete on their own: nothing to supply later, no other package needed.
  const bundle = await loadPackage(entry);
  expect(bundle.warnings).toEqual([]);
  for (const item of bundle.manifest.items) expect(screen.getAllByText(item.name).length).toBeGreaterThan(0);
});

it('offers the admission example made of the single packages', async () => {
  const bundle = await loadPackage(admission);
  expect(bundle.warnings).toEqual([]);
  // The same parts with the same checksums, so an installed single package is reused.
  const single = (await Promise.all([histories[0], histories[1], basics[0], basics[1], basics[2], basics[3]].map(loadPackage))).flatMap(b => b.manifest.items);
  for (const item of bundle.manifest.items.filter(i => i.key !== bundle.manifest.root)) expect(single).toContainEqual(item);
});

it('lists every bundled package once', () => {
  expect(starters).toHaveLength(13);
  for (const key of ['packageId', 'lineage', 'name'] as const) expect(new Set(starters.map(entry => entry[key])).size).toBe(starters.length);
});
