import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileFormDefinitionScript } from '../../../api/src/scripting/formScriptCompiler';
import { ScriptWorker } from '../test/scriptWorker';
import FormRuntime from './FormRuntime';

// The forms in tests/fixtures/test-forms, filled in the way a user does, with
// their scripts compiled by the server's compiler and run in the real script
// runtime. apps/api/tests/integration/test-forms.test.js stores the same
// values in an EHRbase and checks the Composition.
const directory = resolve(__dirname, '../../../../tests/fixtures/test-forms');
const read = (name: string) => readFileSync(resolve(directory, name), 'utf8');
const expected = JSON.parse(read('values.json'));

function testForm(name: string) {
  const definition = {
    id: name, version: '1.0.0', schemaVersion: '1.0', revision: 0, status: 'published', bindings: {}, locales: {}, settings: {}, extensions: {},
    ...JSON.parse(read(`${name}.form.json`)),
    formScript: { language: 'typescript', source: read(`${name}.script.ts`), compiled: '', generatedTypes: '', diagnostics: [] },
  };
  const compiled = compileFormDefinitionScript(definition);
  expect(compiled.document.diagnostics).toEqual([]);
  return { ...definition, formScript: compiled.document };
}

const ICD = expected.diagnose.diagnose.mappings[0].terminologyId;
const concept = ({ code, version, display }: Record<string, string>) => ({ namespace: ICD, namespaceVersion: version, code, display });
const CONCEPTS = [expected.aufnahme.vorerkrankungen[0], expected.diagnose].map((row) => concept(row.diagnose.mappings[0]));

