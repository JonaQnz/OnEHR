import type { FormBuilderPlugin, JsonObject, PluginActionContext, PluginActivationContext, PluginHookContext, PluginView } from 'plugin-api';
import { Outbox, type Channel, type Message } from './outbox';
import { checkWebhookUrl, sendMail, sendWebhook, type MailTarget } from './senders';

export { Outbox, PermanentError, RETRY_PAUSES_MS } from './outbox';
export { signature, webhookBody } from './senders';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const EVENTS = { submitted: 'document.submitted', saved: 'document.saved', test: 'test' } as const;
const EVENT_LABEL: Record<string, string> = { [EVENTS.submitted]: 'Ein Dokument wurde abgesendet', [EVENTS.saved]: 'Ein Dokument wurde zwischengespeichert', [EVENTS.test]: 'Testnachricht' };

export interface OutboxSettings {
  webhookUrl?: string; webhookSecret?: string; webhookOnSubmit?: boolean; webhookOnSave?: boolean; webhookIncludeValues?: boolean;
  mailTo?: string; mailOnSubmit?: boolean; mailOnSave?: boolean;
  smtpHost?: string; smtpPort?: string; smtpSecure?: boolean; smtpUser?: string; smtpPassword?: string; mailFrom?: string;
  appUrl?: string;
}

export function mailTarget(settings: OutboxSettings): MailTarget {
  const port = Number(text(settings.smtpPort)) || (settings.smtpSecure ? 465 : 587);
  return {
    host: text(settings.smtpHost), port, secure: settings.smtpSecure === true,
    user: text(settings.smtpUser) || undefined, password: typeof settings.smtpPassword === 'string' ? settings.smtpPassword : undefined,
    from: text(settings.mailFrom), to: text(settings.mailTo).split(/[,;\s]+/).filter(Boolean),
  };
}

const wants = (settings: OutboxSettings, channel: Channel, event: string) => {
  if (channel === 'webhook') return Boolean(text(settings.webhookUrl)) && (event === EVENTS.submitted ? settings.webhookOnSubmit !== false : settings.webhookOnSave === true);
  return Boolean(text(settings.mailTo)) && (event === EVENTS.submitted ? settings.mailOnSubmit !== false : settings.mailOnSave === true);
};

/** What leaves the server. Clinical values only to a webhook, and only when switched on. */
export function eventPayload(event: string, hook: PluginHookContext, settings: OutboxSettings, channel: Channel): JsonObject {
  const form = hook.form || {};
  const metadata = hook.metadata || {};
  return {
    form: { id: hook.formId || text(form.id), name: text(form.name), version: text(form.version) },
    session: { id: hook.sessionId || '', status: text(metadata.status) },
    patient: { id: hook.patientId || '' },
    ...(text(metadata.providerReference) ? { reference: text(metadata.providerReference) } : {}),
    ...(channel === 'webhook' && settings.webhookIncludeValues === true && hook.data ? { values: hook.data } : {}),
  };
}

const germanTime = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });

export function mailText(message: Message, settings: OutboxSettings): { subject: string; text: string } {
  const payload = message.payload as { form?: { name?: string; version?: string }; session?: { id?: string }; patient?: { id?: string }; reference?: string };
  const label = EVENT_LABEL[message.event] || message.event;
  const appUrl = text(settings.appUrl).replace(/\/+$/, '');
  const lines = [
    `${label}.`, '',
    ...(payload.form?.name ? [`Formular: ${payload.form.name}${payload.form.version ? ` (Version ${payload.form.version})` : ''}`] : []),
    `Zeitpunkt: ${germanTime(message.createdAt)}`,
    ...(payload.patient?.id ? [`Patient (onEHR-ID): ${payload.patient.id}`] : []),
    ...(payload.session?.id ? [`Sitzung: ${payload.session.id}`] : []),
    ...(payload.reference ? [`Gespeichert als: ${payload.reference}`] : []),
    ...(appUrl && payload.patient?.id ? ['', `Öffnen: ${appUrl}/patients/${encodeURIComponent(payload.patient.id)}`] : []),
    '', 'Diese Nachricht enthält absichtlich keine medizinischen Inhalte.',
  ];
  return { subject: `onEHR: ${label}${payload.form?.name ? ` – ${payload.form.name}` : ''}`, text: lines.join('\n') };
}

