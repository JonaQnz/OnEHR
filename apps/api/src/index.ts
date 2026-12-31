import { errorOrigin, safeMethod, safeStatus, startupError } from './middleware/diagnostics';
import dotenv from 'dotenv';
import axios from 'axios';
import { createServer } from 'node:http';
import path from 'path';
import prisma from './db/prisma';
import { initConfig } from './services/configService';
import { loadConfiguredPlugins, pluginRegistry } from './plugins/pluginRegistry';
import { ensureDefaultFunctionLibrary } from './services/functionLibraryBootstrap';
import { assignMissingFormChecksums } from './services/formChecksum';
import { assignMissingFormUids } from './services/formIdentity';
import { gracefulShutdown } from './services/gracefulShutdown';
import { schedulePostCommitSteps } from './services/postCommitSteps';
import { ensureBootstrapAdmin } from './services/userAuthService';
import { seedTestTemplates } from './services/testTemplateSeeder';
import { createApp } from './app';

// Backend plugins run in-process via require() with no sandbox (see
// pluginRegistry.ts) - a real isolation boundary would run each plugin in its
// own process/worker so a crash there can be killed without touching the
// host. Until that exists, these are the process-wide safety net: without
// them, one unguarded `.then()` anywhere in a plugin (or in our own code)
// takes the entire API down for every user, since Node terminates the
// process on an unhandled rejection by default.
//
// - unhandledRejection: overwhelmingly these are recoverable bugs (a promise
//   nobody awaited/caught), not corrupted process state. Log and keep running
//   rather than let one loose promise take everyone down.
// - uncaughtException: a synchronous throw escaped everything, which Node's
//   own docs say can leave process state inconsistent - continuing is not
//   safe. Log and exit so a supervisor (Docker's `restart: unless-stopped`,
//   see docker-compose.yml) brings the process back in seconds instead of
//   limping on in an unknown state.
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL][unhandledRejection] Unhandled promise rejection (likely a bug in a plugin or backend service); continuing.', JSON.stringify(errorOrigin(reason)));
});
process.on('uncaughtException', (error) => {
  console.error('[FATAL][uncaughtException] Uncaught exception; exiting for the container supervisor to restart the process.', JSON.stringify(errorOrigin(error)));
  process.exitCode = 1;
  process.exit(1);
});

// Resolve the API-local environment file, independent of the process working
// directory (for example when started as `node apps/api/dist/index.js`).
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
initConfig();

// Without a limit, an EHRbase that accepts a connection but never answers would hold every
// request open for good. Calls that need another limit set their own.
axios.defaults.timeout = 60_000;

// Axios Logging Interceptors for Deep Debugging
axios.interceptors.request.use((config) => {
  console.debug(`[HTTP REQUEST] ${safeMethod(config.method)}`);
  return config;
}, (error) => {
  console.error(`[AXIOS REQUEST ERROR]`);
  return Promise.reject(error);
});

axios.interceptors.response.use((response) => {
  console.debug(`[HTTP RESPONSE] ${safeStatus(response.status)} ${safeMethod(response.config.method)}`);
  return response;
}, (error) => {
  if (error.response) {
    console.error(`[HTTP ERROR RESPONSE] ${safeStatus(error.response.status)} ${safeMethod(error.config?.method)}`);
  } else {
    console.error(`[HTTP NETWORK ERROR] ${safeMethod(error.config?.method)}`, JSON.stringify(errorOrigin(error)));
  }
  return Promise.reject(error);
});

const server = createServer(createApp());
const port = process.env.PORT || 3001;

// Docker sends SIGTERM when a new version is rolled out, Ctrl+C sends SIGINT.
const stop = gracefulShutdown(server, [() => pluginRegistry.deactivateAll(), () => prisma.$disconnect()]);
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void stop().then(() => process.exit()));

async function start() {
  await assignMissingFormUids();
  await assignMissingFormChecksums();
  await ensureBootstrapAdmin();
  await loadConfiguredPlugins();
  await ensureDefaultFunctionLibrary();
  server.listen(port, () => {
    console.log('[API] listening');
  });
  schedulePostCommitSteps();
  void seedTestTemplates().catch(() => undefined);
}

void start().catch((error) => {
  console.error('[API STARTUP ERROR]', JSON.stringify(startupError(error)));
  process.exitCode = 1;
});