beforeEach(() => {
  vi.stubGlobal('Worker', ScriptWorker);
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const { pathname, searchParams } = new URL(input, 'http://localhost');
    const code = searchParams.get('code');
    const body = pathname.endsWith('/terminology/search')
      ? CONCEPTS.filter((item) => item.display.toLowerCase().includes(searchParams.get('query')!.toLowerCase()))
      : CONCEPTS.some((item) => item.code === code) ? { status: 'valid' } : { status: 'invalid-code' };
    return { ok: true, status: 200, json: async () => body } as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** The controls of a field; in a repeated group of all its rows. */
function controls(label: string): Control[] {
  return screen.queryAllByText(label, { selector: 'label > span' })
    .flatMap((node) => [...node.closest('label')!.parentElement!.parentElement!.querySelectorAll<Control>('input, select, textarea')]);
}
const enter = (label: string, value: string, index = 0) => fireEvent.change(controls(label)[index], { target: { value } });
const shows = (label: string, value: string) => waitFor(() => expect(controls(label)[0]?.value).toBe(value));

async function show(name: string, props: Record<string, unknown> = {}) {
  const definition = testForm(name);
  const onSubmit = vi.fn();
  const element = (extra: Record<string, unknown>) => <FormRuntime definition={definition} onSubmit={onSubmit} {...extra} />;
  const view = render(element(props));
  // The script has started once it has changed the form.
  if (name === 'aufnahme') await waitFor(() => expect(controls('BMI')[0]).toBeDisabled(), { timeout: 20_000 });
  return { onSubmit, update: (extra: Record<string, unknown>) => view.rerender(element(extra)) };
}
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Formular absenden' }));

async function code(label: string, search: string, index: number) {
  enter(label, search, index);
  fireEvent.mouseDown(await screen.findByRole('option', { name: new RegExp(search, 'i') }));
}

async function fillAdmission() {
  enter('Aufnahmegrund', 'Akute Atemnot');
  enter('Aufnahmezeitpunkt', '2026-03-01T10:15');
  enter('Aufnahmeart', 'at0005');
  enter('Körpergewicht', '96.5');
  enter('Körpergewicht', 'kg', 1);
  enter('Größe in cm', '176');
  enter('Schmerzskala', 'at0011');
  enter('Allergien bekannt', 'false');
  enter('Voroperationen, je Zeile eine', 'Appendektomie 1998\nKnie-TEP 2015');
  await shows('BMI', '31.2');
  await shows('Hinweis', 'BMI 31,2: Adipositas');
  await shows('Anzahl Voroperationen', '2');
}

// Whole forms with scripts take a while when all suites run side by side.
vi.setConfig({ testTimeout: 20_000 });

describe('test forms', () => {
  it('fills in the admission: computed values, options from the script, coded rows', async () => {
    const { onSubmit } = await show('aufnahme');
    expect([...(controls('Aufnahmeart')[0] as HTMLSelectElement).options].map((option) => option.text)).toEqual(['Bitte auswählen', 'Notfall', 'Geplant']);
    await fillAdmission();
    const add = screen.getByRole('button', { name: /\+ Vorerkrankungen|hinzufügen/i });
    fireEvent.click(add);
    enter('Diagnose', 'Arterielle Hypertonie');
    fireEvent.click(screen.getByText(/\+ Code hinzufügen/i));
    await code('Diagnose', 'Hypertonie', 1);
    enter('Seit', '2015-06-01T00:00');
    enter('Schweregrad', 'at0023');
    fireEvent.click(add);
    fireEvent.change(controls('Diagnose').at(-1)!, { target: { value: 'Knieprobleme' } });
    send();
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    // The BMI is shown, not stored.
    expect(onSubmit.mock.calls[0][0]).toEqual(expected.aufnahme);
  });

  it('fills in the diagnosis: the script reads the attached codes', async () => {
    const { onSubmit } = await show('diagnose');
    enter('Diagnose', 'Vorhofflimmern');
    send();
    await screen.findAllByText(/Diagnose: Bitte auch einen Code auswählen/);
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/\+ Code hinzufügen/i));
    // A short list can be read without knowing what to type.
    fireEvent.focus(controls('Diagnose')[2]);
    expect(await screen.findAllByRole('option', { name: new RegExp(CONCEPTS.map((item) => item.code).join('|')) })).toHaveLength(CONCEPTS.length);
    await code('Diagnose', 'Vorhofflimmern', 2);
    fireEvent.click(screen.getByText(/\+ Code hinzufügen/i));
    await shows('Kommentar', 'Kodiert: I48.9');
    const second = controls('Diagnose').slice(-2);
    fireEvent.change(second[0], { target: { value: 'urn:test:hausliste' } });
    fireEvent.change(controls('Diagnose').at(-1)!, { target: { value: 'HERZ-07' } });
    await shows('Kommentar', 'Kodiert: I48.9, HERZ-07');
    await shows('Diagnosesicherheit', 'at0076');
    await waitFor(() => { send(); expect(onSubmit).toHaveBeenCalled(); });
    expect(onSubmit.mock.calls[0][0]).toEqual(expected.diagnose);
  });

  it('hides and clears a field, requires it, and refuses a date in the future', async () => {
    const { onSubmit } = await show('aufnahme');
    await fillAdmission();
    enter('Aufnahmeart', 'at0006');
    await waitFor(() => expect(controls('Schmerzskala')).toHaveLength(0));
    enter('Aufnahmeart', 'at0005');
    await shows('Schmerzskala', '');
    send();
    await screen.findAllByText(/Schmerzskala ist ein Pflichtfeld/);
    // Named, marked and in focus: also for those who can't see the red border.
    const pain = screen.getByRole('combobox', { name: 'Schmerzskala' });
    expect(pain).toBeInvalid();
    expect(pain).toHaveAccessibleDescription(/Schmerzskala ist ein Pflichtfeld/);
    await waitFor(() => expect(pain).toHaveFocus());
    enter('Schmerzskala', 'at0010');
    enter('Aufnahmezeitpunkt', '2999-01-01T00:00');
    await waitFor(() => expect(screen.getAllByText(/liegt in der Zukunft/).length).toBeGreaterThan(0));
    send();
    expect(onSubmit).not.toHaveBeenCalled();
    enter('Aufnahmezeitpunkt', '2026-03-01T10:15');
    await waitFor(() => { send(); expect(onSubmit).toHaveBeenCalled(); });
  });

  it('a warning from the script does not stop a script that checks isValid()', async () => {
    const { onSubmit } = await show('aufnahme');
    await fillAdmission();
    enter('Körpergewicht', '260');
    await screen.findByText(/Ungewöhnlich hohes Gewicht/);
    send();
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });

  it('shows a stored document again, with the values that are computed only for display', async () => {
    const stored = { ...expected.aufnahme, zeitpunkt: '2026-03-01T09:15:00Z' };
    const { onSubmit, update } = await show('aufnahme', { initialValues: stored });
    await shows('BMI', '31.2');
    expect(controls('Allergien bekannt')[0].value).toBe('false');
    expect(controls('Aufnahmezeitpunkt')[0].value).not.toBe('');
    // The host hands over the same document again, e.g. after a draft was saved.
    update({ initialValues: { ...stored } });
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(controls('BMI')[0].value).toBe('31.2');
    send();
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toEqual(stored);
  });

  it('calculates a quantity that so far has nothing but its unit', async () => {
    // As a patient link stores it: the result is missing, optional inputs were never touched.
    const quantity = (id: string, label: string, readOnly = false) => ({ type: 'input-quantity', id, name: id, label, readOnly, unitOptions: [{ unit: 'min' }] });
    const definition = {
      id: 'schlaf', name: 'Schlaf', version: '1.0.0', schemaVersion: '1.0', revision: 0, status: 'published', bindings: {}, locales: {}, settings: {}, extensions: {}, sourceTemplates: [],
      layout: { type: 'form', children: [quantity('liegezeit', 'Liegezeit'), quantity('wach', 'Wach'), { type: 'input-text', id: 'grund', name: 'grund', label: 'Grund' }, quantity('dauer', 'Schlafdauer', true)] },
      formScript: { language: 'typescript', compiled: '', generatedTypes: '', diagnostics: [], source: `import { defineFormScript } from "@formbuilder/runtime";
        export default defineFormScript(({ form }) => {
          form.computed("dauer", { dependsOn: ["liegezeit", "wach", "grund"], calculate: ({ liegezeit, wach }) => liegezeit?.magnitude == null ? null : { magnitude: liegezeit.magnitude - (wach?.magnitude ?? 0), unit: "min" } });
        });` },
    } as any;
    const compiled = compileFormDefinitionScript(definition);
    const empty = { magnitude: null, unit: 'min' };
    render(<FormRuntime definition={{ ...definition, formScript: compiled.document }} initialValues={{ liegezeit: { magnitude: 410, unit: 'min' }, wach: empty, dauer: empty } as any} onSubmit={vi.fn()} />);
    await waitFor(() => expect(controls('Schlafdauer')[0]?.value).toBe('410'), { timeout: 20_000 });
  });

  it('keeps a stored result when the document does not contain its inputs', async () => {
    // The template has no place for the height and the list of operations.
    const { groesse, operationen, ...stored } = expected.aufnahme;
    const { onSubmit, update } = await show('aufnahme', { initialValues: stored });
    for (let handedOver = 0; handedOver < 2; handedOver += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      expect(controls('Anzahl Voroperationen')[0].value).toBe('2');
      expect(controls('Hinweis')[0].value).toBe('BMI 31,2: Adipositas');
      update({ initialValues: { ...stored } });
    }
    send();
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toEqual(stored);

    // A changed input counts: the old hint does not belong to the new weight.
    enter('Körpergewicht', '60');
    await shows('Hinweis', '');
    enter('Größe in cm', '140');
    await shows('Hinweis', 'BMI 30,6: Adipositas');
    expect(controls('Anzahl Voroperationen')[0].value).toBe('2');
    enter('Voroperationen, je Zeile eine', 'Appendektomie 1998');
    await shows('Anzahl Voroperationen', '1');
    void groesse; void operationen;
  });
});

