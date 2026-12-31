import { t } from 'plugin-api';
import { inflateRawSync } from 'node:zlib';

// The published files unpack to well under 100 MB.
const MAX_ENTRY = 300 * 1024 * 1024;

export interface ZipEntry { name: string; read(): Buffer }

export const isZip = (file: Buffer): boolean => file.length > 22 && file.readUInt32LE(0) === 0x04034b50;

/** Reads the directory at the end of a ZIP file; entries are unpacked on demand. */
export function zipEntries(file: Buffer): ZipEntry[] {
  const broken = () => new Error(t('Die ZIP-Datei ist beschädigt oder unvollständig.'));
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > file.length) throw broken();
  const entries: ZipEntry[] = [];
  let at = file.readUInt32LE(end + 16);
  for (let left = file.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (at + 46 > file.length || file.readUInt32LE(at) !== 0x02014b50) throw broken();
    const flags = file.readUInt16LE(at + 8);
    const method = file.readUInt16LE(at + 10);
    const packed = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    const name = file.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength);
    entries.push({
      name,
      read: () => {
        if (flags & 1) throw new Error(t('Die ZIP-Datei ist mit einem Kennwort geschützt.'));
        if (local + 30 > file.length || file.readUInt32LE(local) !== 0x04034b50) throw broken();
        const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
        if (start + packed > file.length) throw broken();
        const data = file.subarray(start, start + packed);
        if (method === 0) return data;
        if (method !== 8) throw new Error(t('„{name}“ ist mit einem unbekannten Verfahren gepackt.', { name }));
        try { return inflateRawSync(data, { maxOutputLength: MAX_ENTRY }); } catch { throw broken(); }
      },
    });
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return entries;
}
