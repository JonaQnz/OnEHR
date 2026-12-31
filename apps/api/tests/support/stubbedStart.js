'use strict';
// Loaded in front of dist/index.js (node -r) by graceful-shutdown.test.js: the real start of the
// server, without a database. Tells the test over IPC what happens.
const http = require('node:http');
const prisma = require('../../dist/db/prisma').default;
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');

for (const [file, names] of Object.entries({
  formIdentity: ['assignMissingFormUids'], formChecksum: ['assignMissingFormChecksums'], userAuthService: ['ensureBootstrapAdmin'], functionLibraryBootstrap: ['ensureDefaultFunctionLibrary'],
  postCommitSteps: ['schedulePostCommitSteps'], testTemplateSeeder: ['seedTestTemplates'],
})) for (const name of names) require(`../../dist/services/${file}`)[name] = async () => {};

const pause = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });
let databaseOpen = true;
// GET /api/health/ready stands for any request that takes a while and needs the database.
prisma.$queryRaw = async () => {
  process.send({ event: 'request' });
  await pause(600);
  if (!databaseOpen) throw new Error('closed too early');
  return [];
};
prisma.$disconnect = async () => { databaseOpen = false; process.send({ event: 'database closed' }); };
void pluginRegistry.register({
  manifest: { id: 'waits', version: '1.0.0', apiVersion: '1.0', name: 'Waits', extensionPoints: ['ui'], permissions: [] },
  activate() {},
  async deactivate() { await pause(50); process.send({ event: 'plugin stopped' }); },
});

const { listen } = http.Server.prototype;
http.Server.prototype.listen = function (...args) {
  this.once('listening', () => process.send({ event: 'listening', port: this.address().port }));
  return listen.apply(this, args);
};
