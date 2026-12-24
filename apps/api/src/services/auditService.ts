import prisma from '../db/prisma';

export async function writeAuditEvent(input: {
  actorUserId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      action: input.action,
      resourceType: input.resourceType,
      ...(input.resourceId ? { resourceId: input.resourceId } : {}),
      metadata: (input.metadata || {}) as any,
    },
  });
}

/** The development user has no row the event could point to (see middleware/auth.ts). */
export const writePluginAuditEvent = (actor: { userId: string; issuer?: string } | undefined, action: string, packageName: string, metadata: Record<string, unknown> = {}) => writeAuditEvent({
  ...(actor?.issuer === 'forms:development' ? {} : { actorUserId: actor?.userId }), action, resourceType: 'plugin', resourceId: packageName, metadata,
});
