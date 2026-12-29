const test = require('node:test');
const prisma = require('../../dist/db/prisma').default;

// In-memory stores have no PostgreSQL connection. Serialize same-key callbacks
// here and verify the real database lock separately in form-concurrency.test.js.
exports.installTransactionLock = () => {
  const running = new Map();
  test.before(() => test.mock.method(require('../../dist/db/transactionLock'), 'withTransactionLock', async (key, work) => {
    const result = (running.get(key) || Promise.resolve()).then(() => work(prisma));
    running.set(key, result.catch(() => {}));
    return result;
  }));
  test.after(() => test.mock.restoreAll());
};
