import { readFileSync } from 'fs';
import path from 'path';
import { t } from 'core';
import { writeAuditEvent } from './auditService';
import { createSession, getUserAuthMode, UserAuthError, type AuthContext } from './userAuthService';
import { findLocalUser, toPrincipal } from './userService';

/**
 * Sign-in without a password for the isolated demo (docs/demo.md). Off unless
 * the server is a TEST environment and ONEHR_DEMO_LOGIN names the accounts.
 * compose.yaml does not pass that variable on, so TEST and PROD deployments
 * cannot switch it on by accident; only docker-compose.demo.yml sets it.
 */
export function demoAccountNames(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.APP_ENV !== 'test') return [];
  return (env.ONEHR_DEMO_LOGIN || '').split(',').map((name) => name.trim()).filter(Boolean);
}
export const isDemo = (): boolean => demoAccountNames().length > 0 && getUserAuthMode() === 'local';

/** Written by scripts/demo/seed.mjs, one line per step. */
export const DEMO_PROGRESS_FILE = 'demo-seed.jsonl';
export interface DemoProgress { ready: boolean; done: number; total: number }
export function readDemoProgress(dataDir = process.env.DATA_DIR): DemoProgress {
  const progress: DemoProgress = { ready: false, done: 0, total: 0 };
  if (!dataDir) return progress;
  let lines: string[];
  try { lines = readFileSync(path.join(dataDir, DEMO_PROGRESS_FILE), 'utf8').split('\n'); } catch { return progress; }
  const documents = new Set<string>();
  for (const line of lines) {
    let entry: { total?: unknown; key?: unknown; complete?: unknown };
    try { entry = JSON.parse(line); } catch { continue; } // the last line may be half written
    if (typeof entry.total === 'number') progress.total = entry.total;
    if (typeof entry.key === 'string') documents.add(entry.key);
    if (entry.complete) progress.ready = true;
  }
  return { ...progress, done: documents.size };
}

export interface DemoInfo extends DemoProgress { accounts: Array<{ username: string; displayName: string; admin: boolean }> }
/** What the sign-in page offers. `undefined` outside the demo. */
export async function getDemoInfo(): Promise<DemoInfo | undefined> {
  if (!isDemo()) return undefined;
  const users = await Promise.all(demoAccountNames().map((name) => findLocalUser(name)));
  return {
    ...readDemoProgress(),
    accounts: users.flatMap((user) => (user?.username && user.status === 'active'
      ? [{ username: user.username, displayName: user.displayName || user.username, admin: user.roles.some((entry) => entry.role === 'ADMIN') }] : [])),
  };
}

export async function loginDemo(username: string, https: boolean): Promise<{ context: AuthContext; cookie: string }> {
  const user = isDemo() && demoAccountNames().includes(username) ? await findLocalUser(username) : null;
  if (!user || user.status !== 'active') throw new UserAuthError(404, t('Diese Anmeldung gibt es hier nicht.'));
  const session = await createSession(toPrincipal(user, 'local'), https);
  await writeAuditEvent({ actorUserId: user.id, action: 'auth.login.success', resourceType: 'session', resourceId: session.context.sessionId, metadata: { source: 'demo' } });
  return session;
}
