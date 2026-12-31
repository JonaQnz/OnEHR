import { currentLocale, msg, t } from 'plugin-api';
import type { FormBuilderPlugin, PluginActivationContext, PluginView, PluginViewCell } from 'plugin-api';
import { MessageError, parse, patientOf } from './hl7';
import { Inbox, keyOf, type Entry, type Outcome, type Rules } from './inbox';
import { listen, senders } from './mllp';

export { acknowledge, decode, MessageError, parse, patientOf } from './hl7';
export { Inbox } from './inbox';
export { frame, listen, senders } from './mllp';

export interface KisSettings { enabled?: boolean; port?: string; allowedSenders?: string; idType?: string; namespace?: string; createPatients?: boolean; charset?: string }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const DEFAULT_PORT = 2575;
const CHECK_MS = 3_000;
const RETRY_MS = 60_000;

type ListenerState = { state: 'off' } | { state: 'on'; port: number } | { state: 'error'; text: string };

/** Keeps the listener as the settings say; they can change at any time. */
export class Gate {
  state: ListenerState = { state: 'off' };
  readonly refused = new Map<string, string>();
  private applied = '';
  private server?: { port: number; close(): Promise<void> };
  private line: Promise<void> = Promise.resolve();
  private stopped = false;
  constructor(private readonly inbox: Inbox, private readonly settings: () => KisSettings) {}

  update(): Promise<void> { return this.line = this.line.then(() => this.apply()).catch(() => undefined); }
  private async apply(): Promise<void> {
    if (this.stopped) return;
    const { enabled, port: portText, allowedSenders } = this.settings();
    const wanted = JSON.stringify([enabled === true, text(portText), text(allowedSenders)]);
    if (wanted === this.applied && this.state.state !== 'error') return;
    this.applied = wanted;
    await this.server?.close(); this.server = undefined;
    if (enabled !== true) { this.state = { state: 'off' }; return; }
    const port = Number(text(portText) || DEFAULT_PORT);
    const { list, count, invalid } = senders(text(allowedSenders));
    const problem = !(Number.isInteger(port) && port >= 1 && port <= 65535) ? t('Der Port muss eine Zahl zwischen 1 und 65535 sein.')
      : invalid.length ? t('Keine gültige Adresse: {invalid}.', { invalid: invalid.join(', ') })
        : !count ? t('Es ist kein Absender eingetragen. Ohne Absender nimmt onEHR nichts an.') : '';
    if (problem) { this.state = { state: 'error', text: problem }; return; }
    try {
      this.server = await listen({
        port, allowed: list, handle: (message, sender) => this.inbox.receive(message, sender),
        refused: (sender) => { this.refused.delete(sender); this.refused.set(sender, new Date().toISOString()); if (this.refused.size > 5) this.refused.delete(this.refused.keys().next().value!); },
      });
      this.state = { state: 'on', port: this.server.port };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      this.state = { state: 'error', text: code === 'EADDRINUSE' ? t('Port {port} ist schon belegt.', { port }) : code === 'EACCES' ? t('Port {port} darf onEHR nicht öffnen. Bitte einen ab 1024 wählen.', { port }) : t('Der Empfang konnte nicht starten ({code}).', { code: code || t('unbekannter Fehler') }) };
    }
  }
  async stop(): Promise<void> { this.stopped = true; await this.line; await this.server?.close(); this.server = undefined; }
}

