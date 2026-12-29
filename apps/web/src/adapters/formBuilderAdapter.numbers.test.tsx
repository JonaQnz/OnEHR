import { fireEvent, render, screen } from '@testing-library/react';
import { createInitialRuntimeValues, validateRuntimeValues } from 'core';
import { ReactFormBuilder } from 'react-form-builder2';
import { describe, expect, it, vi } from 'vitest';
import { canonicalToCanvas, canvasToCanonical } from '../designer/formCanvasAdapter';
import { FieldPropertiesEditor } from '../designer/inspector/FieldPropertiesEditor';

// Opening a form in the builder and saving it must not decide anything about
// its numbers: limits, defaults and units are in a form only when an author or
// the template put them there.
const Canvas = ReactFormBuilder as any;
const stored = (form: any) => JSON.parse(JSON.stringify(form));
const formWith = (...children: any[]) => ({
  id: 'form', name: 'Messwerte', version: '1.0.0', sourceTemplates: [], locales: { en: {} }, bindings: {},
  layout: { type: 'form', children: children.map((field) => ({ id: field.name, label: field.name, uiElement: 'NumberInput', ...field })) },
}) as any;
const fieldsOf = (form: any): any[] => form.layout.children[0].children;
const save = (form: any, edit: (item: any) => any = (item) => item) => stored(canvasToCanonical(canonicalToCanvas(form).map(edit), form));
const NUMERIC = ['type', 'unit', 'defaultValue', 'default_value', 'min_value', 'max_value', 'step', 'numberRange', 'unitOptions', 'proportionType'];
/** What a field says about its number, without what it leaves open. */
const numbersOf = (field: any) => stored({
  ...Object.fromEntries(NUMERIC.map((key) => [key, field[key] === '' ? undefined : field[key]])),
  min: field.validation?.min, max: field.validation?.max,
});

const bound = (name: string, type: string, rmType: string, extra = {}) => ({ name, type, binding: { templateAlias: 't', path: `/${name}`, rmType }, ...extra });
const plain = [
  bound('systolic', 'input-quantity', 'DV_QUANTITY', { unit: 'mm[Hg]', unitOptions: [{ unit: 'mm[Hg]', min: 0, max: 1000 }] }),
  bound('weight', 'input-quantity', 'DV_QUANTITY', { unit: 'kg' }),
  bound('dose', 'input-quantity', 'DV_QUANTITY'),
  bound('spo2', 'input-proportion', 'DV_PROPORTION', { proportionType: 'percent' }),
  bound('count', 'input-number', 'DV_COUNT'),
  { name: 'scale', type: 'input-number', uiElement: 'Range' },
  { name: 'stars', type: 'input-number', uiElement: 'Rating' },
];

describe('opening and saving a form', () => {
  it.each(plain)('leaves $name as it is when nobody set limits', (field) => {
    const form = formWith(field);
    expect(numbersOf(fieldsOf(save(form))[0])).toEqual(numbersOf(field));
  });

  it.each([
    ['a rule', { validation: { min: 40, max: 300 } }],
    ['a rule beside the scale of a slider', { min_value: 0, max_value: 100, validation: { min: 40, max: 300 } }],
    ['a scale without a rule', { uiElement: 'Range', step: 5, min_value: 10, max_value: 20 }],
    ['half a rule', { validation: { max: 0 } }],
    ['the range of the template', { numberRange: { min: 1, max: 15, precision: 0 } }],
    ['a default of zero', { defaultValue: 0 }],
    ['a default beside the one of a slider', { defaultValue: 7, default_value: 3 }],
    ['limits an author typed before', { min_value: '10', max_value: '20', validation: { min: '10', max: '20' } }],
    // What the builder used to add. Whether it was wanted is not for a save to decide.
    ['0 to 100', { step: 1, min_value: 0, max_value: 100, default_value: 0, defaultValue: 0, validation: { min: 0, max: 100 } }],
  ])('keeps %s', (_name, extra) => {
    const field = { name: 'count', type: 'input-number', ...extra };
    const once = save(formWith(field));
    expect(numbersOf(fieldsOf(once)[0])).toEqual(numbersOf(field));
    expect(numbersOf(fieldsOf(save(once))[0])).toEqual(numbersOf(field));
  });

  it('keeps the unit chosen beforehand and the default of any other field', () => {
    const unit = { magnitude: null, unit: 'mm[Hg]' };
    const [systolic, status] = fieldsOf(save(formWith(
      { ...plain[0], defaultValue: unit },
      { name: 'status', type: 'input-select', uiElement: 'Dropdown', options: [{ value: 'a', text: 'A' }], defaultValue: 'a' },
    )));
    expect(systolic.defaultValue).toEqual(unit);
    expect(status.defaultValue).toBe('a');
  });

  // As in test_messreihe.v1: the mean may be left out, but not without its method.
  it('asks nothing more of a document with one blood pressure of 120', () => {
    const form = formWith(
      { ...plain[0], label: 'Systolisch' },
      { ...plain[0], name: 'mean', label: 'Mittelwert', binding: { templateAlias: 't', path: '/mean/pressure', rmType: 'DV_QUANTITY' } },
      { name: 'method', label: 'math_function', type: 'input-text', uiElement: 'TextInput', requiredWithin: '/mean', binding: { templateAlias: 't', path: '/mean/math_function', rmType: 'DV_TEXT' } },
    );
    const saved = save(form);
    expect(createInitialRuntimeValues(saved)).toEqual({});
    expect(validateRuntimeValues(saved, { systolic: { magnitude: 120, unit: 'mm[Hg]' } }).issues).toEqual([]);
  });
});

