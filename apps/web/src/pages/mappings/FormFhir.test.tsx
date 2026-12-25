import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FORM_FHIR_MAPPING_EXTENSION_KEY, FORM_FOLDER_PATH_EXTENSION_KEY, type CanonicalForm, type MappingTemplateDetail } from 'core';
import { AuthStateContext } from '../../components/authState';
import { auth, detail, FIELD, stubApi, TEMPLATE } from '../../test/mappings';
import FormFhir, { type FormFhirProps } from './FormFhir';

afterEach(() => vi.unstubAllGlobals());

const input = (name: string, flatPath: string) => ({ type: 'input', id: name, name, binding: { templateAlias: 'demo', path: `/${name}`, rmType: 'DV_TEXT', flatPath } });
const definition = (paths: string[], extensions?: Record<string, unknown>) =>
  ({ sourceTemplates: [{ id: TEMPLATE, alias: 'demo' }], layout: { type: 'form', children: paths.map((path, index) => input(`f${index}`, path)) }, bindings: {}, locales: { de: {} }, ...(extensions ? { extensions } : {}) }) as unknown as CanonicalForm;
const PATIENT = { id: 'p', patientId: 'P-1', ehrId: 'ehr-1', firstName: 'Anna', lastName: 'Test' };
const saved = { id: 'old', lineageId: 'line', name: 'Vitalwerte', version: '1.0.0', status: 'published', fields: [FIELD.systolic, FIELD.position] };

function mount(answers: Record<string, unknown>, form: Partial<FormFhirProps['form']> = {}, props: Partial<FormFhirProps> = {}) {
  const calls = stubApi({ 'GET /forms/draft/fhir-arrivals': [], ...answers });
  const onExtension = vi.fn(async () => undefined);
  render(<AuthStateContext.Provider value={auth('form.design')}><MemoryRouter>
    <FormFhir templateId={TEMPLATE} patients={[PATIENT]} ehrId="" onPatient={() => undefined} onExtension={onExtension} {...props}
      form={{ id: 'draft', parent_id: 'line', name: 'Vitalwerte', version: '1.1.0-draft', status: 'draft', canonical_json: definition([FIELD.systolic, FIELD.position]), ...form }} />
  </MemoryRouter></AuthStateContext.Provider>);
  return { calls, onExtension };
}
const template = (extra: Partial<MappingTemplateDetail> = {}) => ({ [`GET /mappings/templates/${TEMPLATE}`]: detail({ forms: [saved], ...extra }) });

it('is about the form as it stands on the screen, not about its saved version', async () => {
  mount(template(), { canonical_json: definition([FIELD.systolic, FIELD.comment, FIELD.position]) });
  expect(await screen.findByRole('heading', { name: '2 von 3 Feldern kommen in FHIR an' })).toBeInTheDocument();
  const row = document.querySelector<HTMLElement>(`[data-field="${FIELD.comment}"]`)!;
  expect(within(row).getByTitle('In: Vitalwerte')).toBeInTheDocument();
  fireEvent.click(document.querySelector<HTMLElement>(`[data-field="${FIELD.systolic}"]`)!);
  expect(screen.queryByText('In anderen Formularen'), 'the version before is the same form').toBeNull();
});

it('opens at the field someone came from', async () => {
  mount(template(), {}, { field: FIELD.position });
  expect(await screen.findByText('Geht verloren')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'Position' })).toBeInTheDocument();
});

it('takes the resource to look for from the mapping', async () => {
  const { onExtension } = mount(template());
  fireEvent.click(await screen.findByRole('checkbox', { name: /ob das Dokument in FHIR angekommen ist, als Messwert oder Beobachtung \(Observation\)/ }));
  await waitFor(() => expect(onExtension).toHaveBeenCalledWith(FORM_FHIR_MAPPING_EXTENSION_KEY, { resourceType: 'Observation' }));
  expect(screen.queryByLabelText(/FHIR-Ressource, die entstehen soll/)).toBeNull();
});

it('does not promise a check for the data of a person, who has an id of their own in FHIR', async () => {
  mount(template({ resourceType: 'Patient' }));
  expect(await screen.findByText(/Eine Person hat in FHIR eine eigene Kennung/)).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Jetzt prüfen' })).toBeNull();
});

it('points out a form that looks for the wrong resource, and stops looking on request', async () => {
  const { onExtension } = mount(template(), { canonical_json: definition([FIELD.systolic], { [FORM_FHIR_MAPPING_EXTENSION_KEY]: { resourceType: 'Condition' } }) });
  fireEvent.click(await screen.findByRole('button', { name: 'Auf Observation umstellen' }));
  await waitFor(() => expect(onExtension).toHaveBeenLastCalledWith(FORM_FHIR_MAPPING_EXTENSION_KEY, { resourceType: 'Observation' }));
  await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(onExtension).toHaveBeenLastCalledWith(FORM_FHIR_MAPPING_EXTENSION_KEY, undefined));
});

it('saves the folder and shows what it becomes this year', async () => {
  const { onExtension } = mount(template());
  fireEvent.change(await screen.findByLabelText('Ordner-Pfad'), { target: { value: ' Messwerte/{year} ' } });
  expect(screen.getByText(`Messwerte/${new Date().getFullYear()}`)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onExtension).toHaveBeenCalledWith(FORM_FOLDER_PATH_EXTENSION_KEY, { path: 'Messwerte/{year}' }));
});

