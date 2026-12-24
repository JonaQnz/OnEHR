const assert = require('node:assert/strict');
const test = require('node:test');
const { parseTerminologyFile } = require('../dist');

test('reads the code table of BfArM: only codes that may be used, without heading rows', () => {
  // Built after the documented column order, not an original file.
  const row = (level, terminal, code, title) => [level, terminal, 'X', '01', 'A00', `${code}-`, code, code.replace('.', ''), title, title, '', '', 'P', 'P', '1-002'].join(';');
  const file = parseTerminologyFile([row(3, 'N', 'A00', 'Cholera'), row(4, 'T', 'A00.0', 'Cholera durch Vibrio cholerae O:1, Biovar cholerae'), row(4, 'T', 'I10.90', 'Essentielle Hypertonie')].join('\r\n'));
  assert.deepEqual(file.concepts, [
    { code: 'A00.0', display: 'Cholera durch Vibrio cholerae O:1, Biovar cholerae' },
    { code: 'I10.90', display: 'Essentielle Hypertonie' },
  ]);
});

test('reads tables with and without headings, quoted text and repeated codes', () => {
  assert.deepEqual(parseTerminologyFile('\uFEFFBezeichnung,Code\n"Asthma, allergisch",J45.0\n"Sogenannt ""leicht""",X1\nDoppelt,X1\n').concepts, [
    { code: 'J45.0', display: 'Asthma, allergisch' }, { code: 'X1', display: 'Sogenannt "leicht"' },
  ]);
  assert.deepEqual(parseTerminologyFile('I10\tHypertonie\nE11\tDiabetes').concepts, [{ code: 'I10', display: 'Hypertonie' }, { code: 'E11', display: 'Diabetes' }]);
});

test('reads a FHIR CodeSystem with nested concepts', () => {
  const file = parseTerminologyFile(JSON.stringify({
    resourceType: 'CodeSystem', url: 'urn:icd', version: '2026', title: 'ICD',
    concept: [{ code: 'A', display: 'Kapitel', property: [{ code: 'notSelectable', valueBoolean: true }], concept: [{ code: 'A00.0', display: 'Cholera' }, { code: 'A99', property: [{ code: 'inactive', valueBoolean: true }] }] }],
  }));
  assert.equal(file.version, '2026');
  assert.equal(file.namespace, 'urn:icd');
  assert.deepEqual(file.concepts.map(({ code, active }) => [code, active]), [['A00.0', undefined], ['A99', false]]);
});

test('says what is wrong with a file it cannot use', () => {
  assert.throws(() => parseTerminologyFile('<CodeSystem/>'), /XML/);
  assert.throws(() => parseTerminologyFile('{"resourceType":"ValueSet"}'), /kein FHIR-CodeSystem/);
  assert.throws(() => parseTerminologyFile('{"resourceType"'), /beschädigt/);
  assert.throws(() => parseTerminologyFile('a;b;c;d;e\n1;2;3;4;5'), /Spalten/);
  assert.throws(() => parseTerminologyFile(''), /Spalten|keine Codes/);
});
