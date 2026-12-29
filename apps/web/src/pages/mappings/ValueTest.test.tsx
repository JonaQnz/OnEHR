import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { MappingTemplateDetail, MappingTest, MappingTestValues } from 'core';
import { AuthStateContext } from '../../components/authState';
import { auth, detail, FIELD, run, stubApi, TEMPLATE, type Call } from '../../test/mappings';
import MappingTemplate from './MappingTemplate';
import { TYPING_PAUSE } from './useMappingTest';

const GET = `GET /mappings/templates/${TEMPLATE}`;
const TESTS = `POST /mappings/templates/${TEMPLATE}/tests`;
const START: MappingTestValues = { [FIELD.systolic]: { value: '101', unit: 'mm[Hg]' }, [FIELD.comment]: { value: 'Testwert 1' }, [FIELD.position]: { value: 'at1' } };

/** The other system: takes over the number, and the comment only when it comes with a code. */
const convert = (values: MappingTestValues) => ({
  resourceType: 'Observation', id: 'x',
  component: [{ code: { coding: [{ system: 'http://loinc.org', code: '8480-6' }] }, valueQuantity: { value: Number(values[FIELD.systolic]?.value) } }],
  ...(values[FIELD.comment]?.code ? { note: [{ text: values[FIELD.comment].value }] } : {}),
});
const answer = (values: MappingTestValues): MappingTest => ({ values, document: { values }, resource: convert(values), at: '2026-12-01T10:05:00Z', milliseconds: 1840, left: false });
const valuesOf = ({ body }: Call): MappingTestValues => (body as { values: MappingTestValues }).values;

const page = (): MappingTemplateDetail => {
  const base = detail();
  return {
    ...base, test: { values: START, units: { [FIELD.systolic]: ['mm[Hg]'] } },
    fields: base.fields.map((field) => (field.flatPath === FIELD.position ? { ...field, options: [{ code: 'at1', text: 'Stehend' }, { code: 'at2', text: 'Sitzend' }] } : field)),
    run: { ...base.run!, sample: { document: {}, resource: { ...convert(START), note: [{ text: 'Testwert 1' }] } } },
  };
};
async function mount(answers: Record<string, unknown> = {}, search = ''): Promise<Call[]> {
  const calls = stubApi({ [GET]: page(), [TESTS]: (call: Call) => answer(valuesOf(call)), ...answers });
  const router = createMemoryRouter([{ path: '/mappings/:templateId', element: <MappingTemplate /> }], { initialEntries: [`/mappings/${TEMPLATE}${search}`] });
  render(<AuthStateContext.Provider value={auth('form.design')}><RouterProvider router={router} /></AuthStateContext.Provider>);
  await pass(0);
  return calls;
}
const pass = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
const tests = (calls: Call[]) => calls.filter(({ method }) => method === 'POST').map(valuesOf);
const input = (label: string) => screen.getByLabelText(`Testwert für „${label}“`);
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
const bar = () => screen.getByRole('status', { name: 'Test der Werte' });
const side = () => within(screen.getByRole('complementary', { name: 'Einzelheiten' }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('opens with the values of the last run and saves nothing', async () => {
  const calls = await mount();
  expect(input('Systolisch')).toHaveValue('101');
  expect(input('Position')).toHaveDisplayValue('Stehend');
  expect(document.querySelector('.flow-place q')).toHaveTextContent('101');
  expect(bar()).toHaveTextContent('Jede Änderung speichert auf „Demo-System“ ein Testdokument beim erfundenen Patienten und löscht es gleich wieder.');
  await pass(5000);
  expect(tests(calls)).toEqual([]);
});

it('tests a typed value once the typing pauses, and shows what stands in FHIR', async () => {
  const calls = await mount();
  type('Systolisch', '12');
  await pass(TYPING_PAUSE - 100);
  type('Systolisch', '120,5');
  await pass(TYPING_PAUSE - 100);
  expect(tests(calls), 'not for every key').toEqual([]);
  await pass(100);
  expect(tests(calls)).toEqual([{ ...START, [FIELD.systolic]: { value: '120.5', unit: 'mm[Hg]' } }]);
  expect(bar()).toHaveTextContent('„Systolisch“ kommt an:');
  expect(bar()).toHaveTextContent('Geprüft in 1,8 s, Testdokument wieder gelöscht.');
  expect(document.querySelector('.flow-place q.is-fresh')).toHaveTextContent('120.5');
  // The comment arrived in the run with a code only this system knows about.
  expect(bar()).toHaveTextContent('Dadurch kommt „Kommentar“ nicht mehr an.');
});

it('does not wait after Enter or a choice, and says when a value gets lost', async () => {
  const calls = await mount();
  type('Systolisch', '99');
  fireEvent.keyDown(input('Systolisch'), { key: 'Enter' });
  await pass(0);
  expect(tests(calls)).toHaveLength(1);
  fireEvent.blur(input('Systolisch'));
  await pass(TYPING_PAUSE);
  expect(tests(calls), 'the same value is not tested twice').toHaveLength(1);

  fireEvent.change(input('Position'), { target: { value: 'at2' } });
  await pass(0);
  expect(tests(calls)[1][FIELD.position]).toEqual({ value: 'at2' });
  expect(bar()).toHaveTextContent('„Position“ kommt nicht in FHIR an.');
});

it('runs one test at a time and then the latest values', async () => {
  const waiting: Array<() => void> = [];
  const calls = await mount();
  const fetchNow = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const response = await fetchNow(url, init);
    if (init?.method === 'POST') await new Promise<void>((resolve) => { waiting.push(resolve); });
    return response;
  }));
  for (const value of ['110', '115', '119']) {
    type('Systolisch', value);
    fireEvent.keyDown(input('Systolisch'), { key: 'Enter' });
    await pass(0);
  }
  expect(tests(calls).map((values) => values[FIELD.systolic].value)).toEqual(['110']);
  expect(bar()).toHaveTextContent('Testdokument wird gespeichert und in FHIR nachgesehen');
  waiting.shift()!();
  await pass(0);
  expect(tests(calls).map((values) => values[FIELD.systolic].value)).toEqual(['110', '119']);
  expect(input('Systolisch'), 'the answer does not overwrite what was typed since').toHaveValue('119');
  waiting.shift()!();
  await pass(0);
  expect(bar()).toHaveTextContent('Teilwert · systolisch = 119');
});

