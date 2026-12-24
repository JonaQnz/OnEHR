import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Plugins from './Plugins';

afterEach(() => vi.unstubAllGlobals());

it('switches an installed plugin on and off', async () => {
  let enabled = false;
  const manifest = { id: 'icd10gm', version: '1.0.0', name: 'ICD-10-GM-Import (BfArM)', extensionPoints: ['terminology'] };
  const state = () => ({ contributions: [], packages: [{ packageName: 'formbuilder-plugin-icd10gm', enabled, label: 'ICD-10-GM-Import (BfArM)', description: 'Lädt die ICD-10-GM', version: '1.0.0', ...(enabled ? { manifest } : {}) }] });
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { enabled = url.endsWith('/load'); sent.push(`${url.split('/plugins')[1]} ${JSON.parse(String(init.body)).packageName}`); }
    return Response.json({ ...state(), manifest });
  }));
  render(<Plugins />);
  expect(await screen.findByText('ICD-10-GM-Import (BfArM)')).toBeInTheDocument();
  expect(screen.getByText('Lädt die ICD-10-GM')).toBeInTheDocument();
  expect(screen.getByText('Installierte Plugins (0 von 1 aktiv)')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Einschalten'));
  expect(await screen.findByText('Ausschalten')).toBeInTheDocument();
  expect(screen.getByText('ICD-10-GM-Import (BfArM) wurde eingeschaltet.')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Ausschalten'));
  expect(await screen.findByText('Einschalten')).toBeInTheDocument();
  expect(sent).toEqual(['/load formbuilder-plugin-icd10gm', '/unload formbuilder-plugin-icd10gm']);
});
