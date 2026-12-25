import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { MappingPlanEntry } from 'core';
import { AuthStateContext } from '../../components/authState';
import { auth, detail, FIELD, run, stubApi, TEMPLATE, type Call } from '../../test/mappings';
import MappingTemplate from './MappingTemplate';

afterEach(() => vi.unstubAllGlobals());

function mount(search = '', ...permissions: string[]) {
  const router = createMemoryRouter([{ path: '/mappings/:templateId', element: <MappingTemplate /> }], { initialEntries: [`/mappings/${TEMPLATE}${search}`] });
  render(<AuthStateContext.Provider value={auth('form.design', ...permissions)}><RouterProvider router={router} /></AuthStateContext.Provider>);
  return router;
}
const side = () => within(screen.getByRole('complementary', { name: 'Einzelheiten' }));
const fieldButton = (path: string) => document.querySelector<HTMLElement>(`[data-field="${path}"]`)!;
const GET = `GET /mappings/templates/${TEMPLATE}`;
const PLAN = `PUT /mappings/templates/${TEMPLATE}/plan`;
const START = `POST /mappings/templates/${TEMPLATE}/probes`;

it('shows where a value arrives and keeps what is looked at in the address', async () => {
  stubApi({ [GET]: detail() });
  const router = mount();
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Blutdruck');
  expect(screen.getByRole('button', { name: /2\s*kommen an/ })).toBeInTheDocument();
  fireEvent.click(fieldButton(FIELD.systolic));
  expect(side().getByText('Kommt in FHIR an')).toBeInTheDocument();
  expect(side().getByText('Observation.component(8480-6).valueQuantity')).toBeInTheDocument();
  expect(new URLSearchParams(router.state.location.search).get('field')).toBe(FIELD.systolic);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(side().getByText('So liest du das Bild')).toBeInTheDocument();
  expect(router.state.location.search).toBe('');
});

it('plans a target, keeps a hint for whoever builds it and takes it back', async () => {
  const entry: MappingPlanEntry = { flatPath: FIELD.position, resourceType: 'Observation', targetPath: 'bodySite', updatedAt: '2026-12-01T10:00:00Z' };
  const calls = stubApi({
    [GET]: detail(),
    [PLAN]: ({ body }: Call) => {
      const [{ targetPath, note }] = (body as { targets: Array<{ targetPath: string | null; note?: string }> }).targets;
      return { plan: targetPath ? [{ ...entry, targetPath, ...(note ? { note } : {}) }] : [] };
    },
  });
  const saved = () => calls.filter(({ method }) => method === 'PUT').map(({ body }) => body);
  mount(`?field=${encodeURIComponent(FIELD.position)}`);
  expect(await screen.findByText('Wohin sollte es?')).toBeInTheDocument();
  fireEvent.change(side().getByRole('searchbox', { hidden: true }), { target: { value: 'körperstelle' } });
  fireEvent.click(side().getAllByText('bodySite', { selector: '.target-any code' })[0]);
  expect(await screen.findByText('noch nicht umgesetzt')).toBeInTheDocument();
  expect(saved()).toEqual([{ resourceType: 'Observation', targets: [{ flatPath: FIELD.position, targetPath: 'bodySite' }] }]);

  const hint = side().getByLabelText(/Hinweis fürs HIP-Team/);
  expect(side().getByRole('button', { name: 'Hinweis speichern' })).toBeDisabled();
  fireEvent.change(hint, { target: { value: ' nur im Liegen ' } });
  fireEvent.click(side().getByRole('button', { name: 'Hinweis speichern' }));
  await waitFor(() => expect(saved()).toHaveLength(2));
  expect(saved()[1]).toMatchObject({ targets: [{ targetPath: 'bodySite', note: 'nur im Liegen' }] });

  await waitFor(() => expect(side().getByRole('button', { name: 'Planung entfernen' })).toBeEnabled());
  fireEvent.click(side().getByRole('button', { name: 'Planung entfernen' }));
  expect(await screen.findByText('Wohin sollte es?')).toBeInTheDocument();
  expect(saved()[2]).toMatchObject({ targets: [{ flatPath: FIELD.position, targetPath: null }] });
});

