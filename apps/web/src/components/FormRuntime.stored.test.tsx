import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScriptWorker } from '../test/scriptWorker';
import FormRuntime, { type FormRuntimeHandle } from './FormRuntime';

// A stored document is shown the way it was saved: the form adds no default
// values to it, and once it is finalized its script changes nothing either.
vi.setConfig({ testTimeout: 20_000 });

const requests = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/script-connectors/'));
beforeEach(() => {
  vi.stubGlobal('Worker', ScriptWorker);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result: 'aus dem Labor' }), { headers: { 'Content-Type': 'application/json' } })));
});
afterEach(() => vi.unstubAllGlobals());

const bound = (id: string, label: string, type = 'input-text', extra = {}) => ({ id, type, label, binding: { path: `/content/${id}`, rmType: 'DV_TEXT' }, ...extra });
const script = `
export default defineFormScript(({ form, ui, api, events }) => {
  form.computed('bmi', { dependsOn: ['gewicht', 'groesse'], calculate: ({ gewicht, groesse }) => (gewicht && groesse ? Math.round(gewicht / (groesse / 100) ** 2) : null) });
  form.computed('einstufung', { dependsOn: ['bmi'], persist: false, calculate: ({ bmi }) => (bmi ? 'BMI ' + bmi : '') });
  form.computed('summe', { dependsOn: ['gewicht', 'groesse'], calculate: ({ gewicht, groesse }) => 'Summe ' + (Number(gewicht) + Number(groesse)) });
  events.afterLoad(async () => {
    ui.field('kommentar').setVisible(form.values.bmi > 0);
    form.field('notiz').setValue('vom Skript');
    form.updateValues({ hinweis: 'vom Skript' });
    form.group('mittel').addItem({ wirkstoff: 'vom Skript' });
    void form.field('allergie').prefill('vom Skript', { source: 'test' });
    form.field('labor').setValue(await api.call('labor.last', {}));
  });
  events.afterSubmit(async () => { form.field('notiz').setValue('nach dem Absenden'); await api.call('labor.sent', {}); });
});`;
const definition = {
  id: 'form', version: '1.0.0', schemaVersion: '1.0', locales: {},
  formScript: { language: 'typescript', source: script, compiled: script },
  layout: { type: 'form', children: [
    bound('gewicht', 'Gewicht', 'input-number'), bound('groesse', 'Größe', 'input-number'), bound('bmi', 'BMI', 'input-number'),
    // Not part of the document: shown only.
    bound('einstufung', 'Einstufung'), { id: 'summe', type: 'input-text', label: 'Summe' },
    bound('kommentar', 'Kommentar'), bound('notiz', 'Notiz'), bound('hinweis', 'Hinweis'), bound('labor', 'Labor'),
    bound('allergie', 'Allergien', 'input-text', { defaultValue: 'keine bekannt' }),
    bound('portionen', 'Portionen', 'input-number', { defaultValue: 1 }),
    { id: 'mittel', type: 'container', label: 'Medikamente', repeatable: true, repeatMin: 0, repeatMax: -1, children: [bound('wirkstoff', 'Wirkstoff')] },
  ] },
} as never;
const saved = { gewicht: 80, groesse: 180, bmi: 99, kommentar: 'gespeichert' };

const field = (label: string) => screen.queryAllByText(label, { selector: 'label > span' })[0]?.closest('label')!.parentElement!.parentElement!.querySelector<HTMLInputElement>('input, select, textarea');
const value = (label: string) => field(label)?.value;
const scriptIsDone = () => waitFor(() => expect(value('Einstufung')).toMatch(/^BMI/), { timeout: 15_000 });

it('a new form starts with its default values', () => {
  render(<FormRuntime definition={definition} mode="create" />);
  expect([value('Allergien'), value('Portionen')]).toEqual(['keine bekannt', '1']);
});