const OUTCOMES: Record<Outcome, { text: string; tone?: 'good' | 'warning' | 'bad' }> = {
  created: { text: msg('Angelegt'), tone: 'good' }, updated: { text: msg('Aktualisiert'), tone: 'good' }, unchanged: { text: msg('Schon aktuell') }, ignored: { text: msg('Übergangen') },
  waiting: { text: msg('Wartet'), tone: 'warning' }, manual: { text: msg('Von Hand prüfen'), tone: 'warning' }, error: { text: msg('Abgelehnt'), tone: 'bad' },
};
const outcomeCell = (outcome: Outcome): PluginViewCell => { const { text, tone } = OUTCOMES[outcome]; return tone ? { text: t(text), tone } : t(text); };
const time = (iso: string) => new Date(iso).toLocaleString(currentLocale(), { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const GENDER: Record<string, string> = { male: msg('männlich'), female: msg('weiblich'), other: msg('divers'), unknown: msg('unbekannt') };

export async function kisView(inbox: Inbox, gate: Pick<Gate, 'state' | 'refused'>): Promise<PluginView> {
  const { waiting, manual } = await inbox.status();
  const { state } = gate;
  return { blocks: [
    ...(state.state === 'error' ? [{ type: 'text' as const, tone: 'bad' as const, text: t('Empfang nicht möglich: {text}', { text: state.text }) }] : []),
    { type: 'stats', items: [
      { label: t('Empfang'), value: state.state === 'on' ? t('Läuft auf Port {port}', { port: state.port }) : state.state === 'off' ? t('Ausgeschaltet') : t('Gestört'), tone: state.state === 'on' ? 'good' : state.state === 'off' ? 'neutral' : 'bad' },
      { label: t('Seit dem Start empfangen'), value: inbox.received },
      { label: t('Warten auf EHRbase'), value: waiting.length, tone: waiting.length ? 'warning' : 'neutral' },
      { label: t('Von Hand zu prüfen'), value: manual.length, tone: manual.length ? 'warning' : 'neutral' },
    ] },
    ...(gate.refused.size ? [{ type: 'text' as const, tone: 'warning' as const, text: t('Abgewiesen, weil nicht als Absender eingetragen: {value}.', { value: [...gate.refused].map(([sender, at]) => `${sender} (${time(at)})`).join(', ') }) }] : []),
    ...(waiting.length ? [
      { type: 'text' as const, tone: 'warning' as const, text: t('{value} noch nicht gespeichert werden. onEHR versucht es jede Minute erneut.', { value: waiting.length === 1 ? t('Ein Patient konnte') : t('{count} Patienten konnten', { count: waiting.length }) }) },
      { type: 'buttons' as const, buttons: [{ actionId: 'kis.retry', label: t('Jetzt erneut versuchen') }] },
      {
        type: 'table' as const, title: t('Wartet auf das Speichern'), columns: [t('Seit'), 'Patient', 'Name', t('Letzter Fehler')],
        rows: waiting.slice(0, 50).map(({ input, since, lastError }) => ({
          cells: [time(since), input.patientId, [input.lastName, input.firstName].filter(Boolean).join(', '), lastError],
          buttons: [{ actionId: 'kis.discard', label: t('Verwerfen'), input: { key: keyOf(input) }, confirm: t('Patient {patientId} nicht mehr nachholen? Was das KIS zuletzt zu ihm geschickt hat, geht hier verloren.', { patientId: input.patientId }) }],
        })),
      },
    ] : []),
    ...(manual.length ? [{
      type: 'table' as const, title: t('Von Hand zu prüfen'), columns: [t('Zeit'), t('Ereignis'), 'Patient', t('Was zu tun ist')],
      rows: manual.slice(0, 50).map((entry) => ({ cells: [time(entry.at), entry.event, entry.patientId, entry.text], buttons: [{ actionId: 'kis.done', label: t('Erledigt'), input: { id: entry.id }, confirm: t('Diesen Hinweis entfernen?') }] })),
    }] : []),
    {
      type: 'table', title: t('Letzte Nachrichten'), columns: [t('Zeit'), t('Absender'), t('Ereignis'), 'Patient', t('Ergebnis'), t('Hinweis')], empty: t('Seit dem Start ist nichts angekommen.'),
      rows: inbox.recent.slice(0, 25).map((entry: Entry) => ({ cells: [time(entry.at), entry.sender, entry.event, entry.patientId || '–', outcomeCell(entry.outcome), entry.text || '–'] })),
    },
    {
      type: 'form', title: t('Nachricht einfügen'), submit: { actionId: 'kis.paste', label: t('Ausführen') },
      fields: [
        { name: 'message', label: t('HL7-Nachricht'), type: 'textarea', required: true, description: t('Beginnt mit MSH.') },
        { name: 'save', label: t('Patienten wirklich speichern (sonst wird nur geprüft)'), type: 'checkbox', value: false },
      ],
    },
  ] };
}

let running: { gate: Gate; timers: ReturnType<typeof setInterval>[] } | undefined;

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'kis', version: '1.0.0', apiVersion: '1.0', name: msg('KIS-Anbindung (HL7 ADT)'),
    description: msg('Nimmt Aufnahmen und Stammdaten aus dem KIS als HL7-v2-Nachrichten an und pflegt damit die Patientenliste.'),
    extensionPoints: ['settings', 'ui'], permissions: ['patient:read', 'patient:write'],
  },
  activate(context: PluginActivationContext) {
    const settings = () => context.getSettings() as KisSettings;
    const rules = (): Rules => {
      const { idType, namespace, createPatients, charset } = settings();
      return { idType: text(idType) || 'PI', ...(text(namespace) ? { namespace: text(namespace) } : {}), createPatients: createPatients !== false, charset: charset === 'utf-8' ? 'utf-8' : 'latin1' };
    };
    const inbox = new Inbox(context.patients, context.storage, rules);
    const gate = new Gate(inbox, settings);
    void gate.update();
    const timers = [setInterval(() => void gate.update(), CHECK_MS), setInterval(() => void inbox.retry().catch(() => undefined), RETRY_MS)];
    timers.forEach((timer) => timer.unref());
    running = { gate, timers };

    context.registerView({
      key: 'kis-inbox', viewId: 'kis.inbox', label: msg('Eingang'), slot: 'plugin',
      render: async () => { await gate.update(); return kisView(inbox, gate); },
      actions: {
        'kis.retry': async () => { const saved = await inbox.retry(); return { message: saved ? `${saved} nachgeholt.` : t('Es geht noch nicht.') }; },
        'kis.discard': async (action) => ({ message: await inbox.discard(text(action.input?.key)) ? t('Verworfen.') : t('Dieser Patient wartet nicht mehr.') }),
        'kis.done': async (action) => { await inbox.done(text(action.input?.id)); return { message: t('Hinweis entfernt.') }; },
        'kis.paste': async (action) => {
          const problem = (message: string) => ({ errors: [{ path: 'plugin:kis', message }] });
          const pasted = text(action.input?.message);
          try {
            const message = parse(pasted);
            if (action.input?.save !== true) {
              const { patientId, firstName, lastName, birthDate, gender } = patientOf(message, rules());
              return { message: t('Lesbar ({type} {event}): {lastName}, {firstName}, geboren {reverse}, {GENDER}, Nummer {patientId}. Es wurde nichts gespeichert.', { type: message.type, event: message.event, lastName, firstName: firstName || t('ohne Vornamen'), reverse: birthDate?.split('-').reverse().join('.') || t('unbekannt'), GENDER: t(GENDER[gender || 'unknown']), patientId }) };
            }
            // Pasted text has already been decoded, whatever its header says.
            const header = pasted.split(/[\r\n]/, 1)[0].split(message.separators.field);
            while (header.length < 18) header.push('');
            header[17] = 'UNICODE UTF-8';
            await inbox.receive(Buffer.from([header.join(message.separators.field), ...pasted.split(/\r\n|\r|\n/).slice(1)].join('\r'), 'utf8'), t('eingefügt'));
            const { outcome, text: hint } = inbox.recent[0];
            return outcome === 'error' ? problem(hint || t('Abgelehnt.')) : { message: t('Verarbeitet: {value}.', { value: t(OUTCOMES[outcome].text) }) };
          } catch (error) {
            if (error instanceof MessageError) return problem(error.message);
            throw error;
          }
        },
      },
    });
    context.registerSettingsPanel({
      key: 'kis-settings', panelId: 'formbuilder.kis.settings', label: msg('KIS-Anbindung'), scope: 'global',
      propertySchema: { type: 'object', properties: {
        enabled: { type: 'boolean', title: msg('Empfang einschalten'), default: false },
        port: { type: 'string', title: 'Port', default: String(DEFAULT_PORT), description: msg('MLLP überträgt unverschlüsselt. Nur im Kliniknetz oder über VPN erreichbar machen.') },
        allowedSenders: { type: 'string', format: 'textarea', title: msg('Erlaubte Absender'), description: msg('IP-Adressen oder Netze, je Zeile eine, z. B. 10.1.2.3 oder 10.1.2.0/24. Läuft onEHR in Docker, erscheint oft die Adresse des Docker-Netzes; abgewiesene Adressen stehen unter „Eingang“.') },
        idType: { type: 'string', title: msg('Art der Patientennummer'), default: 'PI', description: msg('Steht in PID-3 hinter der Nummer, meist PI. Versichertennummern (z. B. NI) nicht verwenden.') },
        namespace: { type: 'string', title: msg('Nummernkreis'), description: msg('Leer lassen für den Nummernkreis der EHRbase-Verbindung.') },
        createPatients: { type: 'boolean', title: msg('Unbekannte Patienten anlegen'), default: true },
        charset: { type: 'string', title: msg('Zeichensatz, wenn die Nachricht keinen nennt'), default: 'latin1', enum: ['latin1', 'utf-8'], enumLabels: [msg('ISO 8859-1 (üblich)'), 'UTF-8'] },
      } },
    });
  },
  async deactivate() { const old = running; running = undefined; old?.timers.forEach(clearInterval); await old?.gate.stop(); },
};
export default plugin;
