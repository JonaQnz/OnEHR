import { useEffect, useMemo, useRef, useState } from 'react';
import { currentLanguage, formInLanguage, formLanguage, formTexts, languageName, msg, t, templateTranslations, translateForm, type CanonicalForm, type FormText } from 'core';
import { offeredLanguages } from '../integration/language';
import '../pages/studio.css';
import './formTranslations.css';

type Template = Parameters<typeof templateTranslations>[1];

/** What a text is, for texts that are not the name of an element themselves. */
const KINDS: Record<string, string> = {
  name: msg('Name des Formulars'), description: msg('Beschreibung'), helpText: msg('Beschreibung'), placeholder: msg('Platzhalter'),
  text: msg('Antwort'), regexMessage: msg('Hinweis bei falschem Format'), content: msg('Text'), title: msg('Titel'),
};
const kindOf = ({ id, kind, of, text }: FormText) => {
  const what = id.startsWith('form/') && kind === 'description' ? t('Beschreibung des Formulars') : id.includes('/fields/') ? t('Umbenanntes Feld') : t(KINDS[kind] ?? '');
  return [of !== text && of, what].filter(Boolean).join(' · ');
};
const nameOf = (language: string) => languageName(language, currentLanguage());

/**
 * The language a form is written in, and its texts in the others. Works on a
 * copy: nothing changes until it is confirmed.
 */
export function FormTranslations<T extends CanonicalForm>({ form, template, onApply, onClose }: {
  form: T;
  /** The fields of the form's template as they are stored, for the names it has in other languages. */
  template?: Template;
  onApply: (form: T) => void;
  onClose: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const [draft, setDraft] = useState(form);
  const own = formLanguage(draft);
  const texts = useMemo(() => formTexts(draft), [draft]);
  const languages = useMemo(() => [...new Set([own, ...offeredLanguages().map(({ code }) => code), ...texts.flatMap(({ translations }) => Object.keys(translations))])], [own, texts]);
  const [chosen, setChosen] = useState('');
  const language = chosen !== own && languages.includes(chosen) ? chosen : languages.find((code) => code !== own) ?? '';
  // Kept as typed until it is confirmed: a stored translation has no space at its end.
  const [typed, setTyped] = useState<Record<string, Record<string, string>>>({});
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [shown, setShown] = useState<Set<string>>();

  const valueOf = (text: FormText) => typed[language]?.[text.id] ?? text.translations[language] ?? '';
  const write = (values: Record<string, string>) => setTyped((current) => ({ ...current, [language]: { ...current[language], ...values } }));
  const withTyped = () => Object.entries(typed).reduce((result, [code, values]) => translateForm(result, code, values), draft);

  const suggestions = useMemo(() => (template && language ? templateTranslations(draft, template, language) : {}), [draft, template, language]);
  const missing = texts.filter((text) => !valueOf(text).trim());
  const fromTemplate = Object.fromEntries(missing.filter(({ id }) => suggestions[id]?.sure).map(({ id }) => [id, suggestions[id].text]));
  const count = Object.keys(fromTemplate).length;
  // A row stays while its text is typed.
  const rows = onlyMissing && shown ? texts.filter(({ id }) => shown.has(id)) : texts;

  const changeOwn = (next: string) => { setDraft(formInLanguage(withTyped(), next)); setTyped({}); setShown(undefined); setOnlyMissing(false); };

  return <div role="presentation" className="bundle-dialog-backdrop">
    <div role="dialog" aria-modal="true" aria-labelledby="form-translations-title" className="bundle-dialog form-translations" onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
      <div className="studio-panel-head">
        <h2 id="form-translations-title" ref={title} tabIndex={-1}>{t('Sprachen und Übersetzungen')}</h2>
        <small>{t('Wer onEHR in einer anderen Sprache nutzt, sieht das Formular mit diesen Texten. Was fehlt, erscheint in der Sprache des Formulars. Gespeicherte Werte ändern sich nicht.')}</small>
        <div className="form-translations-choice">
          <label>{t('Sprache des Formulars')}
            <select className="form-input" value={own} onChange={(event) => changeOwn(event.target.value)}>
              {languages.map((code) => <option key={code} value={code}>{nameOf(code)}</option>)}
            </select>
          </label>
          <label>{t('Übersetzen in')}
            <select className="form-input" value={language} onChange={(event) => { setChosen(event.target.value); setShown(undefined); setOnlyMissing(false); }}>
              {languages.filter((code) => code !== own).map((code) => <option key={code} value={code}>{nameOf(code)}</option>)}
            </select>
          </label>
          {language && <>
            <label className="form-translations-missing"><input type="checkbox" checked={onlyMissing} onChange={(event) => { setOnlyMissing(event.target.checked); setShown(new Set(missing.map(({ id }) => id))); }} /> {t('Nur fehlende')}</label>
            <span className="studio-muted" role="status">{t('{done} von {total} übersetzt', { done: texts.length - missing.length, total: texts.length })}</span>
          </>}
        </div>
      </div>
      <div className="bundle-dialog-body">
        {count > 0 && <div className="form-translations-template">
          <span>{count === 1 ? t('Für einen fehlenden Text kennt das Template eine Übersetzung.') : t('Für {count} fehlende Texte kennt das Template eine Übersetzung.', { count })}</span>
          <button type="button" className="btn btn-secondary" onClick={() => write(fromTemplate)}>{t('Aus dem Template übernehmen')}</button>
        </div>}
        {language && rows.map((text) => {
          const value = valueOf(text);
          const suggestion = value.trim() ? undefined : suggestions[text.id];
          const long = text.text.length > 80 || text.text.includes('\n');
          const props = { className: 'form-input', lang: language, value, 'aria-label': t('{text} auf {language}', { text: text.text, language: nameOf(language) }), onChange: (event: { target: { value: string } }) => write({ [text.id]: event.target.value }) };
          return <div key={text.id} className="form-translations-row">
            <div><span lang={own}>{text.text}</span>{kindOf(text) && <small>{kindOf(text)}</small>}</div>
            <div>
              {long ? <textarea rows={3} {...props} /> : <input {...props} />}
              {suggestion && !suggestion.sure && <button type="button" className="form-translations-suggestion" onClick={() => write({ [text.id]: suggestion.text })}>{t('Name im Template: „{name}“ übernehmen', { name: suggestion.text })}</button>}
            </div>
          </div>;
        })}
        {language && rows.length === 0 && <div className="studio-muted">{texts.length ? t('Alles ist übersetzt.') : t('Dieses Formular hat noch keine Texte.')}</div>}
        {!language && <div className="studio-muted">{t('Es gibt noch keine weitere Sprache.')}</div>}
      </div>
      <div className="bundle-dialog-foot">
        <button type="button" className="btn btn-secondary" onClick={onClose}>{t('Abbrechen')}</button>
        <button type="button" className="btn" onClick={() => onApply(withTyped())}>{t('Änderungen übernehmen')}</button>
      </div>
    </div>
  </div>;
}

/** The current state in one line, with the button that opens the dialog. */
export function FormLanguageSetting({ form, onOpen }: { form: CanonicalForm; onOpen: () => void }) {
  const others = useMemo(() => [...new Set(formTexts(form).flatMap(({ translations }) => Object.keys(translations)))], [form]);
  return <div className="form-language-setting">
    <span>{nameOf(formLanguage(form))}{others.length > 0 && <small> · {t('auch auf {languages}', { languages: others.map(nameOf).join(', ') })}</small>}</span>
    <button type="button" className="btn btn-secondary" onClick={onOpen}>{t('Sprachen und Übersetzungen')}</button>
  </div>;
}
