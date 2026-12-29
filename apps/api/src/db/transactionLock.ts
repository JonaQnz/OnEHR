import type { Prisma } from '@prisma/client';
import prisma from './prisma';

// The row to protect may not exist yet. PostgreSQL releases this lock on
// commit or rollback, including when another API process is waiting.
export function withTransactionLock<T>(key: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
    return work(tx);
  });
}
