import { t } from 'plugin-api';
import type { JsonValue, PluginPatientInput, PluginPatients, PluginStorage } from 'plugin-api';
import { acknowledge, decode, MessageError, parse, patientOf, replacedNumber, type AckCode, type IdentifierRule, type Message } from './hl7';

export interface Rules extends IdentifierRule { createPatients: boolean; charset?: string }
export type Outcome = 'created' | 'updated' | 'unchanged' | 'ignored' | 'waiting' | 'manual' | 'error';
export interface Entry { at: string; sender: string; event: string; patientId?: string; outcome: Outcome; text?: string }
export interface Waiting { input: PluginPatientInput; since: string; lastError: string }
export interface Manual { id: string; at: string; event: string; patientId: string; text: string }
interface State { waiting: Waiting[]; manual: Manual[] }

const SAVING = new Set(['A01', 'A04', 'A05', 'A08', 'A28', 'A31']);
const MERGING = new Set(['A18', 'A34', 'A36', 'A40']);
const MAX_WAITING = 5000;
const MAX_MANUAL = 500;
const RECENT = 50;
/** So many patients in a row that cannot be saved mean EHRbase is away, not that something is wrong with each. */
const GIVE_UP_AFTER = 3;

/** Refused for good, e.g. an impossible birth date; everything else may work later. */
const isFinal = (error: unknown) => (error as { name?: string })?.name === 'HttpError' && Number((error as { status?: number }).status) < 500;
/** For the people in front of it. Only messages meant for them are passed on, never those of a database or a network. */
const words = (error: unknown): string => {
  const { name, message, code, isAxiosError, response } = (error || {}) as { name?: string; message?: string; code?: string; isAxiosError?: boolean; response?: { status?: number } };
  if (error instanceof MessageError || name === 'HttpError') return message || t('Unbekannter Fehler.');
  if (response?.status) return t('EHRbase hat den Patienten nicht angenommen (HTTP {status}).', { status: response.status });
  if (isAxiosError || /^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)/.test(code || '')) return t('EHRbase ist gerade nicht erreichbar.');
  return t('onEHR konnte den Patienten nicht speichern.');
};
export const keyOf = (input: PluginPatientInput) => JSON.stringify([input.namespace || '', input.patientId]);

export class Inbox {
  readonly recent: Entry[] = [];
  received = 0;
  private state?: State;
  private line: Promise<unknown> = Promise.resolve();
  private counter = 0;

  constructor(private readonly patients: PluginPatients, private readonly storage: PluginStorage, private readonly rules: () => Rules) {}

