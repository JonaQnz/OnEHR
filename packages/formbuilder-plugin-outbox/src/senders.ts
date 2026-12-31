import { t } from 'plugin-api';
import { createHmac } from 'node:crypto';
import nodemailer from 'nodemailer';
import { PermanentError, type Message } from './outbox';

export interface WebhookTarget { url: string; secret?: string; timeoutMs?: number }
export interface MailTarget { host: string; port: number; secure: boolean; user?: string; password?: string; from: string; to: string[] }

/** HTTP or HTTPS without user and password in it; anything else is a typo or a risk. */
export function checkWebhookUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new PermanentError(t('„{value}“ ist keine gültige Adresse.', { value })); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new PermanentError(t('Die Webhook-Adresse muss mit http:// oder https:// beginnen.'));
  if (url.username || url.password) throw new PermanentError(t('Die Webhook-Adresse darf keine Zugangsdaten enthalten. Bitte den Signatur-Schlüssel nutzen.'));
  return url;
}

export function webhookBody(message: Message): string {
  return JSON.stringify({ id: message.id, event: message.event, createdAt: message.createdAt, attempt: message.attempts + 1, ...message.payload });
}

/** `sha256=` + HMAC-SHA256 over "<timestamp>.<body>"; the receiver checks it with the same key. */
export function signature(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

const RETRY_STATUS = new Set([408, 425, 429]);

export async function sendWebhook(target: WebhookTarget, message: Message, now = () => new Date()): Promise<void> {
  const url = checkWebhookUrl(target.url);
  const body = webhookBody(message);
  const timestamp = String(Math.floor(now().getTime() / 1000));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json', 'User-Agent': 'onEHR-Outbox/1.0',
    'X-OnEHR-Event': message.event, 'X-OnEHR-Delivery': message.id, 'X-OnEHR-Timestamp': timestamp,
  };
  if (target.secret) headers['X-OnEHR-Signature'] = signature(target.secret, timestamp, body);
  let response: Response;
  try {
    // Redirects are not followed: the body would go to an address nobody configured.
    response = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(target.timeoutMs ?? 10_000) });
  } catch (error) {
    const reason = error instanceof Error && error.name === 'TimeoutError' ? t('antwortet nicht rechtzeitig') : t('ist nicht erreichbar');
    throw new Error(t('Das Ziel {host} {reason}.', { host: url.host, reason }));
  }
  await response.body?.cancel().catch(() => undefined);
  if (response.ok) return;
  const text = t('Das Ziel {host} antwortet mit HTTP {status}.', { host: url.host, status: response.status });
  if (response.status >= 500 || RETRY_STATUS.has(response.status)) throw new Error(text);
  throw new PermanentError(response.status >= 300 && response.status < 400 ? t('{text} Weiterleitungen werden nicht verfolgt; bitte die Zieladresse prüfen.', { text }) : text);
}

export function mailTransport(target: MailTarget) {
  return nodemailer.createTransport({
    host: target.host, port: target.port, secure: target.secure,
    // Port 587 and 25 upgrade to TLS; without it nothing is sent.
    requireTLS: !target.secure,
    auth: target.user ? { user: target.user, pass: target.password || '' } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
}

export async function sendMail(target: MailTarget, subject: string, text: string, transport = mailTransport(target)): Promise<void> {
  if (!target.host) throw new PermanentError(t('Für E-Mails fehlt der SMTP-Server.'));
  if (!target.from) throw new PermanentError(t('Für E-Mails fehlt die Absenderadresse.'));
  if (!target.to.length) throw new PermanentError(t('Für E-Mails fehlt die Empfängeradresse.'));
  try {
    await transport.sendMail({ from: target.from, to: target.to, subject, text });
  } catch (error) {
    const code = Number((error as { responseCode?: number }).responseCode);
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    if (code === 535 || code === 534) throw new PermanentError(t('Der SMTP-Server lehnt die Anmeldung ab. Bitte Benutzer und Passwort prüfen.'));
    if (code >= 500) throw new PermanentError(t('Der SMTP-Server lehnt die E-Mail ab: {detail}', { detail }));
    throw new Error(t('Die E-Mail konnte nicht gesendet werden: {detail}', { detail }));
  }
}
