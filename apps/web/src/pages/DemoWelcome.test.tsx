import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { registerMessages, removeMessages, setLanguageSource } from 'core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import english from '../../../../packages/core/locales/en.json';
import { AuthStateContext, type AuthState } from '../components/authState';
import DemoWelcome from './DemoWelcome';

afterEach(() => { vi.unstubAllGlobals(); setLanguageSource(() => 'de'); removeMessages('app'); });
const open = (permissions: string[]) => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(String(url).endsWith('/patients/DEMO-006') ? { patientId: 'DEMO-006', patientNamespace: 'default', ehrId: 'e6' } : [{ id: 'old', name: 'Klinische Aufnahme', status: 'archived' }, { id: 'f1', name: 'Klinische Aufnahme', status: 'published' }])));
  render(<MemoryRouter><AuthStateContext.Provider value={{ mode: 'local', permissions, roles: [], demo: true } as unknown as AuthState}><DemoWelcome /></AuthStateContext.Provider></MemoryRouter>);
};

it('leads to every part of the demo, in both languages', async () => {
  open(['form.design']);
  expect(await screen.findByRole('link', { name: 'Klinische Aufnahme öffnen' })).toHaveAttribute('href', '/compositions/f1?patientId=DEMO-006&returnUrl=%2Fpatients%2FDEMO-006&patientNamespace=default&ehrId=e6');
  for (const target of ['/patients/DEMO-001', '/functions', '/forms', '/hub', '/widgets']) expect(document.querySelector(`a[href="${target}"]`), target).not.toBeNull();
  expect(screen.getByText('npm run demo:reset')).toBeInTheDocument();
  cleanup();
  registerMessages('en', english);
  setLanguageSource(() => 'en');
  open(['form.design']);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Welcome to the OnEHR demo');
});

it('the clinical account sees no links it may not open', async () => {
  open([]);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  for (const target of ['/functions', '/forms', '/hub', '/widgets']) expect(document.querySelector(`a[href="${target}"]`), target).toBeNull();
});

it('names the people the demo really creates', () => {
  open([]);
  const { patients } = JSON.parse(readFileSync(resolve(__dirname, '../../../../examples/demo/patienten.json'), 'utf8')) as { patients: Array<{ patientId: string; firstName: string; lastName: string }> };
  const list = [...document.querySelectorAll('li')].map((entry) => `${entry.querySelector('small')?.textContent} ${entry.querySelector('a')?.textContent}`);
  expect(list).toEqual(patients.map((entry) => `${entry.patientId} ${entry.firstName} ${entry.lastName}`));
});
