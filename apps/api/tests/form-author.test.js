const assert = require('node:assert/strict');
const test = require('node:test');
const prisma = require('../dist/db/prisma').default;
const { authorOf, isAuthor, loginIdentity } = require('../dist/services/userService');

const { findUnique } = prisma.applicationUser;
test.after(() => { prisma.applicationUser.findUnique = findUnique; });
const known = (user) => { prisma.applicationUser.findUnique = async () => user; };
const LOCAL = { id: 'row-1', username: 'm.weber', displayName: 'Maria Weber', identities: [{ issuer: 'forms:local', externalSubject: 'row-1' }] };
const PLATFORM = { id: 'row-2', username: null, displayName: null, identities: [{ issuer: 'https://login.example/realm', externalSubject: 'sub-7' }] };

test('a stored form names its author the way every installation knows them', async () => {
  known(LOCAL);
  assert.deepEqual(await authorOf('row-1'), { name: 'Maria Weber', id: 'm.weber', issuer: 'forms:local' });
  known(PLATFORM);
  assert.deepEqual(await authorOf('row-2'), { name: 'sub-7', id: 'sub-7', issuer: 'https://login.example/realm' });
  // Someone without an account here, such as a guest, stays readable but is never taken for a person.
  known(null);
  assert.deepEqual([await authorOf('guest'), await authorOf(undefined)], [{ name: 'guest' }, { name: 'onEHR' }]);
});

test('after signing in elsewhere the author is recognised, others are not', async () => {
  for (const user of [LOCAL, PLATFORM]) {
    known(user);
    const author = await authorOf(user.id);
    const elsewhere = { ...user, id: 'another-row', displayName: 'Neuer Name' };
    assert.equal(isAuthor(author, loginIdentity(elsewhere)), true);
    assert.equal(isAuthor(author, { ...loginIdentity(elsewhere), issuer: 'https://other.example' }), false);
    assert.equal(isAuthor(author, { ...loginIdentity(elsewhere), subject: 'someone' }), false);
  }
  assert.equal(isAuthor({ name: 'guest' }, { subject: 'guest', issuer: 'forms:local' }), false);
  assert.equal(isAuthor({ name: 'x' }, undefined), false);
});
