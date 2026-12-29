import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildCanonicalComposition, fromOpenEhrFlatComposition, toOpenEhrFlatComposition } from 'openehr-engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileFormDefinitionScript } from '../../../api/src/scripting/formScriptCompiler';
import { ScriptWorker } from '../test/scriptWorker';
import FormRuntime from './FormRuntime';

// A repeatable group inside a repeatable group: the analytes of a finding, the
// doses of an order. The inner rows live in the outer row they belong to.
// FormRuntime.repeatableGroupControls.test.tsx covers a single level.
const field = (id: string, extra = {}) => ({
  id, name: id, label: id, type: 'input-text', binding: { templateAlias: 't', path: `/${id}`, rmType: 'DV_TEXT' }, ...extra,
});
const group = (id: string, children: unknown[], extra = {}) => ({
  type: 'container', id, label: id, repeatable: true, repeatMin: 0, repeatMax: -1, children, ...extra,
});
const formWith = (...children: unknown[]) => ({
  id: 'form', name: 'Labor', version: '1.0.0', locales: { en: {} }, bindings: {},
  sourceTemplates: [{ alias: 't', id: 't.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children },
}) as any;
const labor = ({ outer = {}, inner = {}, a = {}, b = {} } = {}) => formWith(
  group('Befund', [field('Untersuchung', a), group('Analyt', [field('Bezeichnung', b)], inner)], outer),
);
const VALUES = {
  Befund: [
    { Untersuchung: 'Blutbild', Analyt: [{ Bezeichnung: 'Hb' }, { Bezeichnung: 'Leukozyten' }] },
    { Untersuchung: 'Elektrolyte', Analyt: [{ Bezeichnung: 'Natrium' }] },
  ],
} as any;

function show(definition: any, initialValues: any = VALUES, props: Record<string, unknown> = {}) {
  let values: any;
  render(<FormRuntime definition={definition} initialValues={initialValues} showSubmit={false} showHeader={false} onValuesChange={(next) => { values = next; }} {...props} />);
  return { values: () => values };
}
const shown = (value: string) => screen.getByDisplayValue(value);
const type = (value: string, next: string) => fireEvent.change(shown(value), { target: { value: next } });
/** The frame of a group, by its heading: one for every outer row. */
const groups = (title: string) => screen.getAllByRole('heading', { name: title }).map((heading) => heading.closest('section')!);
/** The card of a row, by its title. */
const card = (title: string, within_: HTMLElement = document.body) => within(within_).getByText(title, { selector: 'strong' }).parentElement!.parentElement!;
/** A button in the title line of a card, not one of the rows in it. */
const press = (row: HTMLElement, name: string) => fireEvent.click(within(row.firstElementChild as HTMLElement).getByRole('button', { name }));
const add = (frame: HTMLElement) => fireEvent.click(within(frame).getAllByRole('button', { name: '+ Eintrag hinzufügen' }).at(-1)!);

describe('FormRuntime nested repeatable groups', () => {
  it('shows the inner rows in the outer row they belong to', () => {
    show(labor());
    const [first, second] = groups('Analyt');
    expect(within(first).getAllByRole('textbox').map((input) => (input as HTMLInputElement).value)).toEqual(['Hb', 'Leukozyten']);
    expect(within(second).getAllByRole('textbox').map((input) => (input as HTMLInputElement).value)).toEqual(['Natrium']);
  });

  it('writes an answer into its own row and leaves all others alone', () => {
    const { values } = show(labor());
    type('Natrium', 'Kalium');
    expect(values()).toEqual({ Befund: [VALUES.Befund[0], { Untersuchung: 'Elektrolyte', Analyt: [{ Bezeichnung: 'Kalium' }] }] });
  });

  it('adds, duplicates, moves and removes inner rows in their outer row, never at the top', () => {
    const { values } = show(labor());
    const inner = (row: number) => values().Befund[row].Analyt.map((item: any) => item.Bezeichnung);
    const second = () => groups('Analyt')[1];

    add(second());
    expect(inner(1)).toEqual(['Natrium', undefined]);
    press(card('Analyt 1', second()), 'Duplizieren');
    expect(inner(1)).toEqual(['Natrium', 'Natrium', undefined]);
    fireEvent.change(within(second()).getAllByRole('textbox')[1], { target: { value: 'Kalium' } });
    expect(inner(1)).toEqual(['Natrium', 'Kalium', undefined]);
    press(card('Analyt 1', second()), 'Nach unten verschieben');
    expect(inner(1)).toEqual(['Kalium', 'Natrium', undefined]);
    press(card('Analyt 3', second()), 'Entfernen');
    press(card('Analyt 1', second()), 'Entfernen');
    expect(inner(1)).toEqual(['Natrium']);

    expect(values()).toEqual(VALUES);
  });

  it('takes the inner rows along when an outer row is moved, duplicated or removed', () => {
    const { values } = show(labor());
    press(card('Befund 1'), 'Nach unten verschieben');
    expect(values().Befund).toEqual([VALUES.Befund[1], VALUES.Befund[0]]);

    press(card('Befund 1'), 'Duplizieren');
    expect(values().Befund).toEqual([VALUES.Befund[1], VALUES.Befund[1], VALUES.Befund[0]]);
    fireEvent.change(screen.getAllByDisplayValue('Natrium')[1], { target: { value: 'Kalium' } });
    expect(values().Befund.map((row: any) => row.Analyt[0].Bezeichnung)).toEqual(['Natrium', 'Kalium', 'Hb']);

    press(card('Befund 1'), 'Entfernen');
    expect(values().Befund.map((row: any) => row.Analyt.map((item: any) => item.Bezeichnung))).toEqual([['Kalium'], ['Hb', 'Leukozyten']]);
  });

  it('starts a new outer row the way the form starts: with the inner rows it needs and their defaults', () => {
    const definition = labor({ outer: { repeatMin: 1 }, inner: { repeatMin: 1 }, b: { defaultValue: 'Hb' } });
    const { values } = show(definition, {});
    const start = { Analyt: [{ Bezeichnung: 'Hb' }] };
    expect(values()).toEqual({ Befund: [start] });
    add(groups('Befund')[0]);
    expect(values()).toEqual({ Befund: [start, start] });
  });

  it('counts the limits of an inner group for each outer row', () => {
    show(labor({ inner: { repeatMin: 1, repeatMax: 2 } }));
    const [full, room] = groups('Analyt');
    const button = (frame: HTMLElement, name: string) => within(frame).getAllByRole('button', { name })[0];
    expect(button(full, '+ Eintrag hinzufügen')).toBeDisabled();
    expect(button(full, 'Duplizieren')).toBeDisabled();
    expect(button(full, 'Entfernen')).toBeEnabled();
    expect(button(room, '+ Eintrag hinzufügen')).toBeEnabled();
    expect(button(room, 'Entfernen')).toBeDisabled();
  });

  it('works three levels deep', () => {
    const { values } = show(formWith(group('A', [group('B', [group('C', [field('Wert')])])])), { A: [{ B: [] }, { B: [{ C: [] }, { C: [{ Wert: 'x' }] }] }] });
    type('x', 'y');
    add(groups('C')[0]);
    expect(values()).toEqual({ A: [{ B: [] }, { B: [{ C: [{}] }, { C: [{ Wert: 'y' }] }] }] });
  });

  // Until December 2026 inner rows were put at the top. Which outer row they
  // belong to is not known, so they are neither guessed at nor thrown away.
  it('leaves rows from before, stored outside any outer row, as they are', () => {
    const stray = [{ Bezeichnung: 'Kalium' }];
    const { values } = show(labor(), { ...VALUES, Analyt: stray });
    expect(screen.queryByDisplayValue('Kalium')).toBeNull();
    type('Natrium', 'Chlorid');
    expect(values().Analyt).toEqual(stray);
  });

  it('keeps the choices of two outer rows apart', () => {
    const options = [{ value: 'hoch', text: 'hoch' }, { value: 'tief', text: 'tief' }];
    const { values } = show(labor({ b: { type: 'input-select', uiElement: 'RadioButtons', options } }), {
      Befund: [{ Analyt: [{ Bezeichnung: 'hoch' }] }, { Analyt: [{ Bezeichnung: 'hoch' }] }],
    });
    const names = screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).name);
    expect(new Set(names).size).toBe(2);
    fireEvent.click(screen.getAllByRole('radio', { name: /tief/ })[1]);
    expect(values().Befund.map((row: any) => row.Analyt[0].Bezeichnung)).toEqual(['hoch', 'tief']);
    expect(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toEqual([true, false, false, true]);
  });
});

describe('messages and required marks of nested rows', () => {
  it('names a missing answer at its own row only', async () => {
    show(labor({ b: { required: true } }), { Befund: [{ Analyt: [{ Bezeichnung: 'Hb' }] }, { Analyt: [{ Bezeichnung: 'Natrium' }] }] });
    type('Natrium', '');
    fireEvent.blur(within(groups('Analyt')[1]).getByRole('textbox'));
    expect(within(groups('Analyt')[1]).getByText('Bezeichnung ist ein Pflichtfeld.')).toBeInTheDocument();
    expect(within(groups('Analyt')[0]).queryByText('Bezeichnung ist ein Pflichtfeld.')).toBeNull();
  });

  it('says at the inner group that it needs more entries, in the outer row that lacks them', () => {
    show(labor({ inner: { repeatMin: 1 } }), { Befund: [{ Analyt: [{}] }, { Analyt: [] }] }, { alwaysShowValidation: true });
    expect(within(groups('Analyt')[0]).queryByText(/Mindestens/)).toBeNull();
    expect(within(groups('Analyt')[1]).getByText('Analyt: Mindestens ein Eintrag nötig.')).toBeInTheDocument();
  });

  // Mandatory only where the optional part of the template is in use.
  const started = (extra = {}) => labor({
    a: { binding: { templateAlias: 't', path: '/lab/test', rmType: 'DV_TEXT' } },
    b: { binding: { templateAlias: 't', path: '/lab/analyte/name', rmType: 'DV_TEXT' }, requiredWithin: '/lab/analyte' },
    ...extra,
  });
  const withNote = (definition: any) => {
    definition.layout.children[0].children[1].children.push(field('Kommentar', { binding: { templateAlias: 't', path: '/lab/analyte/note', rmType: 'DV_TEXT' } }));
    return definition;
  };

  it('marks a field from the moment its own row is started', () => {
    show(withNote(started()), { Befund: [{ Analyt: [{}] }, { Analyt: [{}] }] });
    const names = () => screen.getAllByRole('textbox', { name: /Bezeichnung/ }).map((input) => input.getAttribute('aria-required'));
    expect(names()).toEqual([null, null]);
    fireEvent.change(screen.getAllByRole('textbox', { name: /Kommentar/ })[1], { target: { value: 'hämolytisch' } });
    expect(names()).toEqual([null, 'true']);
  });

  it('marks the column of an inner table in the outer row it is needed in', () => {
    show(withNote(started({ inner: { displayMode: 'table' } })), { Befund: [{ Analyt: [{}] }, { Analyt: [{ Kommentar: 'hämolytisch' }] }] });
    expect(screen.getAllByRole('columnheader', { name: /Bezeichnung/ }).map((heading) => heading.textContent)).toEqual(['Bezeichnung', 'Bezeichnung *']);
  });

  it('shows a hidden field in a folded part of the row that cannot do without it', () => {
    const definition = withNote(started());
    const inner = definition.layout.children[0].children[1];
    inner.children = [inner.children[1], { type: 'container', id: 'mehr', label: 'Mehr', collapsible: true, children: [inner.children[0]] }];
    show(definition, { Befund: [{ Analyt: [{}] }, { Analyt: [{ Kommentar: 'hämolytisch' }] }] }, { hiddenFieldIds: ['Bezeichnung'] });
    expect(within(groups('Analyt')[0]).queryByText('Mehr')).toBeNull();
    expect(within(groups('Analyt')[1]).getByRole('textbox', { name: /Bezeichnung/ })).toHaveAttribute('aria-required', 'true');
  });
});

describe('identity of rows', () => {
  // Focus, an open list or a folded part must not jump to another entry.
  it('keeps the controls of a row when rows around it are moved, removed or added', () => {
    show(labor());
    const [outer, inner, other] = ['Blutbild', 'Hb', 'Leukozyten'].map(shown);
    press(card('Befund 1'), 'Nach unten verschieben');
    expect([shown('Blutbild'), shown('Hb')]).toEqual([outer, inner]);
    expect(shown('Hb')).toBe(inner);
    press(card('Analyt 1', groups('Analyt')[1]), 'Nach unten verschieben');
    expect(shown('Hb')).toBe(inner);
    press(card('Befund 1'), 'Entfernen');
    press(card('Analyt 1', groups('Analyt')[0]), 'Entfernen');
    expect(shown('Hb')).toBe(inner);
    expect(shown('Blutbild')).toBe(outer);
    expect(other).not.toBeInTheDocument();
  });

  it('gives every control an id and a name of its own, also after moving and adding', () => {
    show(labor());
    press(card('Befund 1'), 'Nach unten verschieben');
    press(card('Befund 1'), 'Entfernen');
    add(groups('Befund')[0]);
    add(groups('Analyt')[1]);
    press(card('Analyt 1', groups('Analyt')[0]), 'Duplizieren');
    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    for (const input of screen.getAllByRole('textbox')) expect(input).toHaveAccessibleName(/^(Untersuchung|Bezeichnung)$/);
  });
});

describe('nested rows in a table', () => {
  it('an inner table edits the rows of its outer row', () => {
    const { values } = show(labor({ inner: { displayMode: 'table' } }));
    const [first, second] = screen.getAllByRole('table');
    expect(within(first).getAllByRole('textbox')).toHaveLength(2);
    fireEvent.change(within(second).getByRole('textbox'), { target: { value: 'Kalium' } });
    fireEvent.click(within(first).getAllByRole('button', { name: 'Entfernen' })[0]);
    expect(values().Befund.map((row: any) => row.Analyt)).toEqual([[{ Bezeichnung: 'Leukozyten' }], [{ Bezeichnung: 'Kalium' }]]);
  });

  it('an outer table shows the inner group below its row instead of leaving it out', () => {
    const { values } = show(labor({ outer: { displayMode: 'table' } }));
    const [first, second] = groups('Analyt');
    // One column for the field, none for the group.
    expect(screen.getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(['Untersuchung', '']);
    expect(within(first).getAllByRole('textbox')).toHaveLength(2);
    add(second);
    fireEvent.change(within(second).getAllByRole('textbox')[1], { target: { value: 'Kalium' } });
    expect(values().Befund[1]).toEqual({ Untersuchung: 'Elektrolyte', Analyt: [{ Bezeichnung: 'Natrium' }, { Bezeichnung: 'Kalium' }] });
    const kept = shown('Natrium');
    fireEvent.click(screen.getAllByRole('button', { name: 'Nach oben verschieben' }).find((button) => button.closest('tr')?.contains(shown('Elektrolyte')))!);
    expect(values().Befund.map((row: any) => row.Untersuchung)).toEqual(['Elektrolyte', 'Blutbild']);
    expect(shown('Natrium')).toBe(kept);
  });
});

// The real script worker, see FormRuntime.testForms.test.tsx.
describe('scripts and nested rows', () => {
  beforeEach(() => vi.stubGlobal('Worker', ScriptWorker));
  afterEach(() => vi.unstubAllGlobals());

  async function withScript(source: string, values = VALUES) {
    const definition = {
      schemaVersion: '1.0', revision: 0, status: 'published', settings: {}, extensions: {}, ...labor(),
      formScript: { language: 'typescript', source: `import { defineFormScript } from "@formbuilder/runtime";\nexport default defineFormScript(({ form, ui }) => {\n${source}\n  ui.toast.info("bereit");\n});`, compiled: '', generatedTypes: '', diagnostics: [] },
    };
    const { document: formScript } = compileFormDefinitionScript(definition);
    expect(formScript.diagnostics).toEqual([]);
    const result = show({ ...definition, formScript }, values, { alwaysShowValidation: true });
    await screen.findByText('bereit', {}, { timeout: 20_000 });
    return result;
  }

  it('shows what a script finds wrong at the row it means, also after rows have moved', async () => {
    await withScript('  form.field("Bezeichnung").validate((value) => value === "Natrium" ? "Bitte Kalium" : null);');
    const wrong = () => groups('Analyt').map((frame) => within(frame).queryAllByText('Bitte Kalium').length);
    await waitFor(() => expect(wrong()).toEqual([0, 1]));
    type('Hb', 'Natrium');
    await waitFor(() => expect(wrong()).toEqual([1, 1]));
    type('Leukozyten', 'Kalium');
    press(card('Analyt 1', groups('Analyt')[0]), 'Nach unten verschieben');
    await waitFor(() => expect(within(card('Analyt 2', groups('Analyt')[0])).getByText('Bitte Kalium')).toBeInTheDocument());
    expect(within(card('Analyt 1', groups('Analyt')[0])).queryByText('Bitte Kalium')).toBeNull();
    press(card('Befund 1'), 'Entfernen');
    await waitFor(() => expect(wrong()).toEqual([1]));
    type('Natrium', 'Kalium');
    await waitFor(() => expect(wrong()).toEqual([0]));
  }, 30_000);

  it('tells a script about inner rows and lets it read them', async () => {
    const { values } = await withScript(`
  const inner = form.group("Analyt");
  const report = () => form.field("Untersuchung") && ui.field("Untersuchung").setHelpText(inner.items.map((item) => item.Bezeichnung || "-").join(", "));
  inner.onAddItem(report);
  inner.onItemChange(report);
  inner.onRemoveItem(({ item }) => ui.toast.info("weg: " + item.Bezeichnung));`);
    add(groups('Analyt')[1]);
    expect((await screen.findAllByText('Hb, Leukozyten, Natrium, -'))).toHaveLength(2);
    type('Natrium', 'Kalium');
    expect((await screen.findAllByText('Hb, Leukozyten, Kalium, -'))).toHaveLength(2);
    press(card('Analyt 1', groups('Analyt')[1]), 'Entfernen');
    await screen.findByText('weg: Kalium');
    expect(values().Befund[1].Analyt).toEqual([{}]);
  }, 30_000);

  it('does not let a script put inner rows at the top, where they would be lost', async () => {
    const { values } = await withScript(`
  form.field("Untersuchung").validate(() => {
    form.updateValues(form.values);
    try { form.group("Analyt").addItem({ Bezeichnung: "verloren" }); } catch (error) { return (error as Error).message; }
    return null;
  });`, { ...VALUES, Analyt: [{ Bezeichnung: 'von früher' }] });
    expect((await screen.findAllByText(/„Analyt“ gehört zu den Einträgen von „Befund“/))).toHaveLength(2);
    expect(values()).toEqual({ ...VALUES, Analyt: [{ Bezeichnung: 'von früher' }] });
  }, 30_000);
});

describe('a form generated from test_messreihe.v1', () => {
  const template = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/openehr-engine/tests/fixtures/test_messreihe.v1.webtemplate.json'), 'utf8'));
  // By its path, so that the type check of the web app does not take in the server.
  const server = (file: string) => import(/* @vite-ignore */ resolve(__dirname, '../../../api/src', file));

  it('stores two findings with analytes of their own and an order with its doses', async () => {
    const { parseWebTemplate } = await server('parsers/webTemplateParser.ts');
    const { generateCanonicalForm } = await server('services/formGenerator.ts');
    const definition = generateCanonicalForm({ ...parseWebTemplate(template), name: 'Messreihe' });
    const { values } = show(definition, {});
    const answer = (row: HTMLElement, label: string, value: string) => fireEvent.change(within(row).getAllByLabelText(new RegExp(`^${label}`))[0], { target: { value } });
    const findings = () => groups('Befund')[0];
    const finding = (number: number) => card(`Befund ${number}`);
    const analytes = (number: number) => groups('Analyt')[number - 1];

    add(findings());
    add(findings());
    answer(finding(1), 'Untersuchung', 'Blutbild');
    answer(finding(2), 'Untersuchung', 'Elektrolyte');
    add(analytes(2));
    answer(card('Analyt 1', analytes(2)), 'Bezeichnung', 'Natrium');
    add(analytes(1));
    add(analytes(1));
    answer(card('Analyt 1', analytes(1)), 'Bezeichnung', 'Hämoglobin');
    answer(card('Analyt 2', analytes(1)), 'Bezeichnung', 'Leukozyten');
    answer(card('Analyt 2', analytes(1)), 'Kommentar', 'hämolytisch');
    answer(card('Verordnung 1'), 'Arzneimittel', 'Ramipril');
    add(groups('Dosierung')[0]);
    answer(card('Dosierung 1'), 'Menge', '5');
    answer(card('Dosierung 1'), 'Zeitpunkt', 'morgens');

    const expected = {
      messung: [], messung_2: [],
      befund: [
        { untersuchung: 'Blutbild', analyt: [{ bezeichnung: 'Hämoglobin' }, { bezeichnung: 'Leukozyten', kommentar: 'hämolytisch' }] },
        { untersuchung: 'Elektrolyte', analyt: [{ bezeichnung: 'Natrium' }] },
      ],
      verordnung: [{ arzneimittel: 'Ramipril', dosierung: [{ menge: 5, zeitpunkt: 'morgens' }] }],
    };
    expect(values()).toEqual(expected);

    // Both ways of storing keep every analyte with its finding.
    const flat = toOpenEhrFlatComposition(definition, values(), {}, template.tree);
    const { befund, verordnung } = expected;
    expect(fromOpenEhrFlatComposition(definition, flat, template.tree)).toEqual({ befund, verordnung });
    const document = JSON.stringify(buildCanonicalComposition(definition, values(), template.tree));
    const places = ['Blutbild', 'Hämoglobin', 'Leukozyten', 'Elektrolyte', 'Natrium', 'Ramipril', 'morgens'].map((text) => document.indexOf(`"${text}"`));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((left, right) => left - right));
  });
});
