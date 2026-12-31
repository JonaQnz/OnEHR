import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { formInLanguage, type CanonicalForm } from 'core';
import { canonicalToCanvas, canvasToCanonical } from './formCanvasAdapter';
import { FormLanguageSetting, FormTranslations } from './FormTranslations';

vi.mock('../integration/language', () => ({ offeredLanguages: () => [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] }));

const severity = { path: '/items[at0005]/value', templateAlias: 'd', rmType: 'DV_CODED_TEXT' };
const form = (): CanonicalForm => ({
  id: 'f', name: 'Diagnose', version: '1', sourceTemplates: [], bindings: {}, locales: { en: {} },
  layout: { type: 'form', children: [{ type: 'container', children: [
    { type: 'row', children: [{ type: 'column', spanLarge: 12, spanMedium: 12, spanSmall: 12, children: [{ type: 'header', id: 'h', content: 'Angaben', translations: { content: { en: 'Details' } } }] }] },
    { type: 'container', id: 'g', label: 'Gruppe A', translations: { label: { en: 'Group A' } }, children: [
      { type: 'input-select', id: 's', name: 'd_s', label: 'Schweregrad', uiElement: 'Dropdown', binding: severity, options: [
        { value: 'at1', text: 'Leicht', rmValue: 'Mild', translations: { text: { en: 'Mild' } } }, { value: 'at2', text: 'Schwer', rmValue: 'Severe' }] },
      { type: 'input-text', id: 'n', name: 'd_n', label: 'Notiz', uiElement: 'TextInput', translations: { label: { en: 'Note' } }, validation: { regex: '^a', regexMessage: 'Nur a', translations: { regexMessage: { en: 'Only a' } } } },
    ] },
  ] }] },
});
const template = { fields: [{ openehrPath: severity.path, label: 'Schweregrad', translations: { label: { en: 'Severity' } }, options: [
  { value: 'at1', text: 'Leicht', translations: { text: { en: 'Mild' } } }, { value: 'at2', text: 'Schwer', translations: { text: { en: 'Severe' } } }] }] };
const find = (value: any, id: string): any => value.id === id ? value : (value.children || []).map((child: any) => find(child, id)).find(Boolean);

describe('translations on the canvas of the designer', () => {
  it('come back unchanged, also after an edit of something else', () => {
    const items = canonicalToCanvas(form());
    const saved = canvasToCanonical(items, form());
    for (const id of ['h', 'g', 's', 'n']) expect(find(saved.layout, id).translations).toEqual(find(form().layout, id).translations);
    expect(find(saved.layout, 's').options[0].translations).toEqual({ text: { en: 'Mild' } });
    const note = items.find((item) => item.id === 'n');
    note.regex = '^b';
    note.label = 'Bemerkung';
    const edited = find(canvasToCanonical(items, form()).layout, 'n');
    expect(edited.label).toBe('Bemerkung');
    expect(edited.translations).toEqual({ label: { en: 'Note' } });
    expect(edited.validation).toMatchObject({ regex: '^b', regexMessage: 'Nur a', translations: { regexMessage: { en: 'Only a' } } });
  });

  it('a yes or no question offers its answers in the language of the form', () => {
    const answers = (value: CanonicalForm) => canonicalToCanvas(value).find((item) => item.id === 'b').options.map((option: any) => option.text);
    const question = { ...form(), layout: { type: 'form', children: [{ type: 'input-boolean', id: 'b', label: 'Fieber' }] } };
    expect(answers(question)).toEqual(['Ja', 'Nein']);
    expect(answers(formInLanguage(question, 'en'))).toEqual(['Yes', 'No']);
  });
});