it('changes nothing in a published version and says why', async () => {
  mount(template(), { status: 'published', version: '1.0.0' });
  expect(await screen.findByText(/gehören zu Version 1.0.0. Die ist veröffentlicht/)).toBeInTheDocument();
  expect(screen.getByRole('checkbox')).toBeDisabled();
  expect(screen.getByLabelText('Ordner-Pfad')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();
});

it('does not head proposals as if something already arrived', async () => {
  mount(template({ resourceType: null, mappings: [], run: undefined, blocked: { code: 'no-mapping', message: '' }, suggestion: { resourceType: 'Observation' } }));
  expect(await screen.findByRole('heading', { name: 'Aus diesem Formular wird in FHIR noch nichts' })).toBeInTheDocument();
});

it('works without a list of mappings: the resource is typed in, and there is no empty picture', async () => {
  const system = { name: 'Klinik', problem: { code: 'not-configured', message: 'Für diese Verbindung ist kein Mapping-Service eingetragen.' } };
  const { onExtension } = mount(template({ system, resourceType: null, mappings: [], run: undefined, blocked: system.problem, suggestion: { resourceType: 'Observation' } }));
  const typed = await screen.findByLabelText(/FHIR-Ressource, die entstehen soll/);
  expect(typed).toHaveValue('Observation');
  expect(screen.getByRole('heading', { name: 'Was aus diesem Formular in FHIR wird' }), 'nobody knows whether there is a mapping').toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Felder und FHIR-Ziele' })).toBeNull();
  fireEvent.change(typed, { target: { value: 'Procedure' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Prozedur|Procedure/ }));
  await waitFor(() => expect(onExtension).toHaveBeenCalledWith(FORM_FHIR_MAPPING_EXTENSION_KEY, { resourceType: 'Procedure' }));
});

it('keeps both settings within reach when the connected system does not answer', async () => {
  mount({});
  expect(await screen.findByRole('alert')).toHaveTextContent('Nicht gefunden');
  expect(screen.getByLabelText('Ordner-Pfad')).toBeEnabled();
  expect(screen.getByRole('checkbox')).toBeInTheDocument();
});

const observation = (id: string, versionId = '1') => ({ resource: { resourceType: 'Observation', id, meta: { versionId } } });
const composition = { reference: 'doc-1::local::1', flat: { 'ctx/time': '2026-12-01T10:00:00Z' } };
it.each([
  ['the last document is there', { status: 'ok', resourceType: 'Observation', bundle: { entry: [observation('other'), observation('doc-1')] }, composition }, 'Das zuletzt gespeicherte Dokument ist als Messwert oder Beobachtung (Observation) angekommen.'],
  ['only its version before the last change is there', { status: 'ok', resourceType: 'Observation', bundle: { entry: [observation('doc-1')] }, composition: { ...composition, reference: 'doc-1::local::2' } }, /liegt in FHIR noch eine ältere Fassung/],
  ['only older ones are there', { status: 'ok', resourceType: 'Observation', bundle: { entry: [observation('other')] }, composition }, 'Das zuletzt gespeicherte Dokument ist nicht unter den neuesten Einträgen vom Typ Messwert oder Beobachtung (Observation).'],
  ['nothing is there', { status: 'ok', resourceType: 'Observation', bundle: {}, composition }, 'Das zuletzt gespeicherte Dokument ist nicht angekommen: In FHIR gibt es für diese Person keinen Eintrag vom Typ Messwert oder Beobachtung (Observation).'],
  ['nothing was sent yet', { status: 'ok', resourceType: 'Observation', bundle: {} }, 'onEHR findet für diese Person kein Dokument aus diesem Formular.'],
  ['the person is unknown in FHIR', { status: 'no-fhir-patient' }, /kennt onEHR keine FHIR-ID/],
])('looks for the last document of a person: %s', async (_case, answer, says) => {
  const { calls } = mount({ ...template(), 'POST /forms/draft/fhir-verify': answer }, {}, { ehrId: 'ehr-1' });
  expect(await screen.findByRole('option', { name: 'Test, Anna · P-1' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Jetzt prüfen' }));
  expect(await screen.findByText(says)).toBeInTheDocument();
  expect(calls.find(({ method }) => method === 'POST')!.body).toEqual({ ehrId: 'ehr-1', resourceType: 'Observation' });
});

it('says what became of the documents sent last, and looks again when someone comes back', async () => {
  const arrival = (id: string, state: string, ehrId = 'ehr-1') => ({ id, at: '2026-12-25T10:00:00Z', ehrId, resourceType: 'Observation', state });
  let arrivals = [arrival('b', 'missing'), arrival('a', 'failed', 'ehr-of-someone-unknown')];
  mount({ ...template(), 'GET /forms/draft/fhir-arrivals': () => arrivals });
  expect(await screen.findByText(/Zuletzt abgesendet, geprüft am 25\.12\.26, .*: Das Dokument war nach 30 Sekunden noch nicht in FHIR\./)).toBeInTheDocument();
  const list = screen.getByText('Die letzten 2 Prüfungen').closest('details')!;
  expect(within(list).getAllByRole('listitem', { hidden: true }).map((row) => row.textContent!.replace(/^[\d., :]+/, ''))).toEqual(['Test, Anna · P-1nicht angekommen', 'unklar']);
  arrivals = [arrival('c', 'arrived'), ...arrivals];
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(await screen.findByText(/Das Dokument ist in FHIR angekommen\./)).toBeInTheDocument();
});