export function createSender(getSettings: () => OutboxSettings) {
  return async (message: Message) => {
    const settings = getSettings();
    if (message.channel === 'webhook') return sendWebhook({ url: text(settings.webhookUrl), secret: settings.webhookSecret || undefined }, message);
    const mail = mailText(message, settings);
    return sendMail(mailTarget(settings), mail.subject, mail.text);
  };
}

// Shorter than the time onEHR gives an action, so that the person reads what is slow instead of a general error.
const TEST_TIMEOUT_MS = 8_000;
export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`Das Ziel hat nicht innerhalb von ${ms / 1000} Sekunden geantwortet. Bitte Adresse, Port und Verschlüsselung prüfen.`)), ms); });
  try { return await Promise.race([work, limit]); } finally { clearTimeout(timer); }
}

function summary(status: { pending: Message[]; recent: Message[] }): string {
  const failed = status.recent.filter((message) => message.state === 'failed');
  const parts = [`Im Ausgang ${status.pending.length === 1 ? 'wartet eine Nachricht' : `warten ${status.pending.length || 'keine'} Nachrichten`}.`];
  const waiting = status.pending.find((message) => message.lastError);
  if (waiting) parts.push(`Letzter Fehler: ${waiting.lastError}`);
  if (failed.length) parts.push(`${failed.length} der letzten Nachrichten wurden aufgegeben, zuletzt: ${failed[0].lastError}`);
  return parts.join(' ');
}

const CHANNEL: Record<Channel, string> = { webhook: 'Webhook', email: 'E-Mail' };
const EVENT_SHORT: Record<string, string> = { [EVENTS.submitted]: 'Abgesendet', [EVENTS.saved]: 'Zwischengespeichert', [EVENTS.test]: 'Test' };
const SHOWN = 25;

/** The status page: what waits, what arrived, what was given up. */
export function outboxView({ pending, recent }: { pending: Message[]; recent: Message[] }, settings: OutboxSettings): PluginView {
  const failed = recent.filter((message) => message.state === 'failed');
  const cells = (message: Message) => [germanTime(message.createdAt), CHANNEL[message.channel], EVENT_SHORT[message.event] || message.event, text((message.payload.form as JsonObject | undefined)?.name) || '–'];
  const idle = !text(settings.webhookUrl) && !text(settings.mailTo);
  return { blocks: [
    ...(idle ? [{ type: 'text' as const, tone: 'warning' as const, text: 'Es ist noch kein Ziel eingetragen. Unter „Einstellungen“ eine Webhook-Adresse oder einen E-Mail-Empfänger angeben und speichern.' }] : []),
    { type: 'stats', items: [
      { label: 'Warten', value: pending.length, tone: pending.some((message) => message.lastError) ? 'warning' : 'neutral' },
      { label: 'Zuletzt zugestellt', value: recent.length - failed.length, tone: 'good' },
      { label: 'Aufgegeben', value: failed.length, tone: failed.length ? 'bad' : 'neutral' },
    ] },
    ...(pending.length ? [{
      type: 'table' as const, title: pending.length > SHOWN ? `Im Ausgang (die ersten ${SHOWN})` : 'Im Ausgang', columns: ['Zeit', 'Weg', 'Ereignis', 'Formular', 'Nächster Versuch', 'Letzter Fehler'],
      rows: pending.slice(0, SHOWN).map((message) => ({
        cells: [...cells(message), germanTime(message.nextAttemptAt), message.lastError || '–'],
        buttons: [{ actionId: 'outbox.discard', label: 'Verwerfen', input: { id: message.id }, confirm: 'Diese Nachricht nicht mehr senden?' }],
      })),
    }, { type: 'buttons' as const, buttons: [{ actionId: 'outbox.send-now', label: 'Alle jetzt senden' }] }] : []),
    {
      type: 'table', title: 'Letzte Nachrichten', columns: ['Zeit', 'Weg', 'Ereignis', 'Formular', 'Ergebnis', 'Fehler'], empty: 'Noch nichts gesendet.',
      rows: recent.slice(0, SHOWN).map((message) => ({
        cells: [...cells(message), message.state === 'delivered' ? { text: 'Zugestellt', tone: 'good' } : { text: 'Aufgegeben', tone: 'bad' }, message.lastError || '–'],
        buttons: message.state === 'failed' ? [{ actionId: 'outbox.retry', label: 'Erneut senden', input: { id: message.id } }] : [],
      })),
    },
    ...(failed.length && settings.webhookIncludeValues === true ? [{ type: 'text' as const, text: 'Aufgegebene Nachrichten gehen ohne Formularwerte erneut raus: Die Werte werden nur aufbewahrt, solange eine Nachricht wartet.' }] : []),
  ] };
}

