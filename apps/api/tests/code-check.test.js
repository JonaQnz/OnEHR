const assert = require('node:assert/strict');
const test = require('node:test');
const registry = require('../dist/services/terminologyProviderRegistry').terminologyProviderRegistry;
const { checkCodes } = require('../dist/services/codeCheckService');

const originalGet = registry.get;
test.afterEach(() => { registry.get = originalGet; });

function provider(answer, asked = []) {
  registry.get = (id) => (id === 'lists' ? { id, capabilities: ['search', 'validate'], validate: async (input) => { asked.push(input); return answer(input.code); } } : undefined);
  return asked;
}
const known = (code) => (code === 'NOISE' ? { status: 'valid', concept: { code } } : { status: 'invalid-code' });

const factor = (option = {}, extra = {}) => ({
  type: 'input-text', id: 'factor', label: 'Einflussfaktor', ...extra,
  codeMappings: { enabled: true, terminologies: [{ id: 'factors', label: 'Faktoren', providerId: 'lists', bindingId: 'urn:factors', ...option }] },
});
const form = (...children) => ({ layout: { type: 'form', children } });
const coded = (...codes) => ({ value: 'Lärm', mappings: codes.map((code) => ({ terminologyId: 'factors', code })) });

test('an unknown code in a stored draft blocks saving and is named', async () => {
  provider(known);
  const issues = await checkCodes(form(factor()), { factor: coded('NOISE', 'lärm') });
  assert.equal(issues.length, 1);
  assert.deepEqual({ path: issues[0].path, code: issues[0].code, severity: issues[0].severity }, { path: 'factor[1]', code: 'mapping-invalid', severity: 'error' });
  assert.match(issues[0].message, /Einflussfaktor, „lärm“: Ungültiger Code/);
});

test('codes in repeated groups are found, and the same code is asked for once', async () => {
  const asked = provider(known);
  const definition = form({ type: 'container', id: 'nights', label: 'Nächte', repeatable: true, children: [factor()] });
  const issues = await checkCodes(definition, { nights: [{ factor: coded('NOISE') }, { factor: coded('X') }, { factor: coded('X') }] });
  assert.deepEqual(issues.map((issue) => issue.path).sort(), ['nights[1].factor[0]', 'nights[2].factor[0]']);
  assert.equal(asked.length, 2);
});

test('the policy decides what a server that cannot answer means', async () => {
  registry.get = () => ({ id: 'lists', capabilities: ['validate'], validate: async () => { throw new Error('offline'); } });
  const severity = async (validationPolicy) => (await checkCodes(form(factor({ validationPolicy })), { factor: coded('NOISE') })).map((issue) => issue.severity);
  assert.deepEqual(await severity(undefined), ['error']);
  assert.deepEqual(await severity('best-effort'), ['warning']);
  assert.deepEqual(await severity('none'), []);
  registry.get = () => undefined;
  assert.deepEqual(await severity('best-effort'), ['warning']);
});

test('codes the edited document already had do not stop a correction', async () => {
  provider(known);
  const before = { factor: coded('OLD') };
  assert.deepEqual(await checkCodes(form(factor()), { factor: coded('OLD') }, before), []);
  assert.equal((await checkCodes(form(factor()), { factor: coded('OLD', 'NEW') }, before)).length, 1);
});

test('plain code fields, empty codes and hidden fields ask nobody', async () => {
  const asked = provider(known);
  assert.deepEqual(await checkCodes(form(factor({ providerId: undefined })), { factor: coded('anything') }), []);
  assert.deepEqual(await checkCodes(form(factor()), { factor: coded('', '  ') }), []);
  assert.deepEqual(await checkCodes(form(factor()), { factor: 'only text' }), []);
  assert.equal(asked.length, 0);
});