describe('limits set in the builder', () => {
  const slider = { name: 'pain', type: 'input-number', uiElement: 'Range', binding: { templateAlias: 't', path: '/pain', rmType: 'DV_COUNT' } };
  const typed = (label: string, value: string) => fireEvent.change(screen.getByText(label).parentElement!.querySelector('input')!, { target: { value } });
  async function edit(field: any, change: () => void) {
    const form = formWith(field);
    const [item] = canonicalToCanvas(form);
    let result = item;
    render(<FieldPropertiesEditor element={item} items={[item]} onUpdate={(updated) => { result = updated; }} />);
    await screen.findByText('Max');
    change();
    fireEvent.blur(screen.getByText('Max').parentElement!.querySelector('input')!);
    return numbersOf(fieldsOf(stored(canvasToCanonical([result], form)))[0]);
  }

  it('are the scale and the rule, as numbers', async () => {
    expect(await edit(slider, () => { typed('Min', '1'); typed('Max', '10'); typed('Schritt', '0.5'); }))
      .toEqual({ type: 'input-number', min_value: 1, max_value: 10, step: 0.5, min: 1, max: 10 });
  });

  it('leave the other limit alone and are gone once cleared', async () => {
    const limited = { ...slider, min_value: 0, max_value: 10, validation: { min: 2, max: 10 } };
    expect(await edit(limited, () => typed('Max', ''))).toEqual({ type: 'input-number', min_value: 0, min: 2 });
  });

  it('are not invented by choosing a slider', async () => {
    const form = formWith({ ...slider, uiElement: 'NumberInput' });
    const [item] = canonicalToCanvas(form);
    const onUpdate = vi.fn();
    render(<FieldPropertiesEditor element={item} items={[item]} onUpdate={onUpdate} />);
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'Range' } });
    const [field] = fieldsOf(stored(canvasToCanonical([onUpdate.mock.lastCall![0]], form)));
    expect(field.uiElement).toBe('Range');
    expect(numbersOf(field)).toEqual({ type: 'input-number' });
  });
});

it('the canvas shows a slider from 0 to 100 while no limits are set', () => {
  const onPost = vi.fn();
  const { container } = render(<Canvas data={canonicalToCanvas(formWith(plain[5], { ...plain[5], name: 'pain', min_value: 1, max_value: 5, step: 0.5, defaultValue: 4 }))} hideToolbar variables={{}} onPost={onPost} />);
  const [open, limited] = [...container.querySelectorAll('[role="slider"].min-slider-handle')].map((handle) => ['min', 'max', 'now'].map((key) => handle.getAttribute(`aria-value${key}`)));
  expect(open).toEqual(['0', '100', '0']);
  expect(limited).toEqual(['1', '5', '4']);
  expect(onPost).not.toHaveBeenCalled();
});
