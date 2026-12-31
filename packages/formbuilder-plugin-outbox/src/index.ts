import { currentLocale, msg, t } from 'plugin-api';
import type { FormBuilderPlugin, JsonObject, PluginActionContext, PluginActivationContext, PluginHookContext, PluginView } from 'plugin-api';
import { Outbox, type Channel, type Message } from './outbox';
import { checkWebhookUrl, sendMail, sendWebhook, type MailTarget } from './senders';

export { Outbox, PermanentError, RETRY_PAUSES_MS } from './outbox';
export { signature, webhookBody } from './senders';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const EVENTS = { submitted: 'document.submitted', saved: 'document.saved', test: 'test' } as const;
const EVENT_LABEL: Record<string, string> = { [EVENTS.submitted]: msg('Ein Dokument wurde abgesendet'), [EVENTS.saved]: msg('Ein Dokument wurde zwischengespeichert'), [EVENTS.test]: msg('Testnachricht') };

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

const germanTime = (iso: string) => new Date(iso).toLocaleString(currentLocale(), { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });

export function mailText(message: Message, settings: OutboxSettings): { subject: string; text: string } {
  const payload = message.payload as { form?: { name?: string; version?: string }; session?: { id?: string }; patient?: { id?: string }; reference?: string };
  const label = t(EVENT_LABEL[message.event] || message.event);
  const appUrl = text(settings.appUrl).replace(/\/+$/, '');
  const lines = [
    `${label}.`, '',
    ...(payload.form?.name ? [t('Formular: {name}{value}', { name: payload.form.name, value: payload.form.version ? t(' (Version {version})', { version: payload.form.version }) : '' })] : []),
    t('Zeitpunkt: {germanTime}', { germanTime: germanTime(message.createdAt) }),
    ...(payload.patient?.id ? [t('Patient (onEHR-ID): {id}', { id: payload.patient.id })] : []),
    ...(payload.session?.id ? [t('Sitzung: {id}', { id: payload.session.id })] : []),
    ...(payload.reference ? [t('Gespeichert als: {reference}', { reference: payload.reference })] : []),
    ...(appUrl && payload.patient?.id ? ['', t('Öffnen: {appUrl}/patients/{encodeURIComponent}', { appUrl, encodeURIComponent: encodeURIComponent(payload.patient.id) })] : []),
    '', t('Diese Nachricht enthält absichtlich keine medizinischen Inhalte.'),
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
  const limit = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(t('Das Ziel hat nicht innerhalb von {ms} Sekunden geantwortet. Bitte Adresse, Port und Verschlüsselung prüfen.', { ms: ms / 1000 }))), ms); });
  try { return await Promise.race([work, limit]); } finally { clearTimeout(timer); }
}

function summary(status: { pending: Message[]; recent: Message[] }): string {
  const failed = status.recent.filter((message) => message.state === 'failed');
  const parts = [t('Im Ausgang {value}.', { value: status.pending.length === 1 ? t('wartet eine Nachricht') : t('warten {count} Nachrichten', { count: status.pending.length || t('keine') }) })];
  const waiting = status.pending.find((message) => message.lastError);
  if (waiting) parts.push(t('Letzter Fehler: {lastError}', { lastError: waiting.lastError }));
  if (failed.length) parts.push(t('{count} der letzten Nachrichten wurden aufgegeben, zuletzt: {lastError}', { count: failed.length, lastError: failed[0].lastError }));
  return parts.join(' ');
}

const CHANNEL: Record<Channel, string> = { webhook: 'Webhook', email: 'E-Mail' };
const EVENT_SHORT: Record<string, string> = { [EVENTS.submitted]: msg('Abgesendet'), [EVENTS.saved]: msg('Zwischengespeichert'), [EVENTS.test]: 'Test' };
const SHOWN = 25;

