/**
 * Lets a patient fill in a form by link (e.g. a questionnaire before the
 * appointment). Only the SHA-256 of each code is stored; a code opens one
 * session, expires, and stops working once the form is sent or withdrawn.
 */
import { currentLocale, msg, t } from 'plugin-api';
import { createHash, randomBytes } from 'node:crypto';
import type { FormBuilderPlugin, GuestAccessGrant, JsonValue, PluginActionContext, PluginActionResult, PluginStorage, PluginView } from 'plugin-api';

export interface LinkRecord {
  sessionId: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  completedAt?: string;
  revokedAt?: string;
}
type Links = Record<string, LinkRecord>;
export type LinkState = 'open' | 'completed' | 'revoked' | 'expired';

export interface LinkSettings { validDays?: string; intro?: string; organisation?: string; appUrl?: string }

const KEY = 'links';
const KEEP_AFTER_END_MS = 30 * 24 * 3600e3;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export function validDays(settings: LinkSettings): number {
  const days = Number(text(settings.validDays) || 7);
  return Number.isFinite(days) ? Math.min(Math.max(Math.round(days), 1), 90) : 7;
}

export class PatientLinks {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly storage: PluginStorage, private readonly now = () => new Date()) {}

  private change<T>(update: (links: Links) => T): Promise<T> {
    const next = this.chain.then(async () => {
      const links = ((await this.storage.read(KEY)) || {}) as unknown as Links;
      const result = update(links);
      // Old entries are of no use once they ended a month ago.
      const limit = this.now().getTime() - KEEP_AFTER_END_MS;
      for (const [key, link] of Object.entries(links)) {
        const end = Date.parse(link.completedAt || link.revokedAt || link.expiresAt);
        if (end < limit) delete links[key];
      }
      await this.storage.write(KEY, links as unknown as JsonValue);
      return result;
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  async create(sessionId: string, createdBy: string, days: number): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const expiresAt = new Date(now.getTime() + days * 24 * 3600e3).toISOString();
    await this.change((links) => { links[hash(token)] = { sessionId, createdBy, createdAt: now.toISOString(), expiresAt }; });
    return { token, expiresAt };
  }

  /** The open link's session, or nothing. */
  async find(token: string): Promise<LinkRecord | undefined> {
    if (typeof token !== 'string' || token.length < 40 || token.length > 64) return undefined;
    const links = ((await this.storage.read(KEY)) || {}) as unknown as Links;
    const link = links[hash(token)];
    if (!link || link.completedAt || link.revokedAt || Date.parse(link.expiresAt) <= this.now().getTime()) return undefined;
    return link;
  }

  async complete(token: string): Promise<void> {
    await this.change((links) => {
      const link = links[hash(token)];
      if (!link || link.completedAt) return;
      const at = this.now().toISOString();
      link.completedAt = at;
      // What was sent stands: another link to the same form must not change it afterwards.
      for (const other of Object.values(links)) if (other !== link && other.sessionId === link.sessionId && !other.completedAt && !other.revokedAt) other.revokedAt = at;
    });
  }

  /** Withdraws every open link of a session; returns how many. */
  async revoke(sessionId: string): Promise<number> {
    return this.change((links) => {
      let count = 0;
      const now = this.now();
      for (const link of Object.values(links)) {
        if (link.sessionId === sessionId && !link.completedAt && !link.revokedAt && Date.parse(link.expiresAt) > now.getTime()) { link.revokedAt = now.toISOString(); count += 1; }
      }
      return count;
    });
  }

  /** Every link still on record, newest first, optionally of one session. */
  async list(sessionId?: string): Promise<(LinkRecord & { state: LinkState })[]> {
    const links = ((await this.storage.read(KEY)) || {}) as unknown as Links;
    const now = this.now().getTime();
    return Object.values(links).filter((link) => !sessionId || link.sessionId === sessionId)
      .map((link) => ({ ...link, state: (link.completedAt ? 'completed' : link.revokedAt ? 'revoked' : Date.parse(link.expiresAt) <= now ? 'expired' : 'open') as LinkState }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

const germanDate = (iso: string) => new Date(iso).toLocaleString(currentLocale(), { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });

const STATE = { open: { text: msg('Offen'), tone: 'warning' }, completed: { text: msg('Ausgefüllt'), tone: 'good' }, revoked: { text: msg('Widerrufen'), tone: 'neutral' }, expired: { text: msg('Abgelaufen'), tone: 'neutral' } } as const;

/** The panel next to an open form: where things stand, and the one thing to do next. */
export function sessionView(records: Awaited<ReturnType<PatientLinks['list']>>, status: string, days: number): PluginView {
  const open = records.filter((link) => link.state === 'open');
  const done = records.find((link) => link.state === 'completed');
  const closed = ['submitted', 'cancelled'].includes(status);
  const sentence = closed ? t('Das Formular ist abgeschlossen. Ein Link öffnet es nicht mehr.')
    : done ? t('Der Patient hat das Formular am {germanDate} abgesendet. Bitte prüfen und dann absenden.', { germanDate: germanDate(done.completedAt!) })
      : open.length ? t('Wartet auf den Patienten. {value} offen, gültig bis {germanDate}.', { value: open.length === 1 ? t('Ein Link ist') : t('{count} Links sind', { count: open.length }), germanDate: germanDate(open[0].expiresAt) })
        : t('Der Patient kann dieses Formular selbst ausfüllen, ohne Konto. Bitte vorher speichern, was schon eingetragen ist.');
  return { blocks: [
    { type: 'text', text: sentence, tone: done && !closed ? 'good' : 'neutral' },
    ...(records.length ? [{ type: 'table' as const, columns: [t('Erstellt'), t('Gültig bis'), t('Stand')], rows: records.slice(0, 5).map((link) => ({ cells: [germanDate(link.createdAt), germanDate(link.expiresAt), { ...STATE[link.state], text: t(STATE[link.state].text) }] })) }] : []),
    ...(closed ? [] : [{ type: 'form' as const, fields: [{ name: 'days', label: t('Gültig für Tage'), type: 'number' as const, value: days, required: true }], submit: { actionId: 'patientenlink.create', label: open.length ? t('Weiteren Link erstellen') : t('Patientenlink erstellen') } }]),
    ...(open.length ? [{ type: 'buttons' as const, buttons: [{ actionId: 'patientenlink.revoke', label: t('Offene Links widerrufen'), confirm: t('Der Patient kann das Formular dann nicht mehr öffnen. Widerrufen?') }] }] : []),
  ] };
}

/** The overview on the plugin's page. Counts only: it is seen by administrators, not by whoever treats the patient. */
export function overviewView(records: Awaited<ReturnType<PatientLinks['list']>>): PluginView {
  const count = (state: LinkState) => records.filter((link) => link.state === state).length;
  return { blocks: [
    { type: 'stats', items: [{ label: t('Offen'), value: count('open'), tone: 'warning' }, { label: t('Ausgefüllt'), value: count('completed'), tone: 'good' }, { label: t('Abgelaufen'), value: count('expired') }, { label: t('Widerrufen'), value: count('revoked') }] },
    { type: 'text', text: t('Links der letzten 30 Tage und alle offenen. Erstellt werden sie im geöffneten Formular eines Patienten.') },
  ] };
}

export function createActions(links: PatientLinks, getSettings: () => LinkSettings) {
  const create = async (action: PluginActionContext): Promise<PluginActionResult> => {
    if (!action.sessionId) return { errors: [{ path: 'plugin:patientenlink', message: t('Bitte das Formular zuerst speichern, dann den Link erstellen.') }] };
    const status = text(action.metadata?.status);
    if (['submitted', 'cancelled'].includes(status)) return { errors: [{ path: 'plugin:patientenlink', message: t('Ein abgesendetes Formular kann der Patient nicht mehr ausfüllen.') }] };
    const settings = getSettings();
    const { token, expiresAt } = await links.create(action.sessionId, action.userId || t('unbekannt'), validDays({ validDays: String(action.input?.days ?? settings.validDays ?? '') }));
    const base = text(settings.appUrl).replace(/\/+$/, '');
    return {
      message: t('Der Link ist bis {germanDate} gültig und öffnet nur dieses Formular. Er wird nur jetzt angezeigt; bitte direkt weitergeben.', { germanDate: germanDate(expiresAt) }),
      share: { url: `${base}/p/${token}`, label: t('Patientenlink') },
    };
  };
  const revoke = async (action: PluginActionContext): Promise<PluginActionResult> => {
    if (!action.sessionId) return { message: t('Für dieses Formular gibt es keinen Link.') };
    const count = await links.revoke(action.sessionId);
    return { message: count ? t('{value} jetzt ungültig.', { value: count === 1 ? t('Ein offener Link ist') : t('{count} offene Links sind', { count }) }) : t('Für dieses Formular gibt es keinen offenen Link.') };
  };
  return { create, revoke };
}

let links: PatientLinks | undefined;

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'patientenlink',
    version: '1.0.0',
    apiVersion: '1.0',
    name: msg('Patientenlink'),
    description: msg('Ein Formular per Link vom Patienten selbst ausfüllen lassen, z. B. einen Fragebogen vor dem Termin (PROMs).'),
    extensionPoints: ['settings', 'ui', 'guestAccess'],
    permissions: [],
  },
  activate(context) {
    const getSettings = () => context.getSettings() as LinkSettings;
    links = new PatientLinks(context.storage);
    const box = links;
    const actions = createActions(box, getSettings);
    context.registerSettingsPanel({
      key: 'patientenlink-settings',
      panelId: 'formbuilder.patientenlink.settings',
      label: msg('Patientenlink'),
      scope: 'global',
      propertySchema: {
        type: 'object',
        properties: {
          organisation: { type: 'string', title: msg('Wer fragt'), description: msg('Steht oben auf der Seite des Patienten, z. B. „Praxis Dr. Muster“.') },
          intro: { type: 'string', format: 'textarea', title: msg('Text über dem Formular'), default: msg('Bitte füllen Sie das Formular aus und senden Sie es ab. Ihre Angaben gehen direkt an Ihre Praxis.') },
          validDays: { type: 'string', title: msg('Gültig für Tage'), default: '7', description: msg('1 bis 90 Tage.') },
          appUrl: { type: 'string', format: 'uri', title: msg('Öffentliche Adresse von onEHR'), description: msg('Unter dieser Adresse muss der Patient onEHR erreichen, z. B. https://onehr.example.de. Leer: die Adresse, unter der Sie onEHR gerade nutzen.') },
        },
      },
    });
    context.registerView({
      key: 'patientenlink-session', viewId: 'patientenlink.session', label: msg('Patientenlink'), slot: 'session',
      render: async (action) => sessionView(await box.list(action.sessionId), text(action.metadata?.status), validDays(getSettings())),
      actions: { 'patientenlink.create': actions.create, 'patientenlink.revoke': { run: actions.revoke, readsOnly: true } },
    });
    context.registerView({ key: 'patientenlink-overview', viewId: 'patientenlink.overview', label: msg('Übersicht'), slot: 'plugin', render: async () => overviewView(await box.list()) });
    context.registerGuestAccessProvider({
      id: 'patientenlink',
      displayName: msg('Patientenlink'),
      async resolve(token): Promise<GuestAccessGrant | undefined> {
        const link = await box.find(token);
        if (!link) return undefined;
        const settings = getSettings();
        return { sessionId: link.sessionId, expiresAt: link.expiresAt, intro: text(settings.intro) || undefined, organisation: text(settings.organisation) || undefined };
      },
      complete: (token) => box.complete(token),
    });
  },
  deactivate() { links = undefined; },
};

export default plugin;