let outbox: Outbox | undefined;

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'outbox',
    version: '1.0.0',
    apiVersion: '1.0',
    name: 'Webhook und E-Mail',
    description: 'Gibt Ereignisse wie „Dokument abgesendet“ per Webhook an andere Systeme oder als Hinweis per E-Mail weiter. Was nicht sofort ankommt, wird später erneut versucht.',
    extensionPoints: ['settings', 'lifecycle', 'ui'],
    permissions: ['network:request'],
  },
  activate(context: PluginActivationContext) {
    const getSettings = () => context.getSettings() as OutboxSettings;
    outbox = new Outbox(context.storage, createSender(getSettings));
    const box = outbox;
    box.start();

    const enqueue = (event: string) => async (hook: PluginHookContext) => {
      const settings = getSettings();
      for (const channel of ['webhook', 'email'] as const) {
        if (wants(settings, channel, event)) await box.add(channel, event, eventPayload(event, hook, settings, channel));
      }
    };
    context.registerHook('afterSubmit', enqueue(EVENTS.submitted));
    context.registerHook('afterSave', enqueue(EVENTS.saved));

    context.registerSettingsPanel({
      key: 'outbox-settings',
      panelId: 'formbuilder.outbox.settings',
      label: 'Webhook und E-Mail',
      scope: 'global',
      secretKeys: ['webhookSecret', 'smtpPassword'],
      actionId: 'outbox.test',
      actionLabel: 'Testnachricht senden',
      propertySchema: {
        type: 'object',
        properties: {
          webhookUrl: { group: 'Webhook', type: 'string', format: 'uri', title: 'Webhook-Adresse', description: 'Bekommt jedes Ereignis als JSON per POST. Leer: kein Webhook.' },
          webhookSecret: { group: 'Webhook', type: 'string', format: 'password', title: 'Signatur-Schlüssel', description: 'Damit signiert onEHR jede Nachricht (Kopfzeile X-OnEHR-Signature, HMAC-SHA256 über „Zeitstempel.Inhalt“).' },
          webhookOnSubmit: { group: 'Webhook', type: 'boolean', title: 'Beim Absenden', default: true },
          webhookOnSave: { group: 'Webhook', type: 'boolean', title: 'Beim Zwischenspeichern', default: false },
          webhookIncludeValues: { group: 'Webhook', type: 'boolean', title: 'Formularwerte mitsenden', default: false },
          mailTo: { group: 'E-Mail', type: 'string', title: 'Empfänger', description: 'Eine oder mehrere Adressen, mit Komma getrennt. Die E-Mail nennt nur Formular, Zeitpunkt und IDs, keine medizinischen Inhalte.' },
          mailOnSubmit: { group: 'E-Mail', type: 'boolean', title: 'Beim Absenden', default: true },
          mailOnSave: { group: 'E-Mail', type: 'boolean', title: 'Beim Zwischenspeichern', default: false },
          mailFrom: { group: 'E-Mail', type: 'string', format: 'email', title: 'Absenderadresse' },
          smtpHost: { group: 'SMTP-Server', type: 'string', title: 'Server' },
          smtpPort: { group: 'SMTP-Server', type: 'string', title: 'Port', description: 'Leer: 587 (STARTTLS) oder 465 mit „Direkt verschlüsselt“.' },
          smtpSecure: { group: 'SMTP-Server', type: 'boolean', title: 'Direkt verschlüsselt (Port 465)', default: false },
          smtpUser: { group: 'SMTP-Server', type: 'string', title: 'Benutzer' },
          smtpPassword: { group: 'SMTP-Server', type: 'string', format: 'password', boundTo: 'smtpHost', title: 'Passwort' },
          appUrl: { group: 'E-Mail', type: 'string', format: 'uri', title: 'Adresse von onEHR', description: 'Für den Link in E-Mails, z. B. https://onehr.example.de. Leer: ohne Link.' },
        },
      },
    });

    const idOf = (action: PluginActionContext) => text(action.input?.id);
    context.registerView({
      key: 'outbox-status', viewId: 'outbox.status', label: 'Ausgang', slot: 'plugin',
      render: async () => outboxView(await box.status(), getSettings()),
      actions: {
        'outbox.send-now': async () => { const count = await box.sendNow(); const { pending } = await box.status(); return { message: pending.length ? `${pending.length} von ${count} Nachrichten warten weiter.` : 'Alle Nachrichten sind raus.' }; },
        'outbox.retry': async (action) => ({ message: await box.retry(idOf(action)) ? 'Die Nachricht ist wieder im Ausgang.' : 'Diese Nachricht gibt es nicht mehr.' }),
        'outbox.discard': async (action) => ({ message: await box.discard(idOf(action)) ? 'Verworfen.' : 'Diese Nachricht wartet nicht mehr.' }),
      },
    });

    context.registerAction('outbox.test', async (action) => {
      if (action.principal && !action.principal.permissions.includes('plugin.configure')) return { errors: [{ path: 'plugin:outbox', message: 'Nur wer Plugins einrichten darf, kann Testnachrichten senden.' }] };
      const settings = getSettings();
      const send = createSender(getSettings);
      const results: string[] = [];
      const channels = (['webhook', 'email'] as const).filter((channel) => (channel === 'webhook' ? text(settings.webhookUrl) : text(settings.mailTo)));
      if (!channels.length) return { message: 'Es ist weder eine Webhook-Adresse noch ein E-Mail-Empfänger eingetragen.' };
      for (const channel of channels) {
        if (channel === 'webhook') { try { checkWebhookUrl(text(settings.webhookUrl)); } catch (error) { results.push(`Webhook: ${(error as Error).message}`); continue; } }
        const now = new Date().toISOString();
        const message: Message = {
          id: `test-${Date.now()}`, channel, event: EVENTS.test, createdAt: now, attempts: 0, nextAttemptAt: now, state: 'pending',
          payload: { form: { id: '', name: 'Testnachricht', version: '' }, session: { id: '', status: '' }, patient: { id: '' } },
        };
        try { await within(TEST_TIMEOUT_MS, send(message)); results.push(`${channel === 'webhook' ? 'Webhook' : 'E-Mail'}: zugestellt.`); } catch (error) { results.push(`${channel === 'webhook' ? 'Webhook' : 'E-Mail'}: ${(error as Error).message}`); }
      }
      return { message: `${results.join(' ')} ${summary(await box.status())}` };
    });
  },
  deactivate() { outbox?.stop(); outbox = undefined; },
};

export default plugin;
