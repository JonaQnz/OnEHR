const assert = require('node:assert/strict');
const test = require('node:test');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const patientService = require('../../dist/services/patientService');
const formBundleService = require('../../dist/services/formBundleService');

test('what cannot be read or stored is the fault of the request, not of the server', async (t) => {
  const reached = [];
  const originals = { getPatient: patientService.getPatient, createPatient: patientService.createPatient, exportFormBundle: formBundleService.exportFormBundle };
  // PostgreSQL refuses a null character with an error of its own.
  const refusing = (name) => async () => { reached.push(name); throw new Error('invalid byte sequence for encoding "UTF8": 0x00'); };
  patientService.getPatient = refusing('getPatient');
  patientService.createPatient = refusing('createPatient');
  formBundleService.exportFormBundle = refusing('exportFormBundle');
  const server = await startTestServer();
  const auth = installTestAuth();
  t.after(async () => {
    Object.assign(patientService, { getPatient: originals.getPatient, createPatient: originals.createPatient });
    formBundleService.exportFormBundle = originals.exportFormBundle;
    auth.restore(); await server.close();
  });
  t.mock.method(console, 'error', () => {});
  auth.asAdmin();
  const send = async (path, body) => {
    const response = await fetch(server.baseUrl + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const { code, error } = await response.json();
    return { path, status: response.status, code, error };
  };
  const invalid = (path, error) => ({ path, status: 400, code: 'INVALID_REQUEST', error });

  const badAddress = 'Die Adresse der Anfrage ist ungültig.';
  for (const path of ['/api/patients/%', '/api/patients/%E0%A4%A', '/api/forms/%zz']) assert.deepEqual(await send(path), invalid(path, badAddress));

  const nullCharacter = 'Die Anfrage enthält ein Zeichen, das nicht erlaubt ist (Nullzeichen).';
  for (const path of ['/api/patients/%00', '/api/patients/a%00b', '/api/patients/a?namespace=%00']) assert.deepEqual(await send(path), invalid(path, nullCharacter));
  for (const [path, body] of [
    ['/api/patients', { patientId: 'a\0b', firstName: 'x', lastName: 'y' }],
    ['/api/patients', { patientId: 'a', firstName: 'x', lastName: 'y', personFormValues: { list: [{ 'a\0': 1 }] } }],
    ['/api/patients', { patientId: 'a\\\0', firstName: 'x', lastName: 'y' }],
    ['/api/hub', { metadata: { packageId: 'org.demo' }, formId: 'a\0b', items: [] }],
  ]) assert.deepEqual(await send(path, JSON.stringify(body)), invalid(path, nullCharacter));
  assert.deepEqual(reached, [], 'nothing has begun');

  // The six characters backslash, u, 0, 0, 0, 0 are ordinary text, for example in the regular expression of a form script.
  const script = String.raw`text.replace(/[\u0000-\u001f]/g, '')`;
  assert.equal((await send('/api/config/check/none', JSON.stringify({ script }))).status, 404, 'the body was accepted');
  assert.equal((await send('/api/patients/50%2500')).status, 500, 'an encoded percent sign is no null character');
  assert.deepEqual(reached, ['getPatient']);
});
