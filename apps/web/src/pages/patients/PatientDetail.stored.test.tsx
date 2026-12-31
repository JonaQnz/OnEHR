import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import PatientDetail from './PatientDetail';
import { AuthStateContext, type AuthState } from '../../App';

vi.mock('../CompositionRuntime', () => ({ default: () => null }));
const auth: AuthState = { loading: false, authenticated: true, mode: 'local', user: { id: 'u', displayName: 'U', authSource: 'local' }, roles: ['USER'], permissions: ['form.execute'], reload: async () => {} };
const PATIENT = { id: 'pat-1', patientId: 'P-1', firstName: 'Erika', lastName: 'Muster', ehrId: 'ehr-1', createdAt: '2026-01-01T00:00:00.000Z' };
const row = (id: string, uid: string, name: string, version = '1.0.0', extra = {}) => ({ id, parent_id: `line-${uid}`, form_uid: uid, content_checksum: `sum-${id}`, name, version, status: 'published', createdAt: PATIENT.createdAt, canonical_json: {}, ...extra });
const FORMS = [row('admission', 'uid-admission', 'Notaufnahme'), row('vitals', 'uid-vitals', 'Vitalwerte'), row('diagnosis', 'uid-diagnosis', 'Diagnose')];
const part = (blockId: string, sequence: number, formId: string, versionUid?: string) => ({ blockId, sequence, formId, formVersion: '1.0.0', outcome: versionUid ? 'created' : 'left-out', ...(versionUid ? { document: { versionUid } } : {}) });
const stored = (id: string, extra = {}) => ({
  id, versionUid: `${id}::sys::1`, formId: 'uid-admission', formVersion: '1.0.0', formName: 'Notaufnahme', checksum: 'sum-admission',
  savedAt: '2026-12-30T10:00:00.000Z', author: { name: 'Maria Weber' }, own: false,
  parts: [part('diagnose', 2, 'uid-diagnosis', 'd::sys::1'), part('vital', 0, 'uid-vitals', 'v1::sys::1'), part('vital', 1, 'uid-vitals', 'v2::sys::1'), part('rest', 3, 'uid-elsewhere')],
  ...extra,
});
const session = (id: string, extra = {}) => ({ id, patientId: 'P-1', formId: 'vitals', formVersion: '1.0.0', status: 'submitted', values: {}, revision: 1, createdAt: PATIENT.createdAt, updatedAt: '2026-12-29T10:00:00.000Z', ...extra });
const filledIn = (id: string, children: unknown[] = []) => ({ id, compositionFormId: 'admission', compositionVersion: '1.0.0', mode: 'create', patientId: 'P-1', status: 'submitted', children, createdAt: PATIENT.createdAt, updatedAt: '2026-12-29T10:00:00.000Z' });

function setup(backend: { instances?: unknown; documents?: unknown; sessions?: unknown[]; compositions?: unknown[]; forms?: unknown[] }) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const answer = url.endsWith('/form-instances') ? backend.instances : url.endsWith('/documents') ? backend.documents
      : url.endsWith('/patients/pat-1') ? PATIENT : url.endsWith('/forms') ? backend.forms ?? FORMS
        : url.includes('/form-sessions?') ? backend.sessions ?? [] : url.includes('/composition-sessions?') ? backend.compositions ?? [] : url.endsWith('/compositions') ? [] : {};
    if (answer === undefined) return new Response(JSON.stringify({ error: 'x' }), { status: 503 });
    return new Response(JSON.stringify(await answer));
  }));
  render(<AuthStateContext.Provider value={auth}><MemoryRouter initialEntries={['/patients/pat-1']}><Routes><Route path="/patients/:id" element={<PatientDetail />} /></Routes></MemoryRouter></AuthStateContext.Provider>);
  return urls;
}
const entries = () => screen.queryAllByRole('article').map((entry) => entry.textContent);
afterEach(() => vi.unstubAllGlobals());

