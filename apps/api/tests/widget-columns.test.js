const assert = require('node:assert/strict');
const test = require('node:test');
const { assertNamedAqlColumns } = require('../dist/services/dataWidgetService');

const query = 'SELECT c/context/start_time/value, o/data/value/magnitude AS magnitude FROM EHR e CONTAINS COMPOSITION c CONTAINS OBSERVATION o';

test('widget mappings accept aliases and EHRbase technical #<position> columns', () => {
  assert.doesNotThrow(() => assertNamedAqlColumns(query, { display: 'line', valueColumn: 'magnitude', timeColumn: '#0' }));
});

test('widget mappings reject columns the query does not return', () => {
  // #1 has an alias, so EHRbase names it "magnitude", not "#1".
  assert.throws(() => assertNamedAqlColumns(query, { display: 'line', valueColumn: '#1', timeColumn: '#0' }), /#1/);
  assert.throws(() => assertNamedAqlColumns(query, { display: 'metric', valueColumn: 'unknown' }), /unknown/);
});
