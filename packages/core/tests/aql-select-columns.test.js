const assert = require('node:assert/strict');
const test = require('node:test');
const { parseAqlSelectColumns, setAqlSelectColumnAlias } = require('../dist');

test('SELECT columns get their alias, or EHRbase\'s technical #<position> name', () => {
  const query = "SELECT e/ehr_id/value, c/context/start_time/value AS recordedAt, o/data[at0001]/events[at0002 and name/value='a, b']/time/value FROM EHR e[ehr_id/value=$ehrId] CONTAINS COMPOSITION c";
  const columns = parseAqlSelectColumns(query);
  assert.deepEqual(columns.map((column) => column.key), ['#0', 'recordedAt', '#2']);
  assert.equal(columns[1].expression, 'c/context/start_time/value');
  assert.equal(columns[2].expression, "o/data[at0001]/events[at0002 and name/value='a, b']/time/value");
});

test('DISTINCT / TOP and functions with commas do not shift positions', () => {
  const columns = parseAqlSelectColumns('select distinct top 5 COUNT(c/uid/value) AS n, concat(a, b), x/y FROM EHR e');
  assert.deepEqual(columns.map((column) => column.key), ['n', '#1', '#2']);
  assert.deepEqual(parseAqlSelectColumns('not a query'), []);
});

test('an alias can be added to a technical column or replace an existing one', () => {
  const query = 'SELECT e/ehr_id/value,\n  c/uid/value AS uid\nFROM EHR e CONTAINS COMPOSITION c';
  const aliased = setAqlSelectColumnAlias(query, 0, 'ehrId');
  assert.equal(aliased, 'SELECT e/ehr_id/value AS ehrId,\n  c/uid/value AS uid\nFROM EHR e CONTAINS COMPOSITION c');
  assert.equal(setAqlSelectColumnAlias(aliased, 1, 'compositionUid'), 'SELECT e/ehr_id/value AS ehrId,\n  c/uid/value AS compositionUid\nFROM EHR e CONTAINS COMPOSITION c');
  assert.throws(() => setAqlSelectColumnAlias(aliased, 0, 'uid'), /already used/);
  assert.throws(() => setAqlSelectColumnAlias(aliased, 0, '1abc'), /not a valid/);
});
