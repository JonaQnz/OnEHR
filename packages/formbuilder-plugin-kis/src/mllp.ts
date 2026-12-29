import { BlockList, createServer, isIP, type Server, type Socket } from 'node:net';

const START = 0x0b;
const END = 0x1c;
const RETURN = 0x0d;
const MAX_MESSAGE = 1024 * 1024;
const MAX_CONNECTIONS = 32;
/** A message that has begun must be complete within this time; a quiet open connection is normal. */
const MESSAGE_TIMEOUT_MS = 30_000;

export const frame = (body: Buffer) => Buffer.concat([Buffer.from([START]), body, Buffer.from([END, RETURN])]);
const plain = (address = '') => address.replace(/^::ffff:(?=\d+\.)/i, '');

/** Addresses or IPv4/IPv6 networks, one per line. */
export function senders(text: string): { list: BlockList; count: number; invalid: string[] } {
  const list = new BlockList();
  const invalid: string[] = [];
  let count = 0;
  for (const entry of text.split(/[\s,;]+/).filter(Boolean)) {
    const [address, prefix, rest] = entry.split('/');
    const version = isIP(address);
    const bits = prefix === undefined ? undefined : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
    if (!version || rest !== undefined || (bits !== undefined && !(bits >= 1 && bits <= (version === 4 ? 32 : 128)))) { invalid.push(entry); continue; }
    if (bits === undefined) list.addAddress(address, version === 4 ? 'ipv4' : 'ipv6'); else list.addSubnet(address, bits, version === 4 ? 'ipv4' : 'ipv6');
    count += 1;
  }
  return { list, count, invalid };
}

export interface ListenerOptions {
  port: number;
  host?: string;
  allowed: BlockList;
  handle(message: Buffer, sender: string): Promise<Buffer>;
  refused(sender: string): void;
}

/** Receives messages one after the other per connection and answers each with its acknowledgement. */
export async function listen({ port, host, allowed, handle, refused }: ListenerOptions): Promise<{ port: number; close(): Promise<void> }> {
  const open = new Set<Socket>();
  const server: Server = createServer((socket) => {
    const sender = plain(socket.remoteAddress);
    if (!allowed.check(sender, isIP(sender) === 6 ? 'ipv6' : 'ipv4')) { refused(sender); socket.destroy(); return; }
    open.add(socket);
    socket.setKeepAlive(true, 60_000);
    socket.on('error', () => socket.destroy());
    let chunks: Buffer[] = [];
    let size = 0;
    let receiving = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let work = Promise.resolve();
    const stop = () => { if (timer) clearTimeout(timer); timer = undefined; };
    socket.on('close', () => { stop(); open.delete(socket); });

    const finish = () => {
      const message = Buffer.concat(chunks);
      stop(); chunks = []; size = 0; receiving = false;
      // No more reading until this one is answered: a fast sender must not fill the memory.
      socket.pause();
      work = work.then(async () => {
        const answer = await handle(message, sender);
        if (!socket.destroyed) socket.write(frame(answer));
      }).catch(() => { socket.destroy(); }).finally(() => { if (!socket.destroyed) socket.resume(); });
    };
    socket.on('data', (data) => {
      let at = 0;
      while (at < data.length) {
        if (!receiving) {
          at = data.indexOf(START, at);
          if (at < 0) return; // line ends between messages
          at += 1; receiving = true;
          timer = setTimeout(() => socket.destroy(), MESSAGE_TIMEOUT_MS);
          timer.unref();
        }
        const end = data.indexOf(END, at);
        const part = data.subarray(at, end < 0 ? undefined : end);
        size += part.length;
        if (size > MAX_MESSAGE) { socket.destroy(); return; }
        chunks.push(part);
        if (end < 0) return;
        at = end + 1;
        finish();
      }
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, ...(host ? { host } : {}) }, () => { server.off('error', reject); resolve(); });
  });
  server.on('error', () => undefined);
  return {
    port: (server.address() as { port: number }).port,
    close: () => new Promise((resolve) => { for (const socket of open) socket.destroy(); server.close(() => resolve()); }),
  };
}
