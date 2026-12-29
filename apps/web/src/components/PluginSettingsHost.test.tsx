import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import PluginSettingsHost from './PluginSettingsHost';

const contribution = { key: 'k', pluginId: 'ki', extensionPoint: 'settings', scope: 'global', label: 'KI', secretKeys: ['apiKey'], propertySchema: { type: 'object', properties: {
  baseUrl: { type: 'string', format: 'uri', title: 'Adresse' }, model: { type: 'string', title: 'Modell' },
  apiKey: { type: 'string', format: 'password', title: 'Schlüssel', boundTo: 'baseUrl' }, approved: { type: 'boolean', title: 'Freigabe', boundTo: 'baseUrl' },
} } };
const stored = { baseUrl: 'https://ki.example/v1', model: 'a', apiKey: '***', approved: true };
const sent: any[] = [];
afterEach(() => { vi.unstubAllGlobals(); sent.length = 0; });

async function show() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { sent.push(JSON.parse(String(init.body))); return Response.json({ settings: sent.at(-1) }); }
    return Response.json(url.includes('/settings/') ? { settings: stored, contribution } : { contributions: [contribution] });
  }));
  render(<MemoryRouter><PluginSettingsHost pluginId="ki" /></MemoryRouter>);
  const address = await screen.findByLabelText('Adresse') as HTMLInputElement;
  return { address, key: screen.getByLabelText(/^Schlüssel/) as HTMLInputElement, approved: screen.getByLabelText('Freigabe') as HTMLInputElement };
}
const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });

it('another address starts without the key and the consent of the old one', async () => {
  const { address, key, approved } = await show();
  type(screen.getByLabelText('Modell') as HTMLInputElement, 'b');
  expect([key.value, approved.checked]).toEqual(['***', true]);
  type(address, 'https://fremd.example/v1');
  expect([key.value, approved.checked]).toEqual(['', false]);
  fireEvent.click(screen.getByRole('button', { name: 'Plugin-Einstellungen speichern' }));
  await waitFor(() => expect(sent).toEqual([{ baseUrl: 'https://fremd.example/v1', model: 'b', apiKey: '', approved: false }]));
});

it('a slip in the address costs nothing once it is undone', async () => {
  const { address, key, approved } = await show();
  type(address, 'https://ki.example/v12');
  expect(key.value).toBe('');
  type(address, 'https://ki.example/v1');
  expect([key.value, approved.checked]).toEqual(['***', true]);
  expect(screen.getByRole('button', { name: 'Plugin-Einstellungen speichern' })).toBeDisabled();
});

it('a key typed for the new address stays while the address is corrected, the consent is asked for again', async () => {
  const { address, key, approved } = await show();
  type(address, 'https://neu.example');
  type(key, 'neuer-schluessel');
  fireEvent.click(approved);
  expect(approved.checked).toBe(true);
  type(address, 'https://neu.example/v1');
  expect([key.value, approved.checked]).toEqual(['neuer-schluessel', false]);
});
