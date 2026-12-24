import prisma from '../db/prisma';

export async function writeAuditEvent(input: {
  actorUserId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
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
