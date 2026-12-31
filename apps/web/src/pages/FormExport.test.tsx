import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import FormExport from './FormExport';
import { BundleImportDialog } from '../components/FormBundleViews';
import type { BundlePlan } from '../integration/formBundle';

const item = (id: string, version: string, extra = {}) => ({ key: `form:${id}`, type: 'composition', id, name: 'Kurve', version, checksum: id, embedded: true, ...extra });
const SINGLE = {
  bundleVersion: '2.0', warnings: [], content: { forms: [{ lineageId: 'line' }] },
  manifest: { bundleId: 'single', name: 'Kurve', version: '1.2.0', description: '', createdAt: '', source: { instance: 'x', formId: 'w3', lineageId: 'line' }, root: 'form:w3', items: [item('w3', '1.2.0')], dependencies: [] },
};
const COMPLETE = {
  ...SINGLE, bundleVersion: '2.1', content: { forms: [{ lineageId: 'line' }, { lineageId: 'line', earlier: true }, { lineageId: 'line', earlier: true }, { lineageId: 'section', earlier: true }] },
  manifest: { ...SINGLE.manifest, bundleId: 'complete', items: [item('w3', '1.2.0'), item('w2', '1.1.0', { earlier: true }), item('w1', '1.0.0', { earlier: true })] },
};
function setup(complete: unknown) {
  const calls: { url: string; body?: { items: unknown[] } }[] = [];
  const saved: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return new Response(JSON.stringify(url.endsWith('?earlierVersions=true') ? complete : url.endsWith('/bundle') ? SINGLE : { name: 'Kurve' }));
  }));
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => { void blob.text().then((text) => saved.push(text)); return 'blob:x'; }, revokeObjectURL: () => undefined }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  render(<RouterProvider router={createMemoryRouter([{ path: '/forms/:id/export', element: <FormExport /> }], { initialEntries: ['/forms/w3/export'] })} />);
  return { calls, saved };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('takes earlier versions along unless told otherwise, and submits one version to the Hub', async () => {
  const { calls, saved } = setup(COMPLETE);
  const choice = await screen.findByRole('checkbox', { name: /Frühere Versionen mitnehmen \(2\)/ });
  expect(choice).toBeChecked();
  expect(screen.getAllByText('· frühere Version')).toHaveLength(2);
  const download = async () => { const count = saved.length; fireEvent.click(screen.getByRole('button', { name: 'Komplett-Paket herunterladen' })); await waitFor(() => expect(saved).toHaveLength(count + 1)); return JSON.parse(saved[count]); };
  expect((await download()).bundleVersion).toBe('2.1');

  fireEvent.click(screen.getByText('Für den Hub vorbereiten'));
  for (const [label, value] of [['Autor oder Organisation', 'A'], ['Kategorie', 'K'], ['Lizenz', 'L'], ['Beschreibung', 'B']]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Ich habe Inhalte und Screenshot/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Im lokalen Hub einreichen' }));
  await screen.findByText(/Im lokalen Hub eingereicht/);
  expect(calls.at(-1)).toMatchObject({ url: expect.stringMatching(/\/hub$/), body: { items: SINGLE.manifest.items } });

  fireEvent.click(choice);
  expect(screen.queryByText('· frühere Version')).toBeNull();
  expect((await download()).bundleVersion).toBe('2.0');
});

it('offers no choice where there is no earlier version, and asks only once', async () => {
  const { calls } = setup(SINGLE);
  await screen.findByText('Für den Hub vorbereiten');
  expect(screen.queryByText(/Frühere Versionen mitnehmen/)).toBeNull();
  expect(calls.filter(({ url }) => url.includes('/bundle'))).toHaveLength(1);
});

it('says in the preview of an import what happens to earlier versions', () => {
  const entry = (key: string, extra = {}) => ({ key, type: 'composition' as const, name: key, version: '1.0.0', action: 'create' as const, blocking: false, message: '', ...extra });
  const plan = (...entries: BundlePlan['entries']): BundlePlan => ({ valid: true, bundle: { name: 'Kurve', version: '1.2.0', description: '', createdAt: '' }, entries, summary: { create: 1, reuse: 0, conflict: 0, reference: 0, blocking: 0 }, errors: [] });
  const props = { importing: false, error: '', onConfirm: () => undefined, onClose: () => undefined };
  const { rerender } = render(<BundleImportDialog {...props} plan={plan(entry('Aktuell'))} />);
  expect(screen.queryByText(/kommen archiviert dazu/)).toBeNull();
  rerender(<BundleImportDialog {...props} plan={plan(entry('Alt', { earlier: true }), entry('Weg', { earlier: true, skipped: true, action: 'conflict', message: 'Wird ausgelassen' }), entry('Aktuell'))} />);
  expect(screen.getByText(/kommen archiviert dazu/)).toBeInTheDocument();
  const rows = [...document.querySelectorAll('.bundle-row')] as HTMLElement[];
  expect(within(rows[0]).getByText('Neu')).toBeInTheDocument();
  expect(within(rows[1]).getByText('Ausgelassen')).toBeInTheDocument();
  expect(rows[2]).not.toHaveTextContent('frühere Version');
});
