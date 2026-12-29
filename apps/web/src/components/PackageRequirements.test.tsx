import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { FormBundle } from '../integration/formBundle';
import { PackageRequirements, requirementsOf } from './PackageRequirements';

afterEach(() => vi.unstubAllGlobals());
const bundle = (types: string[], content: FormBundle['content']) => ({
  bundleVersion: '2.0', manifest: { items: types.map((type) => ({ key: type, type, name: type })) }, content, warnings: [],
}) as unknown as FormBundle;
const icd = { key: 'icd', providerId: 'hapi-terminology', label: 'ICD-10-GM', bindingId: 'vs:icd' };
const summary = (value: FormBundle) => requirementsOf(value).map(({ name, optional }) => [name, optional]);

it('needs the provider only as much as the terminologies behind it', () => {
  expect(summary(bundle(['template'], { terminologyReferences: [{ ...icd, optional: true }] }))).toEqual([['EHRbase', false], ['HAPI-Terminologie-Plugin', true], ['ICD-10-GM', true]]);
  expect(summary(bundle([], { terminologyReferences: [{ ...icd, bindingVersion: '2026' }] }))).toEqual([['HAPI-Terminologie-Plugin', false], ['ICD-10-GM 2026', false]]);
  expect(summary(bundle([], { terminologies: [{ providerId: 'x' }] }))).toEqual([['Terminologie-Anbieter „x“', false]]);
  expect(summary(bundle(['script-connector'], undefined))).toEqual([['script-connector', false]]);
});

it('shows what is there, what is missing and what could not be checked', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/providers')) return Response.json([]);
    if (url.includes('vs%3Aicd')) return Response.json({ bindingId: 'vs:icd', bindingVersion: '2026' });
    if (url.includes('/validate')) return Response.json({ status: 'unknown-namespace' });
    return new Response('', { status: 403 });
  }));
  render(<MemoryRouter><PackageRequirements bundle={bundle([], { terminologyReferences: [
    icd, { ...icd, key: 'ops', label: 'OPS', bindingId: undefined, namespace: 'urn:ops' }, { ...icd, key: 'loinc', label: 'LOINC', bindingId: 'vs:loinc' },
  ] })} /></MemoryRouter>);
  const row = async (name: string) => (await screen.findByText(name)).closest('.bundle-row');
  expect(await screen.findByText('2026')).toBeInTheDocument();
  expect(await screen.findByText('Plugin aktivieren')).toHaveAttribute('href', '/plugins');
  expect(await row('OPS')).toHaveTextContent('erforderlichFehlt');
  expect(await row('LOINC')).toHaveTextContent('Nicht geprüft');
});

it('says so when a package needs nothing', () => {
  render(<MemoryRouter><PackageRequirements bundle={bundle(['form'], {})} /></MemoryRouter>);
  expect(screen.getByText(/Keine\./)).toBeInTheDocument();
});