it('lists forms saved elsewhere with their author, and says what became of their documents', async () => {
  const urls = setup({
    instances: { instances: [stored('a'), stored('b', { own: true, savedAt: '2026-12-28T10:00:00.000Z' })], current: true, unreadable: 0 }, compositions: [filledIn('local')],
    documents: { documents: [{ versionUid: 'd::sys::1', state: 'newer', currentVersionUid: 'd::sys::2' }, { versionUid: 'v1::sys::1', state: 'available' }, { versionUid: 'v2::sys::1', state: 'withdrawn' }] },
  });
  await screen.findByText('3 Dokumente');
  expect(entries()[0]).toMatch(/Notaufnahme.*Version 1\.0\.0 · 4 Formularteile · gespeichert .* von Maria Weber/);
  expect(entries()[1]).toContain('geändert');
  expect(entries()[2]).toContain('von Ihnen');
  expect(urls.some((url) => url.endsWith('/documents'))).toBe(false);

  const entry = screen.getAllByRole('article')[0];
  fireEvent.click(within(entry).getByRole('button'));
  await within(entry).findByText('Inzwischen geändert');
  expect(within(entry).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'Vitalwerte #1In EHRbase vorhanden', 'Vitalwerte #2Zurückgezogen', 'DiagnoseInzwischen geändert', 'Formularteil 4Ausgelassen',
  ]);
  expect(entry).toHaveTextContent('Öffnen lässt es sich in dieser Installation noch nicht.');
  expect(entry).not.toHaveTextContent('importieren');
  expect(within(entry).queryByRole('link')).toBeNull();
  expect(urls.filter((url) => url.endsWith('/patients/pat-1/form-instances/a/documents'))).toHaveLength(1);
});

it('shows a form filled in here once, also right after it was saved', async () => {
  const backend = { instances: { instances: [] as unknown[], current: true, unreadable: 0 }, compositions: [] as unknown[] };
  const urls = setup(backend);
  await screen.findByText('Bisher keine Formulardaten erfasst.');
  backend.compositions = [filledIn('a')];
  backend.instances = { instances: [stored('a')], current: true, unreadable: 0 };
  urls.length = 0;
  fireEvent.click(screen.getByRole('tab', { name: 'Übersicht' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Formulare und Dokumente' }));
  await screen.findByText('1 Dokument');
  await waitFor(() => expect(urls).toHaveLength(3));
  expect(urls[2]).toMatch(/form-instances$/); // after the sessions, or the form would look like one from elsewhere
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(entries()[0]).toContain('geändert');
});

it('hides the first save of a section that was changed later, but no other document', async () => {
  setup({
    instances: { instances: [], current: true, unreadable: 0 },
    compositions: [filledIn('a', [{ blockId: 'vital', formId: 'vitals', sessionId: 'second' }])],
    sessions: [
      session('second', { providerReference: 'http://ehrbase/composition/doc-1::sys::2' }), session('first', { providerReference: 'http://ehrbase/composition/doc-1::sys::1' }),
      session('other', { providerReference: 'doc-2::sys::1' }), session('open', { status: 'draft', providerReference: 'doc-1::sys::2' }), session('plain'),
    ],
  });
  await screen.findByText('4 Dokumente');
  expect(entries().filter((entry) => entry?.startsWith('Vitalwerte'))).toHaveLength(3);
});

it('never calls the record empty or complete while EHRbase has not answered', async () => {
  let answer!: (value: unknown) => void;
  setup({ instances: new Promise((resolve) => { answer = resolve; }) });
  expect(await screen.findByRole('status')).toHaveTextContent('werden geladen');
  expect(screen.queryByText('Bisher keine Formulardaten erfasst.')).toBeNull();
  answer({ instances: [stored('a')], current: false, unreadable: 2 });
  await screen.findByText('1 Dokument');
  expect(screen.getByRole('status')).toHaveTextContent('EHRbase hat nicht geantwortet. Gespeicherte Formulare erscheinen im zuletzt bekannten Stand, einzelne können fehlen. 2 Formulare sind in EHRbase unvollständig gespeichert und fehlen in dieser Liste.');
});

it('says so if the list or the documents cannot be read, and if the form is missing here', async () => {
  const backend: Parameters<typeof setup>[0] = {};
  setup(backend);
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('EHRbase hat nicht geantwortet.'));
  expect(screen.queryByText('Bisher keine Formulardaten erfasst.')).toBeNull();
  backend.instances = { instances: [stored('a', { formId: 'uid-x', formName: 'Verlegung' }), stored('b', { checksum: 'other', formVersion: '2.0.0' })], current: true, unreadable: 0 };
  fireEvent.click(screen.getByRole('tab', { name: 'Übersicht' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Formulare und Dokumente' }));
  await screen.findByText('2 Dokumente');
  const [missing, other] = screen.getAllByRole('article');
  fireEvent.click(within(missing).getByRole('button'));
  expect(missing).toHaveTextContent('Das Formular selbst fehlt hier. Es lässt sich über sein Paket importieren.');
  await waitFor(() => expect(within(missing).getAllByText('Stand nicht verfügbar')).toHaveLength(3));
  fireEvent.click(within(other).getByRole('button'));
  expect(other).toHaveTextContent('nur in einer anderen Version als 2.0.0');
});