/** The status page: what waits, what arrived, what was given up. */
export function outboxView({ pending, recent }: { pending: Message[]; recent: Message[] }, settings: OutboxSettings): PluginView {
  const failed = recent.filter((message) => message.state === 'failed');
  const cells = (message: Message) => [germanTime(message.createdAt), CHANNEL[message.channel], t(EVENT_SHORT[message.event] || message.event), text((message.payload.form as JsonObject | undefined)?.name) || '–'];
  const idle = !text(settings.webhookUrl) && !text(settings.mailTo);
  return { blocks: [
    ...(idle ? [{ type: 'text' as const, tone: 'warning' as const, text: t('Es ist noch kein Ziel eingetragen. Unter „Einstellungen“ eine Webhook-Adresse oder einen E-Mail-Empfänger angeben und speichern.') }] : []),
    { type: 'stats', items: [
      { label: t('Warten'), value: pending.length, tone: pending.some((message) => message.lastError) ? 'warning' : 'neutral' },
      { label: t('Zuletzt zugestellt'), value: recent.length - failed.length, tone: 'good' },
      { label: t('Aufgegeben'), value: failed.length, tone: failed.length ? 'bad' : 'neutral' },
    ] },
    ...(pending.length ? [{
      type: 'table' as const, title: pending.length > SHOWN ? t('Im Ausgang (die ersten {SHOWN})', { SHOWN }) : t('Im Ausgang'), columns: [t('Zeit'), t('Weg'), t('Ereignis'), t('Formular'), t('Nächster Versuch'), t('Letzter Fehler')],
      rows: pending.slice(0, SHOWN).map((message) => ({
        cells: [...cells(message), germanTime(message.nextAttemptAt), message.lastError || '–'],
        buttons: [{ actionId: 'outbox.discard', label: t('Verwerfen'), input: { id: message.id }, confirm: t('Diese Nachricht nicht mehr senden?') }],
      })),
    }, { type: 'buttons' as const, buttons: [{ actionId: 'outbox.send-now', label: t('Alle jetzt senden') }] }] : []),
    {
      type: 'table', title: t('Letzte Nachrichten'), columns: [t('Zeit'), t('Weg'), t('Ereignis'), t('Formular'), t('Ergebnis'), t('Fehler')], empty: t('Noch nichts gesendet.'),
      rows: recent.slice(0, SHOWN).map((message) => ({
        cells: [...cells(message), message.state === 'delivered' ? { text: t('Zugestellt'), tone: 'good' } : { text: t('Aufgegeben'), tone: 'bad' }, message.lastError || '–'],
        buttons: message.state === 'failed' ? [{ actionId: 'outbox.retry', label: t('Erneut senden'), input: { id: message.id } }] : [],
      })),
    },
    ...(failed.length && settings.webhookIncludeValues === true ? [{ type: 'text' as const, text: t('Aufgegebene Nachrichten gehen ohne Formularwerte erneut raus: Die Werte werden nur aufbewahrt, solange eine Nachricht wartet.') }] : []),
  ] };
}

