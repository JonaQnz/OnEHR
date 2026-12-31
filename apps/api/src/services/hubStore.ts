import { t } from 'core';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { errorOrigin } from '../middleware/diagnostics';
import { HttpError } from '../middleware/errorHandler';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const validId = /^[a-f0-9]{64}$/;

export interface HubRecord {
  id: string; version: string; sha256: string;
  owner: string; submittedAt: string; status: 'pending' | 'approved' | 'rejected';
  reviewer?: string; reason?: string; reviewedAt?: string;
}

/** Submissions of one local hub: a folder each under DATA_DIR, written once, decided once. */
export function hubStore<T extends HubRecord>(name: string) {
  const root = () => join(process.env.DATA_DIR || resolve(__dirname, '../../../../data'), name);

  async function read(id: string): Promise<T> {
    if (!validId.test(id)) throw new HttpError(404, t('Einreichung nicht gefunden.'));
    const folder = join(root(), id);
    try {
      const record = JSON.parse(await readFile(join(folder, 'entry.json'), 'utf8'));
      try { return { ...record, ...JSON.parse(await readFile(join(folder, 'decision.json'), 'utf8')) }; }
      catch (e: any) { if (e.code !== 'ENOENT') throw e; return record; }
    } catch (e: any) {
      if (e.code === 'ENOENT') throw new HttpError(404, t('Einreichung nicht gefunden.'));
      throw e;
    }
  }

  /** One damaged folder must not hide all the others, so it is left out and only named in the log. */
  async function readForList(id: string): Promise<T[]> {
    try {
      const record = await read(id);
      if (record?.id !== id || typeof record.submittedAt !== 'string') throw new TypeError('Not a submission');
      return [record];
    } catch (error) {
      const { type, errorCode } = errorOrigin(error);
      console.warn(`[hubStore] Skipped a damaged entry of ${name}`, JSON.stringify({ id, type, errorCode }));
      return [];
    }
  }

  return {
    read,
    async list(): Promise<T[]> {
      await mkdir(root(), { recursive: true, mode: 0o700 });
      const ids = (await readdir(root())).filter(id => validId.test(id));
      return (await Promise.all(ids.map(readForList))).flat().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    },
    content: async (id: string) => JSON.parse(await readFile(join(root(), id, 'package.json'), 'utf8')),
    async create(record: T, content: unknown) {
      const temp = join(root(), randomUUID());
      await mkdir(temp, { mode: 0o700 });
      try {
        await writeFile(join(temp, 'entry.json'), JSON.stringify(record));
        await writeFile(join(temp, 'package.json'), JSON.stringify(content));
        await rename(temp, join(root(), record.id));
      } catch (e: any) {
        await rm(temp, { recursive: true, force: true });
        if (['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw new HttpError(409, t('Bereits eingereicht.'));
        throw e;
      }
    },
    /** Checks and stores a decision. The hard link makes the first one win. */
    async decide(id: string, body: any, reviewer: string) {
      const { status, reason } = body ?? {};
      if (!['approved', 'rejected'].includes(status) || typeof reason !== 'string' || reason.length > 500 || (status === 'rejected' && !reason.trim()))
        throw new HttpError(400, t('Für eine Ablehnung ist eine Begründung erforderlich.'));
      const folder = join(root(), (await read(id)).id);
      const temp = join(folder, randomUUID());
      await writeFile(temp, JSON.stringify({ status, reason: reason.trim(), reviewer, reviewedAt: new Date().toISOString() }));
      try { await link(temp, join(folder, 'decision.json')); }
      catch (e: any) {
        if (e.code === 'EEXIST') throw new HttpError(409, t('Diese Einreichung wurde bereits geprüft.'));
        throw e;
      } finally { await unlink(temp); }
      return { status };
    },
  };
}