it('tries a text with a code', async () => {
  const calls = await mount({}, `?field=${encodeURIComponent(FIELD.comment)}`);
  fireEvent.change(side().getByLabelText('Code dazu'), { target: { value: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm' } });
  await pass(0);
  const code = { value: 'Testwert 1', code: 'I10.90', terminology: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm' };
  expect(tests(calls)[0][FIELD.comment]).toEqual(code);
  expect(bar()).toHaveTextContent('„Kommentar“ kommt an: Kommentar = Testwert 1');
  fireEvent.click(side().getByLabelText('als kodierter Text'));
  await pass(0);
  expect(tests(calls)[1][FIELD.comment]).toEqual({ ...code, coded: true });
  fireEvent.click(side().getByRole('button', { name: 'leer lassen' }));
  await pass(0);
  expect(tests(calls)[2][FIELD.comment]).toEqual({ value: '' });
  expect(bar()).toHaveTextContent('„Kommentar“ ist jetzt leer.');
});

it('marks a value that was refused and keeps the picture from before', async () => {
  const refusal = (code: string, error: string, path?: string) => new Response(JSON.stringify({ code, error, messages: path ? [{ path }] : [] }), { status: 422 });
  let next: () => unknown = () => refusal('wrong-value', '„viel“ ist keine Zahl.', FIELD.systolic);
  const calls = await mount({ [TESTS]: (call: Call) => next() ?? answer(valuesOf(call)) });
  const enter = async (value: string) => { type('Systolisch', value); fireEvent.keyDown(input('Systolisch'), { key: 'Enter' }); await pass(0); };
  await enter('viel');
  expect(bar()).toHaveTextContent('„Systolisch“: „viel“ ist keine Zahl. Das Bild zeigt noch den Stand davor.');
  expect(input('Systolisch')).toHaveAttribute('aria-invalid', 'true');
  expect(document.querySelector('.flow-place q')).toHaveTextContent('101');

  next = () => refusal('refused', '/content[a]/value: The value 5000.0 must be at least 0 and less than 1,000');
  await enter('5000');
  expect(bar()).toHaveTextContent('„Systolisch“: EHRbase nimmt das Dokument so nicht an. Der Wert muss mindestens 0 und kleiner als 1.000 sein.');

  next = () => ({ ...answer(START), resource: undefined });
  await enter('7');
  expect(bar()).toHaveTextContent('Mit diesen Werten kommt das ganze Dokument nicht in FHIR an, auch die anderen Felder nicht.');

  next = () => undefined;
  fireEvent.click(within(bar()).getByRole('button', { name: 'Zurücksetzen' }));
  expect(input('Systolisch')).toHaveValue('101');
  expect(input('Systolisch')).not.toHaveAttribute('aria-invalid');
  expect(within(bar()).queryByRole('button', { name: 'Zurücksetzen' })).toBeNull();
  await pass(TYPING_PAUSE);
  expect(tests(calls), 'going back saves nothing').toHaveLength(3);
});

it('says when the test document is still there', async () => {
  await mount({ [TESTS]: (call: Call) => ({ ...answer(valuesOf(call)), left: true }) });
  fireEvent.change(input('Position'), { target: { value: '' } });
  await pass(0);
  expect(bar()).toHaveTextContent('Das Testdokument ließ sich nicht löschen. Der nächste Test holt das nach.');
});

it('does not test a value after the page was left', async () => {
  const calls = await mount();
  type('Systolisch', '120');
  cleanup();
  await pass(TYPING_PAUSE * 2);
  expect(tests(calls)).toEqual([]);
});

it('locks the values during a run', async () => {
  const running = run(TEMPLATE, { id: 'new', status: 'running', step: 'all', finishedAt: undefined });
  await mount({ [GET]: { ...page(), latest: running }, 'GET /mappings/probes/new': running });
  expect(input('Systolisch')).toBeDisabled();
  expect(bar()).toHaveTextContent('Das geht wieder, sobald der Probelauf fertig ist.');
});

it('has no test values where the system permits no tests', async () => {
  await mount({ [GET]: detail() });
  expect(screen.queryByRole('status', { name: 'Test der Werte' })).toBeNull();
  expect(screen.queryByLabelText('Testwert für „Systolisch“')).toBeNull();
});