it('a finalized document is shown exactly as it was stored, whatever its script does', async () => {
  const onValuesChange = vi.fn();
  render(<FormRuntime definition={definition} initialValues={saved} mode="view" readOnly stored="final" onValuesChange={onValuesChange} />);
  expect([value('Allergien'), value('Portionen')]).toEqual(['', '']);
  // What the document does not contain is computed from what it does contain.
  await scriptIsDone();
  expect([value('Einstufung'), value('Summe')]).toEqual(['BMI 99', 'Summe 260']);
  await waitFor(() => expect(value('Kommentar')).toBe('gespeichert'));
  await new Promise((done) => { setTimeout(done, 300); });
  expect([value('BMI'), value('Allergien'), value('Portionen'), value('Notiz'), value('Hinweis'), value('Labor')]).toEqual(['99', '', '', '', '', '']);
  expect(screen.queryByText('Wirkstoff')).toBeNull();
  expect(requests()).toEqual([]);
  expect(onValuesChange.mock.calls.at(-1)![0]).toMatchObject(saved);
});

it('an existing document being edited gets no default values, its script works as before', async () => {
  render(<FormRuntime definition={definition} initialValues={{ ...saved, bmi: 25 }} mode="edit" stored="open" />);
  expect([value('Allergien'), value('Portionen')]).toEqual(['', '']);
  await scriptIsDone();
  fireEvent.change(field('Gewicht')!, { target: { value: '100' } });
  await waitFor(() => expect(value('BMI')).toBe('31'), { timeout: 5000 });
  await waitFor(() => expect(value('Labor')).toBe('aus dem Labor'), { timeout: 5000 });
  expect(value('Notiz')).toBe('vom Skript');
});

it('after finalizing, the form shows what was stored and still finishes its afterSubmit script', async () => {
  const runtime = createRef<FormRuntimeHandle>();
  const { rerender } = render(<FormRuntime ref={runtime} definition={definition} mode="create" />);
  await waitFor(() => expect(value('Labor')).toBe('aus dem Labor'), { timeout: 15_000 });
  // The server has the last word on what is stored.
  rerender(<FormRuntime ref={runtime} definition={definition} mode="create" initialValues={{ ...saved, notiz: 'vom Server' }} readOnly stored="final" />);
  await runtime.current!.runLifecycle('afterSubmit');
  await new Promise((done) => { setTimeout(done, 300); });
  expect([value('BMI'), value('Notiz'), value('Allergien'), value('Hinweis')]).toEqual(['99', 'vom Server', '', '']);
  expect(requests()).toHaveLength(2);
});

const shipped = (slug: string, name: string) => JSON.parse(readFileSync(resolve(__dirname, `../../../../examples/bundles/${slug}/${slug}.json`), 'utf8'))
  .content.forms.find((form: { name: string }) => form.name === name).definition;
const quantity = (magnitude: number, unit: string) => ({ magnitude, unit });
interface Node { id?: string; type: string; options?: Array<{ value: string }>; children?: Node[] }
const lastOption = (node: Node): Record<string, string> => Object.assign(
  node.type === 'input-ordinal' && node.options?.length ? { [node.id!]: node.options.at(-1)!.value } : {},
  ...(node.children ?? []).map(lastOption),
);

it.each([
  ['NEWS2', 'vitalzeichen', 'Vitalzeichen mit NEWS2', { bewusstsein: 'at0005', rr_sys: quantity(105, 'mm[Hg]'), puls: quantity(95, '/min'), af: quantity(22, '/min'), spo2: { numerator: 95, denominator: 100 }, temp: quantity(38.4, 'Cel'), raumluft: 'false', o2_fluss: quantity(2, 'l/min'), skala2: false, news2: 17 }, '17'],
  ['BMI', 'vitalzeichen', 'Vitalzeichen mit NEWS2', { groesse: quantity(180, 'cm'), gewicht: quantity(80, 'kg'), bmi: quantity(99, 'kg/m2') }, '99'],
  ['Barthel-Index', 'pflegeassessment', 'Barthel-Index', { ...lastOption(shipped('pflegeassessment', 'Barthel-Index').layout), summe: 5 }, '5'],
])('%s as shipped: a stored result stays', async (label, slug, name, values, expected) => {
  const definition = shipped(slug, name);
  render(<FormRuntime definition={definition} mode="view" readOnly stored="final" initialValues={values as never} />);
  await waitFor(() => expect(field(label)).toBeDisabled(), { timeout: 15_000 });
  await new Promise((done) => { setTimeout(done, 1500); });
  expect(value(label)).toBe(expected);
});