  /** One at a time, in the order they came: an older message must never overwrite a newer one. */
  private inLine<T>(task: () => Promise<T>): Promise<T> {
    const run = this.line.then(task);
    this.line = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<State> {
    if (!this.state) {
      const stored = await this.storage.read('inbox') as unknown as Partial<State> | undefined;
      this.state = { waiting: stored?.waiting || [], manual: stored?.manual || [] };
    }
    return this.state;
  }
  private async change(update: (state: State) => State): Promise<void> {
    const next = update(await this.load());
    await this.storage.write('inbox', next as unknown as JsonValue);
    this.state = next;
  }

  async status(): Promise<State> { return this.load(); }
  done(id: string): Promise<void> { return this.inLine(() => this.change((state) => ({ ...state, manual: state.manual.filter((entry) => entry.id !== id) }))); }

  receive(data: Buffer, sender: string): Promise<Buffer> {
    return this.inLine(async () => {
      this.received += 1;
      let message: Message | undefined;
      let code: AckCode = 'AA';
      let entry: Omit<Entry, 'at' | 'sender' | 'event'>;
      try {
        message = parse(decode(data, this.rules().charset));
        entry = await this.process(message);
      } catch (error) {
        code = error instanceof MessageError || isFinal(error) ? 'AE' : 'AR';
        entry = { outcome: 'error', text: words(error) };
      }
      this.recent.unshift({ at: new Date().toISOString(), sender, event: message ? [message.type, message.event].filter(Boolean).join(' ') : '–', ...entry });
      this.recent.length = Math.min(this.recent.length, RECENT);
      // For anything but a faulty message the details stay here: they may name internal systems.
      return acknowledge(message, code, code === 'AE' ? entry.text : code === 'AR' ? t('Zurzeit nicht möglich, bitte später wiederholen.') : '');
    });
  }

  private async process(message: Message): Promise<Omit<Entry, 'at' | 'sender' | 'event'>> {
    if (message.type !== 'ADT') throw new MessageError(t('Nur ADT-Nachrichten werden verarbeitet, nicht „{type}“.', { type: message.type || t('ohne Typ') }));
    const rules = this.rules();
    if (MERGING.has(message.event) || message.event === 'A29') {
      const input = message.event === 'A29' ? undefined : patientOf(message, rules);
      const patientId = input ? replacedNumber(message, rules) : patientOf(message, rules).patientId;
      const text = input ? t('Nummer {patientId} geht in {patientId2} auf. Bitte die Akten prüfen und zusammenführen.', { patientId, patientId2: input.patientId }) : t('Das KIS hat diesen Patienten gelöscht. Bitte prüfen, ob die Akte hier bleiben muss.');
      await this.change((state) => {
        // The sender repeats a message when it missed the answer; one entry is enough.
        if (state.manual.some((entry) => entry.event === message.event && entry.patientId === patientId && entry.text === text)) return state;
        if (state.manual.length >= MAX_MANUAL) throw new Error(t('Die Liste „Von Hand zu prüfen“ ist voll.'));
        return { ...state, manual: [{ id: `${Date.now()}-${this.counter += 1}`, at: new Date().toISOString(), event: message.event, patientId, text }, ...state.manual] };
      });
      return { patientId, outcome: 'manual', text };
    }
    if (!SAVING.has(message.event)) return { outcome: 'ignored', text: t('Dieses Ereignis ändert keine Stammdaten.') };
    const input = patientOf(message, rules);
    const { patientId } = input;
    try {
      const outcome = await this.save(input, rules);
      // What waited for this patient is older than what was just saved.
      if ((await this.load()).waiting.some((entry) => keyOf(entry.input) === keyOf(input))) await this.forget(input);
      return { patientId, outcome, ...(outcome === 'ignored' ? { text: t('Unbekannter Patient; Anlegen ist ausgeschaltet.') } : {}) };
    } catch (error) {
      if (isFinal(error)) throw error;
      await this.change((state) => {
        const others = state.waiting.filter((entry) => keyOf(entry.input) !== keyOf(input));
        if (others.length >= MAX_WAITING) throw new Error(t('Zu viele Nachrichten warten bereits.'));
        return { ...state, waiting: [...others, { input, since: new Date().toISOString(), lastError: words(error) }] };
      });
      return { patientId, outcome: 'waiting', text: words(error) };
    }
  }
  private async save(input: PluginPatientInput, { createPatients }: Rules): Promise<Outcome> {
    if (!createPatients && !await this.patients.find(input.patientId, input.namespace)) return 'ignored';
    return (await this.patients.save(input)).result;
  }
  private forget(input: PluginPatientInput): Promise<void> {
    return this.change((state) => ({ ...state, waiting: state.waiting.filter((entry) => keyOf(entry.input) !== keyOf(input)) }));
  }

  /**
   * Tries what had to wait. A patient that still cannot be saved goes to the
   * end of the line, so that it never keeps the others waiting.
   */
  retry(): Promise<number> {
    return this.inLine(async () => {
      let saved = 0;
      let failed = 0;
      for (const entry of [...(await this.load()).waiting]) {
        const { input } = entry;
        try {
          this.note(input, await this.save(input, this.rules()));
          saved += 1;
          failed = 0;
        } catch (error) {
          if (!isFinal(error)) {
            await this.change((state) => ({ ...state, waiting: [...state.waiting.filter((other) => keyOf(other.input) !== keyOf(input)), { ...entry, lastError: words(error) }] }));
            failed += 1;
            if (failed >= GIVE_UP_AFTER) break;
            continue;
          }
          this.note(input, 'error', words(error));
        }
        await this.forget(input);
      }
      return saved;
    });
  }

  /** Somebody decided not to wait for this patient any longer. */
  discard(key: string): Promise<boolean> {
    return this.inLine(async () => {
      const entry = (await this.load()).waiting.find(({ input }) => keyOf(input) === key);
      if (!entry) return false;
      await this.forget(entry.input);
      this.note(entry.input, 'ignored', t('Von Hand verworfen.'));
      return true;
    });
  }
  private note(input: PluginPatientInput, outcome: Outcome, text?: string): void {
    this.recent.unshift({ at: new Date().toISOString(), sender: 'nachgeholt', event: 'ADT', patientId: input.patientId, outcome, ...(text ? { text } : {}) });
    this.recent.length = Math.min(this.recent.length, RECENT);
  }
}