it('fills the Hub mobility section with the template unit and zero breaks', async () => {
  const bundle = JSON.parse(readFileSync(resolve(__dirname, '../../../../examples/bundles/mobilitaet/mobilitaet.json'), 'utf8'));
  const definition = bundle.content.forms.find((form: { name: string }) => form.name === 'Mobilisation').definition;
  const onSubmit = vi.fn();
  render(<FormRuntime definition={definition} onSubmit={onSubmit}/>);
  await waitFor(() => expect(controls('Gehstrecke')[1]).toHaveValue('m'));
  enter('Zeitpunkt', '2026-12-02T09:00');
  enter('Gehstrecke', '80');
  enter('Unterstützung', 'at0005');
  enter('Anzahl der Pausen', '0');
  enter('Nächstes Ziel', 'Ziel 2');
  enter('Verlaufsnotiz', 'Einheit 2');
  send();
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    strecke: { magnitude: 80, unit: 'm' }, hilfe: 'at0005', pausen: 0, ziel: 'Ziel 2', notiz: 'Einheit 2',
  });
});

function openDiary(slug: string) {
  const bundle = JSON.parse(readFileSync(resolve(__dirname,'../../../../examples/bundles',slug,slug+'.json'),'utf8'));
  const entry = bundle.content.forms.find((form:{isComposition:boolean})=>!form.isComposition);
  const onSubmit = vi.fn();
  render(<FormRuntime definition={entry.definition} onSubmit={onSubmit}/>);
  return onSubmit;
}

