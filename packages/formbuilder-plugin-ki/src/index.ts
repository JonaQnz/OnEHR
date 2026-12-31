import { currentLocale, msg, t } from 'plugin-api';
import type { CanonicalForm, RuntimeValues } from 'core';
import { collectRuntimeFields, formatRuntimeValue } from 'core';
import type { FormBuilderPlugin, JsonObject, PluginActionContext, PluginActivationContext, PluginView } from 'plugin-api';
import { askable, check, describe, isEmpty, type Suggestion } from './fields';
import { answersOf, createAsk, INSTRUCTIONS, problemOf, type Ask, type KiSettings } from './model';
import { hide, type KnownPatient } from './privacy';

export { askable, check, describe } from './fields';
export { answersOf, createAsk, isLocal, problemOf } from './model';
export { hide } from './privacy';

const MAX_TEXT = 20_000;
const KEEP_MS = 30 * 60_000;
const MAX_KEPT = 200;
const ACTION_MS = 120_000;
const problem = (message: string) => ({ errors: [{ path: 'plugin:ki', message }] });

interface Draft { suggestions: Suggestion[]; dropped: number; at: number }

export async function suggest(ask: Ask, form: CanonicalForm, values: RuntimeValues, text: string, patient: KnownPatient, today: string): Promise<{ suggestions: Suggestion[]; dropped: number }> {
  const fields = askable(form, values);
  if (!fields.length) return { suggestions: [], dropped: 0 };
  const hidden = hide(text, patient);
  const content = await ask([
    { role: 'system', content: INSTRUCTIONS },
    { role: 'user', content: `Heute ist der ${today}.\n\nFelder:\n${describe(fields)}\n\nText:\n"""\n${hidden.text}\n"""` },
  ]);
  return check(form, values, fields, answersOf(content), hidden.text, hidden.restore);
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'ki', version: '1.0.0', apiVersion: '1.0', name: msg('KI-Ausfüllhilfe'),
    description: msg('Schlägt aus einem Freitext Werte für das offene Formular vor.'),
    extensionPoints: ['settings', 'ui'], permissions: ['network:request', 'patient:read'],
  },
  activate(context: PluginActivationContext) {
    const getSettings = () => context.getSettings() as KiSettings;
    const ask = createAsk(getSettings);
    // Only in memory, only for the person who asked, and not for long: these are treatment data.
    const drafts = new Map<string, Draft>();
    const running = new Set<string>();
    const keyOf = (action: PluginActionContext) => JSON.stringify([action.sessionId, action.userId]);
    const draftOf = (action: PluginActionContext) => {
      const now = Date.now();
      for (const [key, draft] of drafts) if (now - draft.at > KEEP_MS || drafts.size > MAX_KEPT) drafts.delete(key);
      return drafts.get(keyOf(action));
    };
    const formOf = (action: PluginActionContext) => action.form as unknown as CanonicalForm;
    const valuesOf = (action: PluginActionContext) => (action.data || {}) as RuntimeValues;

    const take = (action: PluginActionContext, chosen: (suggestion: Suggestion) => boolean) => {
      const draft = draftOf(action);
      const taken = draft?.suggestions.filter(chosen) || [];
      if (!draft || !taken.length) return problem(t('Dieser Vorschlag ist nicht mehr da. Bitte den Text noch einmal auswerten.'));
      draft.suggestions = draft.suggestions.filter((entry) => !taken.includes(entry));
      return {
        formValues: Object.fromEntries(taken.map((entry) => [entry.fieldId, entry.value])) as JsonObject,
        message: taken.length === 1 ? t('„{label}“ übernommen. Bitte im Formular prüfen.', { label: taken[0].label }) : t('{count} Felder übernommen. Bitte im Formular prüfen.', { count: taken.length }),
      };
    };

    function render(action: PluginActionContext): PluginView {
      const missing = problemOf(getSettings());
      if (missing) return { blocks: [{ type: 'text', tone: 'warning', text: t('Die Ausfüllhilfe ist noch nicht eingerichtet: {missing}', { missing }) }] };
      const draft = draftOf(action);
      const values = valuesOf(action);
      const fields = new Map(draft ? collectRuntimeFields(formOf(action)).map((field) => [field.id, field]) : []);
      const free = draft?.suggestions.filter((entry) => isEmpty(values[entry.fieldId])) || [];
      return { blocks: [
        ...(draft?.suggestions.length ? [{
          type: 'table' as const, title: t('Vorschläge'), columns: [t('Feld'), t('Steht jetzt da'), t('Vorschlag'), t('Textstelle')],
          rows: draft.suggestions.map((entry) => {
            const field = fields.get(entry.fieldId);
            const now = field && !isEmpty(values[entry.fieldId]) ? formatRuntimeValue(field, values[entry.fieldId]) : '';
            return {
              cells: [[entry.section, entry.label].filter(Boolean).join(' / '), now || '–', { text: entry.shown, tone: now ? 'warning' as const : 'good' as const }, `„${entry.quote}“`],
              buttons: [{ actionId: 'ki.take', label: now ? t('Ersetzen') : t('Übernehmen'), input: { fieldId: entry.fieldId }, ...(now ? { confirm: t('„{label}“ überschreiben? Bisher: {now}', { label: entry.label, now }) } : {}) }],
            };
          }),
        }, {
          type: 'buttons' as const, buttons: [
            ...(free.length > 1 ? [{ actionId: 'ki.take-free', label: t('Alle {count} in leere Felder übernehmen', { count: free.length }), primary: true }] : []),
            { actionId: 'ki.discard', label: t('Vorschläge verwerfen') },
          ],
        }] : []),
        ...(draft?.dropped ? [{ type: 'text' as const, text: t('{value} verworfen, weil er nicht im Text steht oder nicht ins Feld passt.', { value: draft.dropped === 1 ? t('Ein weiterer Vorschlag wurde') : t('{dropped} weitere Vorschläge wurden', { dropped: draft.dropped }) }) }] : []),
        {
          type: 'form', submit: { actionId: 'ki.suggest', label: t('Text auswerten'), primary: true },
          fields: [{ name: 'text', label: t('Text (Diktat, Brief, Befund)'), type: 'textarea', required: true, description: t('Geht an den eingerichteten KI-Dienst. Name, Geburtsdatum und Nummer dieses Patienten werden vorher ersetzt; andere Namen im Text bitte selbst entfernen. KI macht Fehler: jeden Vorschlag prüfen.') }],
        },
      ] };
    }

    context.registerView({
      key: 'ki-ausfuellhilfe', viewId: 'ki.view', label: msg('KI-Ausfüllhilfe'), slot: 'session', render,
      actions: {
        'ki.suggest': {
          timeoutMs: ACTION_MS,
          run: async (action) => {
            const text = typeof action.input?.text === 'string' ? action.input.text.trim() : '';
            if (!text) return problem(t('Bitte einen Text eingeben.'));
            if (text.length > MAX_TEXT) return problem(t('Der Text ist zu lang ({count} Zeichen, höchstens {MAX_TEXT}).', { count: text.length.toLocaleString(currentLocale()), MAX_TEXT: MAX_TEXT.toLocaleString('de-DE') }));
            const user = action.userId || '';
            if (running.has(user)) return problem(t('Es läuft schon eine Auswertung. Bitte kurz warten.'));
            running.add(user);
            try {
              const result = await suggest(ask, formOf(action), valuesOf(action), text, (action.metadata?.patient || {}) as KnownPatient, new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()));
              drafts.delete(keyOf(action));
              drafts.set(keyOf(action), { ...result, at: Date.now() });
              return { message: result.suggestions.length ? t('{value}. Bitte prüfen und übernehmen.', { value: result.suggestions.length === 1 ? t('Ein Vorschlag') : t('{count} Vorschläge', { count: result.suggestions.length }) }) : t('Im Text steht nichts Neues für dieses Formular.') };
            } catch (error) { return problem((error as Error).message); } finally { running.delete(user); }
          },
        },
        'ki.take': (action) => take(action, (entry) => entry.fieldId === action.input?.fieldId),
        'ki.take-free': (action) => take(action, (entry) => isEmpty(valuesOf(action)[entry.fieldId])),
        'ki.discard': (action) => { drafts.delete(keyOf(action)); return { message: t('Vorschläge verworfen.') }; },
      },
    });
    context.registerSettingsPanel({
      key: 'ki-settings', panelId: 'formbuilder.ki.settings', label: msg('KI-Ausfüllhilfe'), scope: 'global', secretKeys: ['apiKey'], actionId: 'ki.check', actionLabel: msg('Verbindung prüfen'),
      propertySchema: { type: 'object', properties: {
        baseUrl: { type: 'string', format: 'uri', title: msg('Adresse des KI-Dienstes'), description: msg('OpenAI-kompatibel, ohne „/chat/completions“. Ollama im eigenen Netz: http://ollama:11434/v1') },
        model: { type: 'string', title: msg('Modell') },
        apiKey: { type: 'string', format: 'password', boundTo: 'baseUrl', title: msg('Schlüssel'), description: msg('Ein Dienst im eigenen Netz braucht meist keinen. Gilt nur für diese Adresse, ebenso die Bestätigung unten.') },
        approved: { type: 'boolean', boundTo: 'baseUrl', title: msg('Dieser Dienst darf Behandlungsdaten verarbeiten (Auftragsverarbeitung und Schweigepflicht sind geklärt)'), default: false },
      } },
    });
    context.registerAction('ki.check', async () => {
      try {
        await ask([{ role: 'system', content: 'Antworte nur mit dem JSON {"fields":[]}.' }, { role: 'user', content: t('Verbindungstest') }]).then(answersOf);
        return { message: t('Der KI-Dienst antwortet im richtigen Format.') };
      } catch (error) { return problem((error as Error).message); }
    }, { timeoutMs: ACTION_MS });
  },
};
export default plugin;
