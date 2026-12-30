import { PrismaClient } from '@prisma/client';

// Prisma ends a transaction after five seconds unless told otherwise. On a busy
// machine that is too short to publish a form or to note down what EHRbase has
// already stored: people would see an error although nothing is wrong.
const prisma = new PrismaClient({ transactionOptions: { maxWait: 10_000, timeout: 30_000 } });

export default prisma;
