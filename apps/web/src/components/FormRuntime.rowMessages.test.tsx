import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FormRuntime from './FormRuntime';

// Messages belong to an entry, not to its position: they follow a row that is
// moved and go with one that is removed. The message of a removed row would
// otherwise keep the form from being submitted, with nothing to see or correct.
const terminology = (id: string, extra = {}) => ({ id, label: id, providerId: 'catalogue', bindingId: id, ...extra });
const field = (id: string, extra = {}) => ({
  id, name: id, label: id, type: 'input-text', binding: { templateAlias: 't', path: `/${id}`, rmType: 'DV_TEXT' }, ...extra,
});
const coded = (id: string, extra = {}) => field(id, { codeMappings: { enabled: true, terminologies: [terminology('ICD', extra)] } });
const group = (id: string, children: unknown[]) => ({
  type: 'container', id, label: id, repeatable: true, repeatMin: 0, repeatMax: -1, children,
});
const formWith = (...children: unknown[]) => ({
  id: 'form', name: 'Befund', version: '1.0.0', locales: { en: {} }, bindings: {},
  sourceTemplates: [{ alias: 't', id: 't.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children },
}) as any;
const text = (value: string, ...codes: string[]) => ({ value, mappings: codes.map((code) => ({ terminologyId: 'ICD', code })) });

const ONE = formWith(group('Diagnose', [coded('Name')]));
const TWO = formWith(group('Befund', [field('Titel'), group('Analyt', [coded('Name')])]));
const oneLevel = () => ({ Diagnose: [{ Name: text('Asthma', 'J45') }, { Name: text('Tippfehler', 'X1') }, { Name: text('Gicht', 'M10') }] });
const twoLevels = () => ({ Befund: [
  { Titel: 'Blutbild', Analyt: [{ Name: text('Hb', 'H1') }, { Name: text('Tippfehler', 'X1') }] },
  { Titel: 'Elektrolyte', Analyt: [{ Name: text('Kalium', 'K1') }, { Name: text('Natrium', 'N1') }] },
] });
const INVALID = 'Ungültiger Code (Code nicht gefunden).';

/** Codes that start with X are unknown. Answers are held back until `release`. */
let held: Array<() => void> | undefined;
const release = async () => {
  await waitFor(() => expect(held).not.toHaveLength(0));
  held!.forEach((answer) => answer());
  await settle();
};
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
beforeEach(() => {
  held = undefined;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.includes('/validate')) return Response.json([]);
    if (held) await new Promise<void>((resolve) => { held!.push(resolve); });
    return Response.json({ status: new URL(url, 'http://localhost').searchParams.get('code')!.startsWith('X') ? 'invalid-code' : 'valid' });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

function show(definition: any, initialValues: any) {
  const onSubmit = vi.fn();
  const form = (values: any) => <FormRuntime definition={definition} initialValues={values} showHeader={false} submitLabel="Absenden" onSubmit={onSubmit} />;
  const { rerender } = render(form(initialValues));
  return { onSubmit, load: (values: any) => rerender(form(values)) };
}
/** The card of the row a value is in, the innermost one. */
const card = (value: string, which = 0) => {
  let element = screen.getAllByDisplayValue(value)[which].parentElement!;
  while (!within(element).queryAllByRole('button', { name: 'Entfernen' }).length) element = element.parentElement!;
  return element;
};
const press = (row: HTMLElement, name: string) => fireEvent.click(within(row.firstElementChild as HTMLElement).getByRole('button', { name }));
const leave = (input: HTMLElement) => { fireEvent.focus(input); fireEvent.blur(input); };
const check = async (code: string) => { leave(screen.getByDisplayValue(code)); expect(await screen.findByText(INVALID)).toBeInTheDocument(); };
/** The texts of the entries that carry the message about their code. A refused
 * submit repeats the message at the top of the form, which is not meant here. */
const marked = () => screen.queryAllByText(INVALID).filter((message) => !message.closest('[role="alert"]')).map((message) => {
  let element = message.parentElement!;
  while (!within(element).queryAllByRole('textbox').length) element = element.parentElement!;
  return (within(element).getAllByRole('textbox')[0] as HTMLInputElement).value;
});
const submit = async () => { fireEvent.click(screen.getByRole('button', { name: 'Absenden' })); await settle(); };

describe.each([
  { levels: 'one level', definition: ONE, values: oneLevel, other: 'Asthma' },
  { levels: 'an inner group', definition: TWO, values: twoLevels, other: 'Hb' },
])('the message about a code, $levels', ({ definition, values, other }) => {
  it('goes with its row, and the form can be submitted', async () => {
    const { onSubmit } = show(definition, values());
    await check('X1');
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    press(card('Tippfehler'), 'Entfernen');
    expect(marked()).toEqual([]);
    expect(screen.queryByText(/muss noch korrigiert werden/)).toBeNull();
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('stays with its row when the row above is removed', async () => {
    const { onSubmit } = show(definition, values());
    await check('X1');
    press(card(other), 'Entfernen');
    expect(marked()).toEqual(['Tippfehler']);
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('moves with its row', async () => {
    show(definition, values());
    await check('X1');
    press(card('Tippfehler'), 'Nach oben verschieben');
    expect(marked()).toEqual(['Tippfehler']);
    press(card(other), 'Duplizieren');
    expect(marked()).toEqual(['Tippfehler']);
  });

  it('holds for a copy of the row as well, until both are corrected', async () => {
    const { onSubmit } = show(definition, values());
    await check('X1');
    press(card('Tippfehler'), 'Duplizieren');
    await submit();
    expect(marked()).toEqual(['Tippfehler', 'Tippfehler']);
    press(card('Tippfehler'), 'Entfernen');
    expect(marked()).toEqual(['Tippfehler']);
    fireEvent.change(screen.getByDisplayValue('X1'), { target: { value: 'J45.0' } });
    expect(marked()).toEqual([]);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('is not left behind by an answer that comes after the row is gone', async () => {
    const { onSubmit } = show(definition, values());
    held = [];
    leave(screen.getByDisplayValue('X1'));
    press(card('Tippfehler'), 'Entfernen');
    await release();
    expect(marked()).toEqual([]);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('finds its row when the answer comes after a move', async () => {
    show(definition, values());
    held = [];
    leave(screen.getByDisplayValue('X1'));
    press(card('Tippfehler'), 'Nach oben verschieben');
    await release();
    expect(marked()).toEqual(['Tippfehler']);
  });

  it('does not outlive the values it was about', async () => {
    const { onSubmit, load } = show(definition, values());
    await check('X1');
    load({});
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('the message about a code, when the outer row changes', () => {
  it('follows the outer row and goes with it', async () => {
    const { onSubmit } = show(TWO, twoLevels());
    await check('X1');
    press(card('Blutbild'), 'Nach unten verschieben');
    expect(marked()).toEqual(['Tippfehler']);
    press(card('Blutbild'), 'Duplizieren');
    await submit();
    expect(marked()).toEqual(['Tippfehler', 'Tippfehler']);
    press(card('Blutbild'), 'Entfernen');
    press(card('Blutbild'), 'Entfernen');
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('is not left behind by an answer that comes after the outer row is gone', async () => {
    const { onSubmit } = show(TWO, twoLevels());
    held = [];
    leave(screen.getByDisplayValue('X1'));
    press(card('Blutbild'), 'Entfernen');
    await release();
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('the message about a code, in one field', () => {
  it('stays when another code before it is removed, and goes with its own', async () => {
    const { onSubmit } = show(formWith(coded('Name')), { Name: text('Asthma', 'J45', 'X1', 'M10') });
    await check('X1');
    const remove = (index: number) => fireEvent.click(screen.getAllByTitle('Zuordnung entfernen')[index]);
    remove(0);
    expect(marked()).toEqual(['Asthma']);
    remove(0);
    expect(marked()).toEqual([]);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('goes with an entry of a repeatable field', async () => {
    const { onSubmit } = show(formWith({ ...coded('Name'), repeatable: true, repeatMax: -1 }), { Name: [text('Asthma', 'J45'), text('Tippfehler', 'X1')] });
    await check('X1');
    fireEvent.click(screen.getAllByRole('button', { name: '×' }).at(-1)!);
    expect(screen.queryByDisplayValue('Tippfehler')).toBeNull();
    expect(screen.queryByText(INVALID)).toBeNull();
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('is not about a code entered while the answer was on its way', async () => {
    const { onSubmit } = show(formWith(coded('Name')), { Name: text('Asthma', 'X1') });
    held = [];
    leave(screen.getByDisplayValue('X1'));
    fireEvent.change(screen.getByDisplayValue('X1'), { target: { value: 'J45' } });
    await release();
    expect(marked()).toEqual([]);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('goes when the designer turns the check off and the field is left again', async () => {
    const form = (extra = {}) => <FormRuntime definition={formWith(coded('Name', extra))} initialValues={VALUE} showHeader={false} alwaysShowValidation />;
    const VALUE = { Name: text('Asthma', 'X1') } as any;
    const { rerender } = render(form());
    await check('X1');
    rerender(form({ validationPolicy: 'none' }));
    leave(screen.getByDisplayValue('X1'));
    expect(marked()).toEqual([]);
  });

  it('is only about the field that was checked', async () => {
    show(formWith(coded('Name'), coded('Zusatz', { validationPolicy: 'none' })), { Name: text('Asthma', 'X1'), Zusatz: text('Pollen', 'X1') });
    leave(screen.getAllByDisplayValue('X1')[0]);
    await screen.findByText(INVALID);
    expect(marked()).toEqual(['Asthma']);
  });
});

describe('the message about a code, in a field that is hidden meanwhile', () => {
  const when = { visibility: { field: 'Art', equals: 'ja' } };

  it.each([
    { where: 'on its own', definition: formWith(field('Art'), coded('Name')), values: { Name: text('Tippfehler', 'X1') }, path: [1] },
    { where: 'in a row', definition: formWith(field('Art'), group('Diagnose', [coded('Name')])), values: { Diagnose: [{ Name: text('Tippfehler', 'X1') }] }, path: [1, 0] },
  ])('does not keep the form from being submitted, and is back with the field, $where', async ({ definition, values, path }) => {
    const target = path.reduce((node: any, index) => node.children[index], definition.layout);
    Object.assign(target, when);
    const { onSubmit } = show(definition, { Art: 'ja', ...values });
    await check('X1');
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();

    const answer = screen.getByDisplayValue('ja');
    fireEvent.change(answer, { target: { value: 'nein' } });
    expect(screen.queryByDisplayValue('X1')).toBeNull();
    expect(screen.queryByText(/muss noch korrigiert werden/)).toBeNull();
    fireEvent.change(answer, { target: { value: 'ja' } });
    expect(marked()).toEqual(['Tippfehler']);
    fireEvent.change(answer, { target: { value: 'nein' } });
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('a field that was left empty', () => {
  const REQUIRED = 'Name ist ein Pflichtfeld.';
  const name = field('Name', { required: true });
  /** Notes in the rows whose mandatory field carries its message. */
  const complaining = () => screen.queryAllByText(REQUIRED).map((message) => {
    let element = message.parentElement!;
    while (within(element).queryAllByRole('textbox').length < 2) element = element.parentElement!;
    return (within(element).getAllByRole('textbox')[1] as HTMLInputElement).value;
  });
  const rows = (...notes: string[]) => notes.map((Notiz) => ({ Notiz }));
  const nameIn = (note: string) => within(card(note)).getAllByRole('textbox')[0];

  it.each([
    { levels: 'one level', definition: formWith(group('Diagnose', [name, field('Notiz')])), values: { Diagnose: rows('eins', 'zwei', 'drei') } },
    { levels: 'an inner group', definition: formWith(group('Befund', [group('Analyt', [name, field('Notiz')])])), values: { Befund: [{ Analyt: rows('eins', 'zwei', 'drei') }] } },
  ])('keeps its message wherever its row goes, $levels', ({ definition, values }) => {
    show(definition, values);
    leave(nameIn('zwei'));
    expect(complaining()).toEqual(['zwei']);
    press(card('zwei'), 'Nach oben verschieben');
    expect(complaining()).toEqual(['zwei']);
    press(card('zwei'), 'Nach unten verschieben');
    press(card('eins'), 'Entfernen');
    expect(complaining()).toEqual(['zwei']);
    press(card('zwei'), 'Entfernen');
    expect(complaining()).toEqual([]);
  });

  it('keeps its message when the outer row moves', () => {
    show(formWith(group('Befund', [group('Analyt', [name, field('Notiz')])])), { Befund: [{ Analyt: rows('eins') }, { Analyt: rows('zwei') }] });
    leave(nameIn('eins'));
    const outer = card('eins').parentElement!.closest('div[style*="border"]') as HTMLElement;
    press(outer, 'Nach unten verschieben');
    expect(screen.getAllByDisplayValue(/eins|zwei/).map((input) => (input as HTMLInputElement).value)).toEqual(['zwei', 'eins']);
    expect(complaining()).toEqual(['eins']);
  });
});
