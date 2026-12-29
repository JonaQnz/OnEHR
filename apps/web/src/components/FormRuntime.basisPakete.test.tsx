import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScriptWorker } from '../test/scriptWorker';
import FormRuntime from './FormRuntime';

// The basic packages from examples/bundles, filled in the way a user does,
// with the script exactly as it is shipped. tests/integration/basis-packages
// stores the same values in an EHRbase.
const definitionOf = (slug: string, name: string) => JSON.parse(readFileSync(resolve(__dirname, `../../../../examples/bundles/${slug}/${slug}.json`), 'utf8'))
  .content.forms.find((form: { name: string }) => form.name === name).definition;

beforeEach(() => vi.stubGlobal('Worker', ScriptWorker));
afterEach(() => vi.unstubAllGlobals());
vi.setConfig({ testTimeout: 20_000 });

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const controls = (label: string): Control[] => screen.queryAllByText(label, { selector: 'label > span' })
  .flatMap((node) => [...node.closest('label')!.parentElement!.parentElement!.querySelectorAll<Control>('input, select, textarea')]);
const enter = (label: string, value: string, index = 0) => fireEvent.change(controls(label)[index], { target: { value } });
const shows = (label: string, value: string) => waitFor(() => expect(controls(label)[0]?.value).toBe(value), { timeout: 5000 });

async function open(slug: string, name: string, computed: string, props: Record<string, unknown> = {}) {
  const onSubmit = vi.fn();
  render(<FormRuntime definition={definitionOf(slug, name)} onSubmit={onSubmit} {...props} />);
  await waitFor(() => expect(controls(computed)[0]).toBeDisabled(), { timeout: 15_000 });
  return onSubmit;
}
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Formular absenden' }));

it('vital signs: NEWS2 and BMI appear, every measurement gets the entered time', async () => {
  const onSubmit = await open('vitalzeichen', 'Vitalzeichen mit NEWS2', 'NEWS2');
  expect(screen.queryByText('Messzeit Blutdruck')).toBeNull();
  enter('Gemessen am', '2026-02-01T10:00');
  enter('Bewusstseinslage', 'at0005');
  enter('Systolisch', '105');
  enter('Diastolisch', '70');
  enter('Pulsfrequenz', '95');
  enter('Atemfrequenz', '22');
  enter('Sauerstoffsättigung', '95');
  enter('Temperatur', '38.4');
  await screen.findByText('Für NEWS2 fehlt noch: Atemluft.');
  enter('Atemluft', 'false');
  await shows('NEWS2', '8');
  await waitFor(() => expect(controls('Sauerstofffluss')).not.toHaveLength(0));
  enter('Sauerstofffluss', '2');
  send();
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  const values = onSubmit.mock.calls[0][0];
  expect(values).toMatchObject({ news2: 8, raumluft: 'false', zeit_rr: '2026-02-01T10:00', zeit_news: '2026-02-01T10:00' });
  expect(values.zeit_gewicht ?? null).toBeNull();
});

it('vital signs: the request for a measurement goes away with the first one, the time entered before', async () => {
  await open('vitalzeichen', 'Vitalzeichen mit NEWS2', 'NEWS2');
  enter('Gemessen am', '2026-02-01T10:00');
  fireEvent.blur(controls('Gemessen am')[0]);
  await screen.findByText('Bitte mindestens einen Messwert eintragen.');
  enter('Pulsfrequenz', '95');
  await waitFor(() => expect(screen.queryByText('Bitte mindestens einen Messwert eintragen.')).toBeNull(), { timeout: 5000 });
});

it('Barthel index: the sum appears after the tenth area', async () => {
  await open('pflegeassessment', 'Barthel-Index', 'Barthel-Index');
  const areas = ['Essen und Trinken', 'Umsetzen vom Bett in den Stuhl', 'Waschen am Waschbecken', 'Toilette benutzen', 'Baden oder Duschen', 'Gehen auf der Ebene', 'Treppensteigen', 'An- und Auskleiden', 'Stuhlkontrolle', 'Harnkontrolle'];
  for (const [index, area] of areas.entries()) {
    const list = controls(area)[0] as HTMLSelectElement;
    enter(area, [...list.options].at(-1)!.value);
    if (index === 8) await screen.findByText('Noch offen: 1 von 10 Bereichen.');
  }
  await shows('Barthel-Index', '100');
});

it('pack years follow cigarettes and years, and disappear for people who never smoked', async () => {
  await open('sozialanamnese', 'Tabak und Alkohol', 'Packungsjahre').catch(() => undefined);
  enter('Rauchen', 'at0301');
  await waitFor(() => expect(controls('Zigaretten pro Tag')).not.toHaveLength(0));
  enter('Zigaretten pro Tag', '20');
  enter('Dauer des Rauchens', '15');
  await shows('Packungsjahre', '15');
  enter('Rauchen', 'at0300');
  await waitFor(() => expect(controls('Packungsjahre')).toHaveLength(0));
});