let outbox: Outbox | undefined;

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'outbox',
    version: '1.0.0',
    apiVersion: '1.0',
    name: msg('Webhook und E-Mail'),
    description: msg('Gibt Ereignisse wie „Dokument abgesendet“ per Webhook an andere Systeme oder als Hinweis per E-Mail weiter. Was nicht sofort ankommt, wird später erneut versucht.'),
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
      label: msg('Webhook und E-Mail'),
      scope: 'global',
      secretKeys: ['webhookSecret', 'smtpPassword'],
      actionId: 'outbox.test',
      actionLabel: msg('Testnachricht senden'),
      propertySchema: {
        type: 'object',
        properties: {
          webhookUrl: { group: 'Webhook', type: 'string', format: 'uri', title: msg('Webhook-Adresse'), description: msg('Bekommt jedes Ereignis als JSON per POST. Leer: kein Webhook.') },
          webhookSecret: { group: 'Webhook', type: 'string', format: 'password', title: msg('Signatur-Schlüssel'), description: msg('Damit signiert onEHR jede Nachricht (Kopfzeile X-OnEHR-Signature, HMAC-SHA256 über „Zeitstempel.Inhalt“).') },
          webhookOnSubmit: { group: 'Webhook', type: 'boolean', title: msg('Beim Absenden'), default: true },
          webhookOnSave: { group: 'Webhook', type: 'boolean', title: msg('Beim Zwischenspeichern'), default: false },
          webhookIncludeValues: { group: 'Webhook', type: 'boolean', title: msg('Formularwerte mitsenden'), default: false },
          mailTo: { group: 'E-Mail', type: 'string', title: msg('Empfänger'), description: msg('Eine oder mehrere Adressen, mit Komma getrennt. Die E-Mail nennt nur Formular, Zeitpunkt und IDs, keine medizinischen Inhalte.') },
          mailOnSubmit: { group: 'E-Mail', type: 'boolean', title: msg('Beim Absenden'), default: true },
          mailOnSave: { group: 'E-Mail', type: 'boolean', title: msg('Beim Zwischenspeichern'), default: false },
          mailFrom: { group: 'E-Mail', type: 'string', format: 'email', title: msg('Absenderadresse') },
          smtpHost: { group: msg('SMTP-Server'), type: 'string', title: 'Server' },
          smtpPort: { group: msg('SMTP-Server'), type: 'string', title: 'Port', description: msg('Leer: 587 (STARTTLS) oder 465 mit „Direkt verschlüsselt“.') },
          smtpSecure: { group: msg('SMTP-Server'), type: 'boolean', title: msg('Direkt verschlüsselt (Port 465)'), default: false },
          smtpUser: { group: msg('SMTP-Server'), type: 'string', title: msg('Benutzer') },
          smtpPassword: { group: msg('SMTP-Server'), type: 'string', format: 'password', boundTo: 'smtpHost', title: msg('Passwort') },
          appUrl: { group: 'E-Mail', type: 'string', format: 'uri', title: msg('Adresse von onEHR'), description: msg('Für den Link in E-Mails, z. B. https://onehr.example.de. Leer: ohne Link.') },
        },
      },
    });

    const idOf = (action: PluginActionContext) => text(action.input?.id);
    context.registerView({
      key: 'outbox-status', viewId: 'outbox.status', label: msg('Ausgang'), slot: 'plugin',
      render: async () => outboxView(await box.status(), getSettings()),
      actions: {
        'outbox.send-now': async () => { const count = await box.sendNow(); const { pending } = await box.status(); return { message: pending.length ? t('{count} von {count2} Nachrichten warten weiter.', { count: pending.length, count2: count }) : t('Alle Nachrichten sind raus.') }; },
        'outbox.retry': async (action) => ({ message: await box.retry(idOf(action)) ? t('Die Nachricht ist wieder im Ausgang.') : t('Diese Nachricht gibt es nicht mehr.') }),
        'outbox.discard': async (action) => ({ message: await box.discard(idOf(action)) ? t('Verworfen.') : t('Diese Nachricht wartet nicht mehr.') }),
      },
    });

    context.registerAction('outbox.test', async (action) => {
      if (action.principal && !action.principal.permissions.includes('plugin.configure')) return { errors: [{ path: 'plugin:outbox', message: t('Nur wer Plugins einrichten darf, kann Testnachrichten senden.') }] };
      const settings = getSettings();
      const send = createSender(getSettings);
      const results: string[] = [];
      const channels = (['webhook', 'email'] as const).filter((channel) => (channel === 'webhook' ? text(settings.webhookUrl) : text(settings.mailTo)));
      if (!channels.length) return { message: t('Es ist weder eine Webhook-Adresse noch ein E-Mail-Empfänger eingetragen.') };
      for (const channel of channels) {
        if (channel === 'webhook') { try { checkWebhookUrl(text(settings.webhookUrl)); } catch (error) { results.push(`Webhook: ${(error as Error).message}`); continue; } }
        const now = new Date().toISOString();
        const message: Message = {
          id: `test-${Date.now()}`, channel, event: EVENTS.test, createdAt: now, attempts: 0, nextAttemptAt: now, state: 'pending',
          payload: { form: { id: '', name: t('Testnachricht'), version: '' }, session: { id: '', status: '' }, patient: { id: '' } },
        };
        try { await within(TEST_TIMEOUT_MS, send(message)); results.push(t('{value}: zugestellt.', { value: channel === 'webhook' ? 'Webhook' : 'E-Mail' })); } catch (error) { results.push(`${channel === 'webhook' ? 'Webhook' : 'E-Mail'}: ${(error as Error).message}`); }
      }
      return { message: `${results.join(' ')} ${summary(await box.status())}` };
    });
  },
  deactivate() { outbox?.stop(); outbox = undefined; },
};

export default plugin;
