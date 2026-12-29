const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const baseUrl = (process.env.EHRBASE_TEST_URL || 'http://localhost:8082/ehrbase/rest/openehr/v1').replace(/\/$/, '');
const credentials = Buffer.from(`${process.env.EHRBASE_TEST_USER || 'ehrbase-user'}:${process.env.EHRBASE_TEST_PASSWORD || 'SuperSecretPassword'}`).toString('base64');
const TEMPLATE_ID = 'onehr_vitalzeichen.v1';
const opt = readFileSync(join(__dirname, `../../../../examples/bundles/vitalzeichen/${TEMPLATE_ID}.opt.xml`), 'utf8');

const request = (path, init = {}) => fetch(`${baseUrl}${path}`, {
  ...init, headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json', ...(init.headers || {}) },
});

test('EHRbase takes the ADL 1.4 OPT of a form package and returns its WebTemplate', async () => {
  const upload = await request('/definition/template/adl1.4', { method: 'POST', headers: { 'Content-Type': 'application/xml', Accept: '*/*' }, body: opt });
  assert.ok(upload.ok || upload.status === 409, `upload answered ${upload.status}: ${await upload.text()}`);

  const response = await request(`/definition/template/adl1.4/${TEMPLATE_ID}/webtemplate`);
  assert.equal(response.status, 200);
  const document = await response.json();
  assert.equal(document.templateId, TEMPLATE_ID);
  assert.ok(document.tree && typeof document.tree === 'object');
});

// Some model catalogues publish templates as JSON. EHRbase wants the OPT as XML at this address;
// should that ever change, this test makes it visible.
test('EHRbase refuses a template as JSON', async () => {
  const upload = await request('/definition/template/adl1.4', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ '@type': 'TEMPLATE', adlVersion: '1.4', templateId: TEMPLATE_ID }),
  });
  assert.equal(upload.status, 415);
});
