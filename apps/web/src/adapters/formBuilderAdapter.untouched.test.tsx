import { fireEvent, render, screen } from '@testing-library/react';
import { collectRuntimeFields, validateRuntimeValues } from 'core';
import { ReactFormBuilder } from 'react-form-builder2';
import { describe, expect, it, vi } from 'vitest';
import FormRuntime from '../components/FormRuntime';
import { canonicalToCanvas, canvasToCanonical, normalizeCanvasItems } from '../designer/formCanvasAdapter';
import { canvasStore } from '../designer/formCanvasStore';
import { FieldJsonSection } from '../designer/inspector/FieldJsonSection';
import { FieldPropertiesEditor } from '../designer/inspector/FieldPropertiesEditor';
import { templateDrag } from '../pages/FormBuilder';

// The builder shows less of a field than the form says about it. Opening and
// saving must keep all of it, and a change must change that one thing only.
const Canvas = ReactFormBuilder as any;
const stored = (value: any) => JSON.parse(JSON.stringify(value));
const formWith = (children: any[], en = {}) => ({
  id: 'form', name: 'Aufnahme', version: '1.0.0', sourceTemplates: [], locales: { en }, bindings: {}, layout: { type: 'form', children },
}) as any;
const save = (form: any, edit: (item: any) => any = (item) => item) => stored(canvasToCanonical(canonicalToCanvas(form).map(edit), form));
const nodesOf = (form: any): any[] => form.layout.children[0].children;
const binding = (path: string, rmType: string) => ({ templateAlias: 't', path, rmType });
const choice = [{ value: 'at1', text: 'Ja, sicher', rmValue: 'Yes' }, { value: 'at2', text: 'Nein' }];

const fields = [
  { id: 'note', name: 'note', type: 'input-textarea', label: 'Kommentar', helpText: 'Nur was sonst nirgends steht.' },
  { id: 'site', name: 'site', type: 'input-text', label: 'Ort', description: 'Kurz', helpText: 'Wo es weh tut, so genau wie möglich.', placeholder: 'z. B. Knie' },
  { id: 'fall', name: 'fall', type: 'input-boolean', label: 'Gestürzt', binding: { ...binding('/items[at0013]/value', 'DV_BOOLEAN'), archetypeNodeId: 'at0013' } },
  { id: 'eating', name: 'eating', type: 'input-ordinal', label: 'Essen', options: [{ value: 'at1', text: 'Selbstständig', ordinal: 10 }] },
  { id: 'length', name: 'length', type: 'input-duration', label: 'Dauer' },
  { id: 'dose', name: 'dose', type: 'input-interval', intervalValueType: 'DV_QUANTITY', unitOptions: [{ unit: 'mg' }], label: 'Dosis' },
  { id: 'insurance', name: 'insurance', type: 'input-identifier', label: 'Versichertennummer' },
  { id: 'pain', name: 'pain', type: 'input-range', min_value: 0, max_value: 10, label: 'Schmerz' },
  { id: 'at', name: 'at', type: 'input-date-time', label: 'Zeitpunkt' },
  { id: 'day', name: 'day', type: 'input-date', label: 'Tag', binding: { ...binding('/items[at0002]/value', 'DV_DATE_TIME'), archetypeNodeId: 'at0002' } },
  { id: 'why', name: 'why', type: 'input-select', uiElement: 'CodedWithOther', allowFreeText: true, options: choice, label: 'Grund', visibility: { fieldId: 'fall', equals: true } },
  { id: 'later', type: 'input-text', label: 'Ohne Namen', anythingElse: { kept: true } },
];

describe('opening and saving a form', () => {
  it.each(fields)('keeps $id as it is', (field) => {
    const once = save(formWith([field]));
    expect(nodesOf(once)).toEqual([field]);
    expect(nodesOf(save(once))).toEqual([field]);
  });

  it('keeps a group, with what the builder does not show of it', () => {
    const group = {
      type: 'container', id: 'findings', name: 'findings', label: 'Befunde', description: 'Beliebig viele', repeatable: true, repeatMin: 0, repeatMax: -1,
      visibility: { fieldId: 'fall', equals: true }, binding: binding('/content[at1]', 'OBSERVATION'), children: [fields[0]],
    };
    expect(nodesOf(save(formWith([group])))).toEqual([group]);
  });

  it('keeps every other field when one is deleted on the canvas', () => {
    const form = formWith([...fields, { type: 'container', id: 'group', label: 'Gruppe', repeatable: true, repeatMin: 0, repeatMax: 3, children: [{ ...fields[0], id: 'inner', name: 'inner' }] }, { id: 'gone', name: 'gone', type: 'input-text', label: 'Weg' }]);
    const onPost = vi.fn();
    const { container } = render(<Canvas data={canonicalToCanvas(form)} hideToolbar variables={{}} onPost={onPost} />);
    fireEvent.click([...container.querySelectorAll('.delete')].at(-1)!);
    expect(onPost).toHaveBeenCalledOnce();
    const items = canvasStore.getData();
    normalizeCanvasItems(items);
    expect(nodesOf(stored(canvasToCanonical(items, form)))).toEqual(nodesOf(save(form)).slice(0, -1));
    expect(nodesOf(save(form))).toEqual(form.layout.children);
  });

  it('keeps the label the finished form shows, and its translation', () => {
    const en = { "[name='note']": { label: 'Comment' }, "[name='length']": { label: 'Duration' } };
    const form = formWith([fields[0], stored({ ...fields[4], label: undefined })], en);
    expect(canonicalToCanvas(form).map((item) => item.label)).toEqual(['Kommentar', 'Duration']);
    const saved = save(form);
    expect(saved.locales).toEqual({ en });
    expect(collectRuntimeFields(saved).map(({ label }) => label)).toEqual(['Kommentar', 'Duration']);
  });

  it('leaves a yes or no question answerable', () => {
    const { container } = render(<FormRuntime definition={save(formWith([fields[2]]))} showSubmit={false} showHeader={false} />);
    expect(container.querySelector('input[type="checkbox"]')).toBeInTheDocument();
  });

  it('still completes a binding and corrects the type of a number', () => {
    const [field] = nodesOf(save(formWith([{ id: 'n', name: 'n', type: 'input-proportion', label: 'Anzahl', binding: binding('/data[at0001]/items[at0004]/value', 'DV_COUNT') }])));
    expect(field).toMatchObject({ type: 'input-number', binding: { archetypeNodeId: 'at0004' } });
  });
});