it('Trinkprotokoll computes a read-only total and reveals the note only when needed', async () => {
  openDiary('trinken');
  await waitFor(()=>expect(controls('Notiz')).toHaveLength(0),{timeout:8000});
  enter('Je Portion','150');
  enter('Portionen','2');
  await shows('Gesamtmenge','300');
  expect(controls('Gesamtmenge')[0]).toBeDisabled();
  expect(controls('Gesamtmenge')[1]).toHaveValue('mL');
  fireEvent.click(controls('Besonderheit')[0]);
  await waitFor(()=>expect(controls('Notiz')).toHaveLength(1));
  enter('Notiz','Demo');
  fireEvent.click(controls('Besonderheit')[0]);
  await waitFor(()=>expect(controls('Notiz')).toHaveLength(0));
},15000);

it('Schlafprotokoll calculates across midnight and subtracts awake minutes', async () => {
  openDiary('schlaf');
  await waitFor(()=>expect(controls('Wachzeit')).toHaveLength(0),{timeout:8000});
  enter('Eingeschlafen','2026-12-02T22:00');
  enter('Aufgewacht','2026-12-03T06:00');
  await shows('Schlafdauer','480');
  fireEvent.click(controls('Unterbrochen')[0]);
  await waitFor(()=>expect(controls('Wachzeit')).toHaveLength(2));
  enter('Wachzeit','30');
  await shows('Schlafdauer','450');
  expect(controls('Schlafdauer')[1]).toHaveValue('min');
  fireEvent.click(controls('Unterbrochen')[0]);
  await shows('Schlafdauer','480');
},15000);

it('keeps history details optional and validates the sequence of dates', async () => {
  const submit = openDiary('allergien');
  const group = screen.getByText('Exposition und Verlauf').closest('details')!;
  expect(group.open).toBe(false);
  group.querySelector('summary')!.click();
  enter('Auslöser / Substanz', 'Latex');
  enter('Erfasst am', '2026-03-02T15:00');
  enter('Beobachtete Reaktion oder Angabe zur Unklarheit', 'Hautrötung');
  enter('Beginn der Reaktion', '2026-03-02T12:00');
  enter('Abklingen', '2026-03-02T11:00');
  send();
  expect(await screen.findAllByText(/Das Ende liegt vor dem Beginn/, {}, {timeout: 6000})).not.toHaveLength(0);
  expect(submit).not.toHaveBeenCalled();
  enter('Abklingen', '2026-03-02T13:00');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Formular absenden' })).toBeEnabled());
  send();
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
}, 15000);
