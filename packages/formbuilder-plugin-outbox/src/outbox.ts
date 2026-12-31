/**
 * A durable queue of messages to other systems. Each message is stored before
 * it is sent and retried with growing pauses until it is delivered, refused
 * for good, or out of attempts. The last deliveries are kept for the status.
 */
import { t } from 'plugin-api';
import { randomUUID } from 'node:crypto';
import type { JsonObject, JsonValue, PluginStorage } from 'plugin-api';

export type Channel = 'webhook' | 'email';
export interface Message {
  id: string;
  channel: Channel;
  event: string;
  createdAt: string;
  attempts: number;
  nextAttemptAt: string;
  payload: JsonObject;
  lastError?: string;
  doneAt?: string;
  state: 'pending' | 'delivered' | 'failed';
}
interface Stored { pending: Message[]; recent: Message[] }

/** Thrown by a sender when trying again would not help (e.g. the address is wrong). */
export class PermanentError extends Error {}

export type Sender = (message: Message) => Promise<void>;

// 30 s, 2 min, 10 min, 30 min, 1 h, 2 h, 4 h, 8 h: then it is given up.
export const RETRY_PAUSES_MS = [30e3, 120e3, 600e3, 1800e3, 3600e3, 7200e3, 14400e3, 28800e3];
const KEEP_RECENT = 50;
const KEEP_PENDING = 2000;
const KEY = 'outbox';

/** What is kept after the end: who and what, never the form values. */
function finished(message: Message, state: Message['state'], doneAt: string, lastError?: string): Message {
  const { values: _values, ...payload } = message.payload;
  return { ...message, payload, state, doneAt, lastError };
}

export class Outbox {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  // Writes go one after another, so no message is lost between two.
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: PluginStorage, private readonly send: (message: Message) => Promise<void>, private readonly now = () => new Date()) {}

  private async load(): Promise<Stored> {
    const value = await this.storage.read(KEY) as unknown as Stored | undefined;
    return { pending: Array.isArray(value?.pending) ? value!.pending : [], recent: Array.isArray(value?.recent) ? value!.recent : [] };
  }
  private change<T>(update: (stored: Stored) => T): Promise<T> {
    const next = this.chain.then(async () => {
      const stored = await this.load();
      const result = update(stored);
      await this.storage.write(KEY, stored as unknown as JsonValue);
      return result;
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  async add(channel: Channel, event: string, payload: JsonObject): Promise<Message> {
    const at = this.now().toISOString();
    const message: Message = { id: randomUUID(), channel, event, createdAt: at, attempts: 0, nextAttemptAt: at, payload, state: 'pending' };
    await this.change((stored) => {
      stored.pending.push(message);
      // Never grow without bound when a target is down for days.
      while (stored.pending.length > KEEP_PENDING) {
        const dropped = stored.pending.shift()!;
        stored.recent.unshift(finished(dropped, 'failed', at, t('Verworfen: Der Ausgang war voll.')));
      }
      stored.recent.length = Math.min(stored.recent.length, KEEP_RECENT);
    });
    this.schedule(0);
    return message;
  }

  /** Sends everything that is due; returns when done. */
  flush(): Promise<void> {
    if (!this.running) this.running = this.deliverDue().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async deliverDue(): Promise<void> {
    const due = (await this.load()).pending.filter((message) => Date.parse(message.nextAttemptAt) <= this.now().getTime());
    for (const message of due) {
      if (this.stopped) return;
      let error: unknown;
      try { await this.send(message); } catch (reason) { error = reason; }
      await this.change((stored) => {
        const index = stored.pending.findIndex((item) => item.id === message.id);
        if (index < 0) return;
        const item = stored.pending[index];
        item.attempts += 1;
        const at = this.now();
        if (!error) {
          stored.pending.splice(index, 1);
          stored.recent.unshift(finished(item, 'delivered', at.toISOString()));
        } else {
          item.lastError = error instanceof Error ? error.message : String(error);
          const pause = RETRY_PAUSES_MS[item.attempts - 1];
          if (error instanceof PermanentError || pause === undefined) {
            stored.pending.splice(index, 1);
            stored.recent.unshift(finished(item, 'failed', at.toISOString(), item.lastError));
          } else item.nextAttemptAt = new Date(at.getTime() + pause).toISOString();
        }
        stored.recent.length = Math.min(stored.recent.length, KEEP_RECENT);
      });
    }
    await this.scheduleNext();
  }

  private async scheduleNext() {
    const { pending } = await this.load();
    if (!pending.length) return;
    const next = Math.min(...pending.map((message) => Date.parse(message.nextAttemptAt)));
    this.schedule(Math.max(0, next - this.now().getTime()));
  }

  private schedule(delay: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush().catch(() => undefined); }, Math.min(delay, 2 ** 31 - 1));
    this.timer.unref?.();
  }

  /** Picks up what was waiting before a restart. */
  start() { this.stopped = false; void this.scheduleNext().catch(() => undefined); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = undefined; }

  /** Sends a waiting message, or all of them, now instead of at its next turn. */
  async sendNow(id?: string): Promise<number> {
    const count = await this.change((stored) => {
      const chosen = stored.pending.filter((message) => !id || message.id === id);
      for (const message of chosen) message.nextAttemptAt = this.now().toISOString();
      return chosen.length;
    });
    // A run already under way does not know the new times yet: let it end first.
    const sent = Promise.resolve(this.running).catch(() => undefined).then(() => this.flush()).catch(() => undefined);
    // A slow target must not keep the button waiting; the rest goes out in the background.
    let pause: NodeJS.Timeout | undefined;
    await Promise.race([sent, new Promise((resolve) => { pause = setTimeout(resolve, 5000); })]);
    clearTimeout(pause);
    return count;
  }

  /** Puts a message that was given up back into the queue, with fresh attempts. */
  async retry(id: string): Promise<boolean> {
    const found = await this.change((stored) => {
      const index = stored.recent.findIndex((message) => message.id === id && message.state === 'failed');
      if (index < 0) return false;
      const [message] = stored.recent.splice(index, 1);
      stored.pending.push({ ...message, state: 'pending', attempts: 0, nextAttemptAt: this.now().toISOString(), doneAt: undefined, lastError: undefined });
      return true;
    });
    if (found) this.schedule(0);
    return found;
  }

  /** Takes a waiting message out for good; it stays in the list as given up. */
  async discard(id: string): Promise<boolean> {
    return this.change((stored) => {
      const index = stored.pending.findIndex((message) => message.id === id);
      if (index < 0) return false;
      const [message] = stored.pending.splice(index, 1);
      stored.recent.unshift(finished(message, 'failed', this.now().toISOString(), t('Von Hand verworfen.')));
      stored.recent.length = Math.min(stored.recent.length, KEEP_RECENT);
      return true;
    });
  }

  async status(): Promise<{ pending: Message[]; recent: Message[] }> { return this.load(); }
}
