import { isDeepStrictEqual } from 'node:util';
import prisma from '../db/prisma';
import { errorOrigin } from '../middleware/diagnostics';

interface AuditEventInput {
  actorUserId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
}

export async function writeAuditEvent(input: AuditEventInput): Promise<void> {
  const { actorUserId, metadata = {} } = input;
  const write = (actor: { actorUserId?: string }, details: Record<string, unknown>) => prisma.auditEvent.create({
    data: {
      ...actor,
      action: input.action,
      resourceType: input.resourceType,
      ...(input.resourceId ? { resourceId: input.resourceId } : {}),
      metadata: details as any,
    },
  });
  try {
    await write(actorUserId ? { actorUserId } : {}, metadata);
  } catch (error) {
    // Someone without a user record, like the built-in development user: what happened is recorded all the
    // same, with the id in the details. The action itself is already done and must not be reported as failed.
    if (!actorUserId || (error as { code?: string }).code !== 'P2003') throw error;
    await write({}, { ...metadata, actorUserId });
  }
}

/** For something that is already done and must not be reported as failed: a missing entry only shows in the log. */
export async function noteAuditEvent(input: AuditEventInput): Promise<void> {
  try { await writeAuditEvent(input); } catch (error) {
    console.error('[auditService] An event could not be written', JSON.stringify({ action: input.action, ...errorOrigin(error) }));
  }
}

/** The names of the fields that differ. Only names go into the audit log: a value may be a secret. */
export function changedFields(before: object, after: object): string[] {
  const [old, now] = [before, after] as Record<string, unknown>[];
  return [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((key) => !isDeepStrictEqual(old[key], now[key])).sort();
}

/** The development user has no row the event could point to (see middleware/auth.ts). */
export const writePluginAuditEvent = (actor: { userId: string; issuer?: string } | undefined, action: string, packageName: string, metadata: Record<string, unknown> = {}) => writeAuditEvent({
  ...(actor?.issuer === 'forms:development' ? {} : { actorUserId: actor?.userId }), action, resourceType: 'plugin', resourceId: packageName, metadata,
});
