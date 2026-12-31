/**
 * Finds stored documents that lack answers of their form, and reports the
 * names of the fields. Background and output: docs/concepts/datenverhalten.md.
 *
 *   npm run build --workspace=api && npm run check:stored-documents --workspace=api
 *
 * In an installation: docker compose exec app node apps/api/scripts/check-stored-documents.js
 *
 * It takes the settings of the app and only reads. Ends with 0 if every
 * document is complete, with 2 if one is not or could not be checked, and with
 * 1 if the check itself failed.
 */
const { dirname, join } = require('node:path');
require('dotenv').config({ path: join(__dirname, '../.env') });

// Postgres itself refuses every change of this process. Set before Prisma connects.
const database = process.env.DATABASE_URL ?? '';
process.env.DATABASE_URL = `${database}${database.includes('?') ? '&' : '?'}options=-c%20default_transaction_read_only%3Don`;
// The app logs every request to EHRbase. Here only the result and errors count.
const print = console.log;
for (const level of ['debug', 'log', 'info']) console[level] = () => undefined;

const axios = require('axios');
const { t } = require('core');
const prisma = require('../dist/db/prisma').default;
const { startupError } = require('../dist/middleware/diagnostics');
const { loadPluginPackage, pluginsRequiredBySettings } = require('../dist/plugins/pluginRegistry');
const { dataDirectory, getActiveEhrbaseConnection, initConfig, settingsFile } = require('../dist/services/configService');
// Everything below is said in the language of the installation, also by the services.
require('../dist/services/languageService');
const { listRemoteTemplates } = require('../dist/services/ehrbaseService');
const { checkStoredDocuments } = require('../dist/services/storedDocumentCheck');

const count = { complete: 0, incomplete: 0, unchecked: 0 };

function report({ patient, form, savedAt, versionUid, missing, newerVersion, unchecked }) {
  const result = unchecked ? 'unchecked' : missing.length ? 'incomplete' : 'complete';
  count[result] += 1;
  if (result === 'complete') return;
  const newer = newerVersion === undefined ? t('nicht ermittelbar') : newerVersion ? t('ja') : t('nein');
  print([
    t(unchecked ? 'NICHT GEPRÜFT: {form}, Patient {patient}, gespeichert {time} UTC' : 'LÜCKENHAFT: {form}, Patient {patient}, gespeichert {time} UTC', { form, patient, time: savedAt.toISOString().slice(0, 16).replace('T', ' ') }),
    `  ${t('Dokument: {uid}', { uid: versionUid ?? t('unbekannt') })}`,
    ...(unchecked ? [`  ${t('Grund: {reason}', { reason: unchecked })}`] : [
      `  ${t('Neuere Version: {newer}', { newer })}`,
      `  ${t('Es fehlen: {fields}', { fields: missing.map(({ field, answers, missing: lost }) => t('{field} ({lost} von {answers})', { field, lost, answers })).join(', ') })}`,
    ]),
    '',
  ].join('\n'));
}

async function main() {
  // The app would take over settings that lie elsewhere. Here they could lead to the documents of another system.
  const settings = settingsFile();
  if (settings && dirname(settings) !== dataDirectory()) {
    throw new Error(t('In {folder} liegt keine config.json, die Einstellungen kämen aus {settings}. Bitte DATA_DIR richtig setzen oder die Einstellungen einmal in onEHR speichern.', { folder: dataDirectory(), settings }));
  }
  initConfig();
  axios.defaults.timeout = 60_000;
  const [{ transaction_read_only: readOnly }] = await prisma.$queryRaw`SHOW transaction_read_only`;
  if (readOnly !== 'on') throw new Error(t('Die Verbindung zur Datenbank lässt sich nicht auf Lesen beschränken.'));
  // Signing in to the active connection may need its plugin.
  for (const name of pluginsRequiredBySettings().keys()) await loadPluginPackage(name);
  // Without EHRbase every single document would end up as "not checked".
  await listRemoteTemplates();

  print(`${t('Verbindung: {name}', { name: getActiveEhrbaseConnection().name })}\n`);
  const { unaffected } = await checkStoredDocuments(report);
  const { complete, incomplete, unchecked } = count;
  print(t('Dokumente: {total}. Vollständig: {complete}, lückenhaft: {incomplete}, nicht geprüft: {unchecked}.', { total: complete + incomplete + unchecked, complete, incomplete, unchecked }));
  print(t('Nicht betroffen, weil anders gespeichert: {unaffected}.', { unaffected }));
  return incomplete || unchecked ? 2 : 0;
}

main().catch((error) => {
  print(t('Die Prüfung ist abgebrochen: {reason}', { reason: startupError(error).message ?? error.name }));
  return 1;
}).then(async (code) => {
  process.exitCode = code;
  await prisma.$disconnect();
});
