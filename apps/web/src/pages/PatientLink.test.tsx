import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PatientLink from './PatientLink';

afterEach(() => vi.unstubAllGlobals());

const TOKEN = 'x'.repeat(43);
const form = {
  id: 'f1', name: 'Schmerzfragebogen', version: '1', schemaVersion: '1.0', sourceTemplates: [], bindings: {}, locales: { en: {} },
  layout: { type: 'form', children: [{ type: 'input-text', id: 'schmerz', label: 'Wie stark sind Ihre Schmerzen?' }] },
};

function open() {
  render(<MemoryRouter initialEntries={[`/p/${TOKEN}`]}><Routes><Route path="/p/:token" element={<PatientLink />} /></Routes></MemoryRouter>);
}

it('shows only the form, saves for later and thanks after sending', async () => {
  const calls: Array<{ url: string; method: string; body?: unknown; credentials?: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method || 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined, credentials: init?.credentials });
    if (!init?.method) return Response.json({ title: form.name, organisation: 'Praxis Muster', intro: 'Bitte vor dem Termin ausfüllen.', expiresAt: '2026-12-31T12:00:00.000Z', form, values: {}, revision: 2 });
    if (init.method === 'PUT') return Response.json({ revision: 3 });
    return Response.json({ done: true });
  }));
  open();
  expect(await screen.findByRole('heading', { name: 'Schmerzfragebogen' })).toBeInTheDocument();
  expect(screen.getByText('Praxis Muster')).toBeInTheDocument();
  expect(screen.getByText('Bitte vor dem Termin ausfüllen.')).toBeInTheDocument();
  expect(screen.getByText(/Wie stark sind Ihre Schmerzen/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mittel' } });
  fireEvent.click(screen.getByRole('button', { name: /Zwischenspeichern/ }));
  expect(await screen.findByText(/Zwischengespeichert/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Absenden' }));
  expect(await screen.findByText('Vielen Dank!')).toBeInTheDocument();
  expect(calls.map((call) => [call.method, call.url.replace(/^.*\/guest\//, '')])).toEqual([['GET', TOKEN], ['PUT', `${TOKEN}/values`], ['POST', `${TOKEN}/submit`]]);
  expect(calls[1].body).toEqual({ values: { schmerz: 'mittel' }, revision: 2 });
  expect(calls[2].body).toMatchObject({ values: { schmerz: 'mittel' }, revision: 3 });
  expect(calls.every((call) => call.credentials === 'omit')).toBe(true);
});

it('explains an invalid or used link', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Dieser Link ist ungültig, abgelaufen oder wurde schon benutzt.' }, { status: 404 })));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent(/ungültig, abgelaufen/);
  expect(screen.queryByRole('button', { name: 'Absenden' })).toBeNull();
});

it('looks up codes through the link, since a patient has no account', async () => {
  const calls: string[] = [];
  const coded = { ...form, layout: { type: 'form', children: [{ type: 'input-text', id: 'ort', label: 'Wo tut es weh?', codeMappings: { enabled: true, requireMapping: true, terminologies: [{ id: 'orte', label: 'Orte', providerId: 'terms', bindingId: 'urn:orte' }] } }] } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url.replace(/^.*\/api\//, '').split('?')[0]);
    if (url.includes('/search')) return Response.json([{ namespace: 'urn:x', code: 'KNIE', display: 'Knie' }]);
    if (url.includes('/validate')) return Response.json({ status: 'valid' });
    return Response.json({ title: form.name, expiresAt: '2026-12-31T12:00:00.000Z', form: coded, values: {}, revision: 1 });
  }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: /Code hinzufügen/ }));
  fireEvent.focus(await screen.findByRole('combobox'));
  fireEvent.mouseDown(await screen.findByRole('option', { name: /Knie/ }));
  expect(await screen.findByDisplayValue('Knie')).toBeInTheDocument();
  expect(calls.slice(1).length).toBeGreaterThan(0);
  expect(calls.slice(1).every((call) => call.startsWith(`guest/${TOKEN}/terminology/`))).toBe(true);
});
