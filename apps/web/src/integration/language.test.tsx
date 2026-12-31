import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { currentLanguage, removeMessages, setLanguageSource, t } from 'core';
import FormRuntime from '../components/FormRuntime';
import LanguageSwitch from '../components/LanguageSwitch';
import { languageHasChanged, loadLanguage, offeredLanguages } from './language';

const german = { language: 'de', defaultLanguage: 'de', messages: {}, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] };
const english = { ...german, language: 'en', messages: { Speichern: 'Save', 'Ja': 'Yes' } };
const answer = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => { request.mockReset(); vi.stubGlobal('fetch', request); });
afterEach(() => { vi.unstubAllGlobals(); setLanguageSource(() => 'de'); removeMessages('app'); document.documentElement.lang = 'de'; });

describe('the language of the page', () => {
  it('is what the server says, and the page is marked with it', async () => {
    request.mockResolvedValue(answer(english));
    await loadLanguage();
    expect(currentLanguage()).toBe('en');
    expect(t('Speichern')).toBe('Save');
    expect(document.documentElement.lang).toBe('en');
    expect(offeredLanguages()).toHaveLength(2);
    expect(await languageHasChanged()).toBe(false);
    request.mockResolvedValue(answer(german));
    expect(await languageHasChanged()).toBe(true);
  });

  it('is the last one without an answer, English the first time, so that the page still opens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const failure of [() => request.mockRejectedValue(new Error('offline')), () => request.mockResolvedValue(answer({ error: 'x' }, false)), () => request.mockResolvedValue(answer('<html>'))]) {
      failure();
      localStorage.clear();
      await loadLanguage();
      expect(currentLanguage()).toBe('en');
      expect(t('Speichern')).toBe('Save');
      setLanguageSource(() => 'de');
    }
    request.mockResolvedValue(answer(german));
    await loadLanguage();
    request.mockRejectedValue(new Error('offline'));
    await loadLanguage();
    expect(currentLanguage()).toBe('de');
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  it('can be chosen, and says so when that did not work', async () => {
    request.mockResolvedValue(answer(german));
    await loadLanguage();
    render(<LanguageSwitch />);
    request.mockResolvedValue(answer({ error: 'no' }, false));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Die Sprache ließ sich nicht ändern.'));
    const [url, init] = request.mock.lastCall!;
    expect(url).toMatch(/\/language$/);
    expect(init).toMatchObject({ method: 'PUT', body: '{"language":"en"}' });
  });
});

it('a form is filled in in the language of the page, its values stay the same', async () => {
  const definition = {
    id: 'f', name: 'Diagnose', version: '1', schemaVersion: '1.0', revision: 0, extensions: {}, sourceTemplates: [], bindings: {}, locales: {},
    settings: { translations: { name: { en: 'Diagnosis' } } },
    layout: { type: 'form', children: [
      { type: 'input-select', id: 's', label: 'Schweregrad', uiElement: 'RadioButtons', required: true, translations: { label: { en: 'Severity' } }, options: [{ value: 'at1', text: 'Leicht', translations: { text: { en: 'Mild' } } }, { value: 'at2', text: 'Schwer' }] },
    ] },
  };
  request.mockResolvedValue(answer(english));
  await loadLanguage();
  const onValuesChange = vi.fn();
  render(<FormRuntime definition={definition as any} showSubmit={false} onValuesChange={onValuesChange} />);
  expect(screen.getByText('Diagnosis')).toBeInTheDocument();
  expect(screen.getByText(/Severity/)).toBeInTheDocument();
  expect(screen.getByLabelText('Schwer')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Mild'));
  await waitFor(() => expect(onValuesChange.mock.lastCall?.[0]).toMatchObject({ s: 'at1' }));
});
