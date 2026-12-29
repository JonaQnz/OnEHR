import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { MappingOverview, MappingOverviewTemplate } from 'core';
import { AuthStateContext } from '../../components/authState';
import { auth, run, stubApi, TEMPLATE, type Call } from '../../test/mappings';
import MappingMap from './MappingMap';

afterEach(() => vi.unstubAllGlobals());

const template = (templateId: string, extra: Partial<MappingOverviewTemplate> = {}): MappingOverviewTemplate => ({ templateId, resourceType: 'Observation', forms: [], planned: 0, ...extra });
const mapping = (templateId: string) => ({ id: templateId, name: templateId, active: true, source: { protocol: 'FHIR', type: 'Observation' }, target: { protocol: 'openEHR', type: 'Composition' }, templateId, conditions: [] });
const overview = (templates: MappingOverviewTemplate[], extra: Partial<MappingOverview> = {}): MappingOverview =>
  ({ system: { name: 'Demo-System', purpose: 'test' }, mappings: templates.filter(({ resourceType }) => resourceType).map(({ templateId }) => mapping(templateId)), templates, ...extra });
const mount = (...permissions: string[]) => render(<AuthStateContext.Provider value={auth('form.design', ...permissions)}><MemoryRouter><MappingMap /></MemoryRouter></AuthStateContext.Provider>);
const confirm = (label: string) => fireEvent.click(within(document.querySelector('dialog')!).getByText(label, { selector: 'button' }));

it('shows the way from forms through templates to FHIR and narrows it down', async () => {
  stubApi({ 'GET /mappings/': overview([
    template(TEMPLATE, { forms: [{ id: 'f', lineageId: 'f', name: 'Vitalwerte', version: '1.0.0', status: 'published', fields: 8, arrives: 3 }], run: { id: 'r', startedAt: '2026-12-01T10:00:00Z', outdated: false, counts: { arrives: 10, lost: 69, unclear: 0, untested: 0 } } }),
    template('onehr_schlaf.v1', { resourceType: null }),
  ]) });
  mount();
  expect(await screen.findByRole('link', { name: /Blutdruck/ })).toHaveAttribute('href', `/mappings/${TEMPLATE}`);
  expect(within(screen.getByRole('list', { name: 'Formulare und Nachrichten' })).getByRole('button')).toHaveTextContent('Vitalwerte3 von 8 kommen an');
  expect(within(screen.getByRole('list', { name: 'FHIR-Ressourcen' })).getByText('Messwert oder Beobachtung')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Kein Ziel in FHIR/, pressed: false }));
  expect(screen.queryByRole('link', { name: /Blutdruck/ })).toBeNull();
  expect(screen.getByRole('link', { name: /Schlaf/ })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'xyz' } });
  expect(screen.getByText('Nichts passt zu „xyz“.')).toBeInTheDocument();
});

it('checks everything one after another and names what did not work', async () => {
  const calls = stubApi({
    'GET /mappings/': overview([template('test_HeartRate.v1.1.0'), template('test_BodyWeight.v1.1.0')]),
    'POST /mappings/templates/test_HeartRate.v1.1.0/probes': run('test_HeartRate.v1.1.0', { status: 'failed', message: 'EHRbase war nicht erreichbar.', remaining: 2 }),
    'POST /mappings/templates/test_BodyWeight.v1.1.0/probes': run('test_BodyWeight.v1.1.0'),
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Alle prüfen' }));
  expect(document.querySelector('dialog')).toHaveTextContent('2 Templates nacheinander auf „Demo-System“ prüfen.');
  expect(calls.some(({ method }) => method === 'POST'), 'nothing is written before the answer').toBe(false);
  confirm('Alle prüfen');
  const notice = (await screen.findByText('Ein Probelauf hat nicht geklappt.')).closest<HTMLElement>('[role=status]')!;
  expect(notice).toHaveTextContent('Herzfrequenz Auf dem System liegen noch Testdokumente (2). EHRbase war nicht erreichbar.');
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(2);
  fireEvent.click(within(notice).getByRole('button', { name: 'Meldung schließen' }));
  expect(screen.queryByText('Ein Probelauf hat nicht geklappt.')).toBeNull();
});

it('gives up when it is the system that does not work', async () => {
  const ids = ['test_HeartRate.v1.1.0', 'test_BodyWeight.v1.1.0', 'test_BMI.v1.0.0', 'test_GCS.v1.0.0', TEMPLATE];
  const calls = stubApi({
    'GET /mappings/': overview(ids.map((id) => template(id))),
    ...Object.fromEntries(ids.map((id) => [`POST /mappings/templates/${id}/probes`, run(id, { status: 'failed', message: 'EHRbase war nicht erreichbar.' })])),
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Alle prüfen' }));
  confirm('Alle prüfen');
  expect(await screen.findByText(/Nach drei Fehlschlägen hintereinander wurde angehalten/)).toBeInTheDocument();
  expect(calls.filter(({ method }: Call) => method === 'POST')).toHaveLength(3);
});

it('claims nothing about FHIR without the list, and shows the way to it only to those who may go it', async () => {
  const problem = { code: 'not-configured', message: 'Für diese Verbindung ist kein Mapping-Service eingetragen.' };
  stubApi({ 'GET /mappings/': overview([template(TEMPLATE, { resourceType: null })], { system: { name: 'Klinik', problem } }) });
  const { unmount } = mount();
  expect(await screen.findByRole('heading', { name: 'Was „Klinik“ in FHIR umwandelt, ist nicht bekannt' })).toBeInTheDocument();
  expect(screen.getByText(/kein Mapping-Service eingetragen/)).toBeInTheDocument();
  expect(screen.queryByText(/kein Mapping$|Kein Ziel in FHIR/), 'unknown is not the same as missing').toBeNull();
  expect(screen.queryByRole('link', { name: 'Zu den Einstellungen' })).toBeNull();
  unmount();
  mount('system.configure');
  expect(await screen.findByRole('link', { name: 'Zu den Einstellungen' })).toHaveAttribute('href', '/config');
});

it('keeps the last list when the service does not answer, and checks only on a test system', async () => {
  const problem = { code: 'unreachable', message: 'Der Mapping-Dienst ist gerade nicht erreichbar.' };
  stubApi({ 'GET /mappings/': overview([template(TEMPLATE)], { system: { name: 'Klinik', problem } }) });
  mount('system.configure');
  expect(await screen.findByText(/gerade nicht erreichbar/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Blutdruck/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Alle prüfen' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Einstellungen' })).toHaveAttribute('href', '/config');
});
