const test = require('node:test');
const assert = require('node:assert/strict');
const { compareRepeats } = require('../dist');

const row = (drug, dose, status = 'aktiv') => ({ drug, dose, status });
const [A, B, C, D] = [row('Ramipril', '5'), row('ASS', '100'), row('Metformin', '500'), row('Bisoprolol', '2,5')];

test('pairs edited, removed and added rows with the original', () => {
  const slots = compareRepeats([A, B, C], [row('Ramipril', '10'), B, C, D], [A, C]);
  assert.deepEqual(slots.map((slot) => [slot.position, slot.mine?.drug, slot.mine?.dose, slot.current?.drug]), [
    [0, 'Ramipril', '10', 'Ramipril'], [1, 'ASS', '100', undefined], [2, 'Metformin', '500', 'Metformin'], [undefined, 'Bisoprolol', '2,5', undefined],
  ]);
});

test('one row removed and another added elsewhere are told apart by their place', () => {
  const [asthma, obesity, gout] = [['Asthma', '2010'], ['Adipositas', 'I'], ['Gicht', '2023']].map(([name, note]) => ({ name, note }));
  const slots = compareRepeats([asthma, obesity, gout], [asthma, obesity, { name: 'Gicht', note: '2024' }], [asthma, { name: 'Gicht', note: '2025' }, { name: 'Migräne', note: 'neu' }]);
  assert.deepEqual(slots.map((slot) => [slot.position, slot.mine?.note, slot.current?.note]), [
    [0, '2010', '2010'], [1, 'I', undefined], [2, '2024', '2025'], [undefined, undefined, 'neu'],
  ]);
});

test('keeps rows both sides added apart and unites equal ones', () => {
  const both = compareRepeats([A], [A, B], [A, { status: 'aktiv', dose: '100', drug: 'ASS' }]);
  assert.equal(both.length, 2);
  const different = compareRepeats([A], [A, row('ASS', '100', 'x')], [A, row('Metformin', '500', 'y')]);
  assert.deepEqual(different.slice(1).map((slot) => slot.similar), [undefined, undefined]);
  // The same drug in two doses is likely one entry, so nobody may assume both.
  const similar = compareRepeats([A], [A, row('ASS', '100')], [A, row('ASS', '50')]);
  assert.deepEqual(similar.slice(1).map((slot) => slot.similar), [true, true]);
});

test('refuses to guess which row became which', () => {
  // First removed and second rewritten, or both rewritten?
  assert.equal(compareRepeats([row('A', '1', 'x'), row('B', '2', 'y')], [row('C', '3', 'z')], []), undefined);
  // Every row shares only the status with every other one.
  assert.equal(compareRepeats([row('A', '1'), row('B', '2')], [row('C', '3'), row('D', '4')], []), undefined);
  // Swapped and changed.
  assert.equal(compareRepeats([row('A', '1', 'x'), row('B', '2', 'y')], [row('B', '3', 'y'), row('A', '4', 'x')], []), undefined);
  assert.equal(compareRepeats(['a'], ['b'], ['c']), undefined);
});

test('ignores empty rows and duplicates stay countable', () => {
  assert.deepEqual(compareRepeats(undefined, [{ drug: '', dose: '' }], []), []);
  const slots = compareRepeats([A, A], [A], [A, A]);
  assert.equal(slots.length, 2);
  assert.equal(slots.filter((slot) => slot.mine === undefined).length, 1);
});