describe('a change in the builder', () => {
  const change = (field: any, edit: any, en = {}) => {
    const saved = save(formWith([field], en), (item) => ({ ...item, ...edit }));
    return { node: nodesOf(saved)[0], en: saved.locales.en };
  };

  it('of the label also replaces the translation the builder writes', () => {
    const { node, en } = change(fields[0], { label: 'Bemerkung' }, { "[name='note']": { label: 'Comment' } });
    expect(node).toEqual({ ...fields[0], label: 'Bemerkung' });
    expect(en).toEqual({ "[name='note']": { label: 'Bemerkung' } });
  });

  it('of the help text is the text the finished form shows', () => {
    for (const field of fields.slice(0, 2)) {
      const changed = formWith([change(field, { description: 'Neu' }).node]);
      expect(collectRuntimeFields(changed)[0].description).toBe('Neu');
      const cleared = formWith([change(field, { description: '' }).node]);
      expect(collectRuntimeFields(cleared)[0].description).toBeFalsy();
    }
  });

  it('of a setting takes it away as well', () => {
    const field = { ...fields[1], alwaysHidden: true, required: true, validation: { regex: '^a' } };
    const { node } = change(field, { hidden: false, required: false, regex: '' });
    expect(node).not.toHaveProperty('alwaysHidden');
    expect(node.required).toBe(false);
    expect(node.validation.regex).toBeFalsy();
  });

  async function choose(field: any, ...elements: string[]) {
    const form = formWith([field]);
    let [item] = canonicalToCanvas(form);
    render(<FieldPropertiesEditor element={item} items={[item]} onUpdate={(updated) => { item = updated; }} />);
    const select = (await screen.findAllByRole('combobox')).at(-1)!;
    for (const value of elements) fireEvent.change(select, { target: { value } });
    return stored(canvasToCanonical([item], form));
  }

  it('of the kind of input makes a yes or no question a choice of the two, and back', async () => {
    const saved = await choose(fields[2], 'RadioButtons');
    expect(nodesOf(saved)[0]).toMatchObject({ type: 'input-select', uiElement: 'RadioButtons', options: [{ value: 'true', text: 'Ja' }, { value: 'false', text: 'Nein' }] });
    expect(validateRuntimeValues(saved, { fall: 'true' }).issues).toEqual([]);
    expect(nodesOf(await choose(fields[2], 'RadioButtons', 'Dropdown'))).toEqual([fields[2]]);
  });

  it('of the kind of input counts for a choice with free text too', async () => {
    const saved = await choose({ ...fields[10], binding: binding('/items[at0003]/value', 'DV_CODED_TEXT') }, 'RadioButtons');
    expect(nodesOf(saved)[0]).toMatchObject({ type: 'input-select', uiElement: 'RadioButtons', visibility: fields[10].visibility });
  });

  it('of the kind of input is not on offer where no other could hold the answer', async () => {
    const [dose, length, note] = canonicalToCanvas(formWith([fields[5], fields[4], fields[0]]));
    const kinds = async (item: any) => {
      const { unmount } = render(<FieldPropertiesEditor element={item} items={[item]} onUpdate={() => {}} />);
      const select = (await screen.findAllByRole('combobox')).at(-1) as HTMLSelectElement;
      const found = { chosen: select.selectedOptions[0].text, count: select.options.length };
      unmount();
      return found;
    };
    expect(await kinds(dose)).toEqual({ chosen: 'Von – bis', count: 1 });
    expect(await kinds(length)).toEqual({ chosen: 'Dauer', count: 6 });
    expect(await kinds(note)).toEqual({ chosen: 'Mehrzeiliger Text', count: 6 });
  });

  it('of the kind of input makes a text of several lines one of a single line', async () => {
    const saved = await choose(fields[0], 'TextInput');
    expect(nodesOf(saved)[0]).toMatchObject({ type: 'input-text', uiElement: 'TextInput' });
    expect(nodesOf(await choose(fields[0], 'TextInput', 'TextArea'))).toEqual([fields[0]]);
  });

  it('of the time in a date changes its type', () => {
    expect(canonicalToCanvas(formWith([fields[8], fields[9]])).map((item) => item.showTimeSelect)).toEqual([true, false]);
    expect(change(fields[9], { showTimeSelect: true }).node).toMatchObject({ type: 'input-date-time', showTimeSelect: true });
  });
});