describe('FormTranslations', () => {
  const onApply = vi.fn();
  const onClose = vi.fn();
  beforeEach(() => { onApply.mockClear(); onClose.mockClear(); });
  afterEach(() => vi.restoreAllMocks());
  const open = (value = form()) => render(<FormTranslations form={value} template={template} onApply={onApply} onClose={onClose} />);
  const field = (text: string) => screen.getByLabelText(`${text} auf Englisch`) as HTMLInputElement;

  it('shows every text with its translation and saves what was typed', () => {
    open();
    expect(field('Gruppe A').value).toBe('Group A');
    expect(field('Diagnose').value).toBe('');
    fireEvent.change(field('Diagnose'), { target: { value: 'Diagnosis ' } });
    fireEvent.change(field('Notiz'), { target: { value: '' } });
    expect(field('Diagnose').value).toBe('Diagnosis ');
    fireEvent.click(screen.getByText('Änderungen übernehmen'));
    const saved = onApply.mock.calls[0][0];
    expect(saved.name).toBe('Diagnose');
    expect(saved.settings.translations.name).toEqual({ en: 'Diagnosis' });
    expect(find(saved.layout, 'n').translations).toBeUndefined();
    expect(find(saved.layout, 'n').label).toBe('Notiz');
  });

  it('takes missing texts from the template, but only offers them for a renamed field', () => {
    open();
    fireEvent.click(screen.getByText('Aus dem Template übernehmen'));
    expect(field('Schweregrad').value).toBe('Severity');
    expect(field('Schwer').value).toBe('Severe');
    expect(screen.queryByText('Aus dem Template übernehmen')).toBeNull();

    const renamed = form();
    find(renamed.layout, 's').label = 'Schmerzstärke';
    onApply.mockClear();
    open(renamed);
    expect(field('Schmerzstärke').value).toBe('');
    fireEvent.click(screen.getByText('Name im Template: „Severity“ übernehmen'));
    expect(field('Schmerzstärke').value).toBe('Severity');
  });

  it('a row filtered as missing stays while its text is typed', () => {
    open();
    fireEvent.click(screen.getByLabelText('Nur fehlende'));
    expect(screen.queryByLabelText('Gruppe A auf Englisch')).toBeNull();
    fireEvent.change(field('Diagnose'), { target: { value: 'D' } });
    expect(field('Diagnose').value).toBe('D');
    expect(screen.getByRole('status')).toHaveTextContent('6 von 8 übersetzt');
  });

  it('changes the language of the form together with what was typed', () => {
    open();
    fireEvent.change(field('Schweregrad'), { target: { value: 'Severity' } });
    fireEvent.change(screen.getByLabelText('Sprache des Formulars'), { target: { value: 'en' } });
    expect((screen.getByLabelText('Severity auf Deutsch') as HTMLInputElement).value).toBe('Schweregrad');
    fireEvent.click(screen.getByText('Änderungen übernehmen'));
    const saved = onApply.mock.calls[0][0];
    expect(saved.settings.defaultLocale).toBe('en-GB');
    expect(find(saved.layout, 's').label).toBe('Severity');
    expect(find(saved.layout, 's').options[0]).toMatchObject({ value: 'at1', text: 'Mild' });
    expect(find(saved.layout, 's').options[1]).toMatchObject({ text: 'Schwer', rmValue: 'Severe' });
  });

  it('closes without changing anything', () => {
    open();
    fireEvent.change(field('Diagnose'), { target: { value: 'x' } });
    fireEvent.keyDown(field('Diagnose'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('has the focus once it is open, so that Escape closes it', () => {
    const onClose = vi.fn();
    render(<FormTranslations form={form()} onApply={onApply} onClose={onClose} />);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('says in the settings which languages there are', () => {
    const openDialog = vi.fn();
    render(<FormLanguageSetting form={form()} onOpen={openDialog} />);
    expect(screen.getByText('Deutsch', { exact: false })).toHaveTextContent('Deutsch · auch auf Englisch');
    fireEvent.click(screen.getByText('Sprachen und Übersetzungen'));
    expect(openDialog).toHaveBeenCalled();
  });
});
