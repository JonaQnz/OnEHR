import { currentLocale, msg, t } from 'plugin-api';
import type { CanonicalForm, RuntimeValues } from 'core';
import type { FormBuilderPlugin, PluginActionContext, PluginActionResult, PluginActivationContext, PluginView } from 'plugin-api';
import { objection, preferred, targets, WORDS } from './fields';
import { page } from './html';
import { sheet } from './pdf';
import { isFinding, readText } from './text';

export { preferred, targets } from './fields';
export { format, merge, readText, writeText } from './text';
export { page } from './html';

const MAX_TEXT = 20_000;
const problem = (message: string): PluginActionResult => ({ errors: [{ path: 'plugin:koerperschema', message }] });
const same = (text: string) => text.replace(/\r\n?/g, '\n').trimEnd();

const formOf = (action: PluginActionContext) => (action.form || {}) as unknown as CanonicalForm;
const valuesOf = (action: PluginActionContext) => (action.data || {}) as RuntimeValues;
/** Sent, or opened just to look at it. */
const finished = (action: PluginActionContext) => ['submitted', 'cancelled'].includes(String(action.metadata?.status)) || action.metadata?.mode === 'view';
const fieldOf = (action: PluginActionContext) => targets(formOf(action), valuesOf(action), finished(action)).find((field) => field.id === action.input?.fieldId);

/**
 * Puts the text into the open form. `known` are the texts the drawing knows of;
 * if the form says something else by now, somebody typed there, and the drawing
 * has to take that in first.
 */
export function write(action: PluginActionContext): PluginActionResult {
  const field = fieldOf(action);
  if (!field) return problem(t('Dieses Feld gibt es im Formular gerade nicht.'));
  const { text, known } = action.input || {};
  if (typeof text !== 'string' || !Array.isArray(known)) return problem(t('Die Angaben sind unvollständig.'));
  if (text.length > MAX_TEXT) return problem(t('Der Text ist zu lang für das Formular.'));
  if (!known.some((entry) => typeof entry === 'string' && same(entry) === same(field.text))) return { data: { changed: true, text: field.text } };
  const against = objection(formOf(action), valuesOf(action), field.id, text);
  if (against) return problem(t('Das Formular nimmt den Text nicht an: {against}', { against }));
  return { formValues: { [field.id]: text }, data: { changed: false } };
}

/** Drawing and findings on a page to print. */
export function print(action: PluginActionContext): PluginActionResult {
  const text = typeof action.input?.text === 'string' ? action.input.text : '';
  const findings = text.length <= MAX_TEXT ? readText(text, false).filter(isFinding) : [];
  if (!findings.length) return problem(t('Es ist noch nichts eingezeichnet.'));
  const now = new Date();
  const day = (locale: string) => new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const name = typeof action.form?.name === 'string' ? action.form.name : '';
  return { message: t('PDF erstellt.'), download: { fileName: `koerperschema-${day('en-CA')}.pdf`, mediaType: 'application/pdf', base64: sheet(findings, [name, day(currentLocale())].filter(Boolean).join(' · ')).toString('base64') } };
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'koerperschema', version: '1.0.0', apiVersion: '1.0', name: msg('Körperschema'),
    description: msg('Schmerzen, Wunden und andere Befunde auf einer Körperzeichnung antippen. Der Text dazu steht sofort im Formular.'),
    extensionPoints: ['settings', 'ui'], permissions: [],
  },
  activate(context: PluginActivationContext) {
    const words = () => { const { fieldWords } = context.getSettings(); return typeof fieldWords === 'string' && fieldWords.trim() ? fieldWords : WORDS; };

    function render(action: PluginActionContext): PluginView {
      const done = finished(action);
      const fields = targets(formOf(action), valuesOf(action), done);
      const field = preferred(fields, words());
      if (!fields.length || (done && !field)) return { blocks: [{ type: 'text', text: done ? t('In diesem Formular ist kein Körperschema ausgefüllt.') : t('Dieses Formular hat kein freies Textfeld, in das das Körperschema schreiben kann.') }] };
      return { html: page({ mode: done ? 'read' : 'edit', fields: done ? fields.filter((entry) => entry.id === field) : fields, field }) };
    }

    context.registerView({
      key: 'koerperschema', viewId: 'koerperschema.view', label: msg('Körperschema'), slot: 'session', render,
      actions: {
        'koerperschema.write': write,
        'koerperschema.read': { readsOnly: true, run: (action) => ({ data: { text: fieldOf(action)?.text ?? null } }) },
        'koerperschema.sheet': { readsOnly: true, run: print },
      },
    });
    context.registerView({
      key: 'koerperschema-probe', viewId: 'koerperschema.try', label: msg('Ausprobieren'), slot: 'plugin',
      render: () => ({ html: page({ mode: 'try', fields: [] }) }), actions: { 'koerperschema.try.sheet': { readsOnly: true, run: print } },
    });
    context.registerSettingsPanel({
      key: 'koerperschema-settings', panelId: 'formbuilder.koerperschema.settings', label: msg('Körperschema'), scope: 'global',
      propertySchema: { type: 'object', properties: {
        fieldWords: { type: 'string', title: msg('Feld erkennen an'), default: WORDS, description: msg('Heißt ein Textfeld so ähnlich, öffnet sich das Körperschema von selbst und schreibt dorthin. Mehrere Wörter mit Komma trennen, das wichtigste zuerst; Wortteile reichen („Wund“ findet auch „Wundbeschreibung“). In anderen Formularen bleibt es zugeklappt.') },
      } },
    });
  },
};
export default plugin;