describe('a field from the palette', () => {
  const dropped = (field: any) => {
    const drag = templateDrag({ fieldName: 'n', technicalName: 'n', label: 'Wert', templateAlias: 't', openehrPath: '/n', ...field });
    return nodesOf(stored(canvasToCanonical([drag.onCreate(drag.data)], formWith([]))))[0];
  };

  it('brings the limits of the template and invents no unit', () => {
    expect(dropped({ rmType: 'DV_COUNT', constraints: { min: 1, max: 15, maxexclusive: true, precision: 0 } }).numberRange).toEqual({ min: 1, max: 15, maxexclusive: true, precision: 0 });
    expect(dropped({ rmType: 'DV_COUNT' })).not.toHaveProperty('numberRange');
    const quantity = dropped({ rmType: 'DV_QUANTITY' });
    expect(quantity.type).toBe('input-quantity');
    expect(quantity).not.toHaveProperty('unitOptions');
    expect(quantity.unit).toBeFalsy();
  });

  const ask = (field: any, value: any) => {
    const definition = formWith([field]);
    const { container, unmount } = render(<FormRuntime definition={definition} showSubmit={false} showHeader={false} />);
    const inputs = [...container.querySelectorAll('input, select')].map((input) => input.getAttribute('placeholder') || input.getAttribute('data-part'));
    unmount();
    return { inputs, issues: validateRuntimeValues(definition, { [field.id]: value }).issues.map(({ code }) => code) };
  };

  it('asks for both limits of an interval, with the units of the template', () => {
    const units = [{ unit: 'mg', min: 0 }, { unit: 'ml' }];
    const dose = dropped({ rmType: 'DV_INTERVAL<DV_QUANTITY>', constraints: { intervalUnitOptions: units } });
    expect(dose).toMatchObject({ type: 'input-interval', intervalValueType: 'DV_QUANTITY', unitOptions: units });
    expect(ask(dose, { lower: { magnitude: 5, unit: 'mg' }, upper: { magnitude: 2, unit: 'mg' } })).toEqual({ inputs: ['von', 'bis', 'Einheit'], issues: ['interval-order'] });
    expect(dropped({ rmType: 'DV_INTERVAL<DV_QUANTITY>' })).not.toHaveProperty('unitOptions');
    // Nothing can enter or store these yet.
    expect(dropped({ rmType: 'DV_INTERVAL<DV_DATE_TIME>' }).type).toBe('input-text');
  });

  it('checks a duration', () => {
    const length = dropped({ rmType: 'DV_DURATION' });
    expect(length.type).toBe('input-duration');
    expect(ask(length, '3 Tage').issues).toEqual(['duration-format']);
    expect(ask(length, 'P3D').issues).toEqual([]);
  });

  it('asks for an identifier with its issuer', () => {
    const insurance = dropped({ rmType: 'DV_IDENTIFIER' });
    expect(insurance.type).toBe('input-identifier');
    expect(ask(insurance, { id: 'A123' })).toEqual({ inputs: ['ID', 'Aussteller (issuer)', 'Vergebende Stelle (assigner)', 'Typ'], issues: [] });
  });

  it.each(['DV_INTERVAL<DV_QUANTITY>', 'DV_DURATION', 'DV_IDENTIFIER', 'DV_TEXT'])('stays what it is when the form is opened and saved (%s)', (rmType) => {
    const field = dropped({ rmType });
    expect(nodesOf(save(formWith([field])))).toEqual([field]);
  });
});

it('a text of several lines has them on the canvas and in the finished form', () => {
  const form = formWith([fields[0], fields[1], { ...fields[0], id: 'short', name: 'short', uiElement: 'TextInput' }]);
  expect(canonicalToCanvas(form).map((item) => item.element)).toEqual(['TextArea', 'TextInput', 'TextInput']);
  const { container } = render(<FormRuntime definition={form} showSubmit={false} showHeader={false} />);
  expect([...container.querySelectorAll('textarea, input')].map((input) => input.tagName)).toEqual(['TEXTAREA', 'INPUT', 'INPUT']);
});

it('the inspector shows a field once', () => {
  const [item] = canonicalToCanvas(formWith([fields[0]]));
  const { container } = render(<FieldJsonSection element={item} />);
  expect(container.textContent!.match(/Kommentar/g)).toHaveLength(2); // `text` and `label`
});