it('starts a test run only after asking, follows it and shows what came out', async () => {
  const running = run(TEMPLATE, { id: 'new', status: 'running', step: 'all', finishedAt: undefined, progress: { planned: 9, saved: 3, arrived: 2 } });
  const ended = run(TEMPLATE, { id: 'new', progress: { saved: 9, arrived: 9 } });
  let over = false;
  const calls = stubApi({
    [GET]: () => detail(over ? { run: { ...detail().run!, ...ended } } : { run: undefined }),
    [START]: running, 'GET /mappings/probes/new': () => { over = true; return ended; },
  });
  mount();
  expect(await screen.findByText('Noch nicht geprüft.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Probelauf starten' }));
  const dialog = document.querySelector('dialog')!;
  expect(dialog).toHaveTextContent('„Blutdruck“ auf „Demo-HIP“ prüfen.');
  expect(dialog).toHaveTextContent('In der Versionshistorie des Systems bleiben sie sichtbar.');
  fireEvent.click(within(dialog).getByText('Abbrechen'));
  expect(calls.map(({ method }) => method)).toEqual(['GET']);

  fireEvent.click(screen.getByRole('button', { name: 'Probelauf starten' }));
  fireEvent.click(within(document.querySelector('dialog')!).getByText('Probelauf starten', { selector: 'button' }));
  expect(await screen.findByText('3 von 9 Testdokumente gespeichert, 2 davon in FHIR angekommen.')).toBeInTheDocument();
  expect(await screen.findByText('2 von 3 Feldern des Templates kommen in FHIR an.')).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Probelauf' })).toHaveTextContent('Alle 9 Testdokumente sind wieder gelöscht.');
});

it('does not hide that the last run failed', async () => {
  stubApi({ [GET]: detail({ latest: run(TEMPLATE, { id: 'last', status: 'failed', message: 'EHRbase war nicht erreichbar.' }) }) });
  mount();
  const status = await screen.findByRole('status', { name: 'Probelauf' });
  expect(status).toHaveTextContent('Der Probelauf hat nicht geklappt. EHRbase war nicht erreichbar. Alle 4 Testdokumente sind wieder gelöscht.');
  expect(screen.getByRole('button', { name: /2\s*kommen an/ }), 'the result before stays').toBeInTheDocument();
  fireEvent.click(within(status).getByRole('button', { name: 'Meldung schließen' }));
  expect(screen.queryByRole('status', { name: 'Probelauf' })).toBeNull();
});

it('offers to delete what a run left behind', async () => {
  const calls = stubApi({
    [GET]: detail({ latest: run(TEMPLATE, { id: 'last', status: 'cancelled', remaining: 1 }) }),
    'POST /mappings/probes/last/tidy': run(TEMPLATE, { id: 'last', status: 'cancelled' }),
  });
  mount();
  const status = await screen.findByRole('status', { name: 'Probelauf' });
  expect(status).toHaveTextContent('Probelauf abgebrochen. Auf dem System liegt noch ein Testdokument.');
  fireEvent.click(within(status).getByRole('button', { name: 'Aufräumen' }));
  await waitFor(() => expect(screen.getByRole('status', { name: 'Probelauf' })).toHaveTextContent('Alle 4 Testdokumente sind wieder gelöscht.'));
  expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/mappings/probes/last/tidy' });
});

it('explains why there is no test run instead of offering one', async () => {
  stubApi({ [GET]: detail({ run: undefined, blocked: { code: 'no-test-system', message: 'Probeläufe gehen nur auf einem Testsystem.' } }) });
  mount('', 'system.configure');
  expect(await screen.findByText('Probeläufe gehen nur auf einem Testsystem.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Zu den Einstellungen' })).toHaveAttribute('href', '/config');
  expect(screen.queryByRole('button', { name: 'Probelauf starten' })).toBeNull();
});

it('lets someone choose what a template without a mapping should become, and accepts all proposals at once', async () => {
  const calls = stubApi({
    [GET]: detail({ resourceType: null, mappings: [], run: undefined, blocked: { code: 'no-mapping', message: '' }, suggestion: { resourceType: 'Observation' } }),
    [PLAN]: ({ body }: Call) => ({ plan: (body as { targets: MappingPlanEntry[] }).targets.map((target) => ({ ...target, resourceType: 'Observation', updatedAt: '2026-12-01T10:00:00Z' })) }),
  });
  mount();
  expect(await screen.findByText('Für dieses Template gibt es noch kein Mapping.')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: /soll werden/ })).toHaveValue('Observation');
  fireEvent.click(screen.getByRole('button', { name: /als Ziel planen/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: /geplant/ })).toBeInTheDocument());
  const { resourceType, targets } = calls.find(({ method }) => method === 'PUT')!.body as { resourceType: string; targets: Array<{ flatPath: string; targetPath: string }> };
  expect(resourceType).toBe('Observation');
  expect(targets).toContainEqual({ flatPath: FIELD.comment, targetPath: 'note.text' });
  expect(screen.getByRole('combobox', { name: /soll werden/ }), 'settled while targets are planned').toBeDisabled();
});
