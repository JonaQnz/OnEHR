const assert = require('node:assert/strict');
const test = require('node:test');
const { toOpenEhrFlatComposition, fromOpenEhrFlatComposition } = require('../dist');

// A score such as the Glasgow Coma Scale. EHRbase takes `|code` (with or without
// `|terminology`) for every template and adds text and number itself. With
// `|value` or `|ordinal` it refuses a document for test_GCS.v1.1.0 ("Could not
// consume Parts"), although it lets them pass for other templates.
const PATH = '/content[openEHR-EHR-OBSERVATION.glasgow_coma_scale.v1]/data[at0001]/events[at0002]/data[at0003]/items[at0009]/value';
const form = (binding = {}) => ({
  sourceTemplates: [{ alias: 'gcs', id: 'test_GCS.v1.1.0', version: '1.1.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children: [{
    id: 'augen', type: 'input-ordinal', binding: { path: PATH, rmType: 'DV_ORDINAL', ...binding },
    options: [{ value: 'at0010', text: 'Keine', rmValue: 'None', ordinal: 1 }, { value: 'at0013', text: 'Spontan', rmValue: 'Spontaneous', ordinal: 4 }],
  }] },
  bindings: {},
});
const written = (flat) => Object.fromEntries(Object.entries(flat).filter(([key]) => key.startsWith(PATH)).map(([key, value]) => [key.slice(PATH.length), value]));

test('a point value is written by its code, without text or number', () => {
  assert.deepEqual(written(toOpenEhrFlatComposition(form(), { augen: 'at0013' })), { '|code': 'at0013', '|terminology': 'local' });
  assert.deepEqual(written(toOpenEhrFlatComposition(form(), { augen: { code: 'at0013', value: 'Spontan' } })), { '|code': 'at0013', '|terminology': 'local' });
});

test('an unanswered point value writes nothing', () => {
  assert.deepEqual(written(toOpenEhrFlatComposition(form(), {})), {});
});

test('what EHRbase returns, text and number included, is read as the chosen option', () => {
  const returned = { [`${PATH}|code`]: 'at0013', [`${PATH}|value`]: 'Spontaneous', [`${PATH}|ordinal`]: 4, [`${PATH}|terminology`]: 'local' };
  assert.equal(fromOpenEhrFlatComposition(form(), returned).augen, 'at0013');
});

test('a choice that is no point value keeps its text', () => {
  assert.deepEqual(written(toOpenEhrFlatComposition(form({ rmType: 'DV_CODED_TEXT' }), { augen: 'at0013' })), { '|code': 'at0013', '|value': 'Spontaneous', '|terminology': 'local' });
});
