const assert = require('node:assert/strict');
const test = require('node:test');
const { extractKeycloakRoles, determineHipAdminAccess } = require('../dist/keycloak');

test('extractKeycloakRoles reads realm and per-client roles, tolerating absent claims', () => {
  assert.deepEqual(extractKeycloakRoles({}, 'forms-ui'), { realmRoles: [], clientRoles: [] });
  assert.deepEqual(extractKeycloakRoles({ realm_access: { roles: ['offline_access', 'admin'] } }, undefined), { realmRoles: ['offline_access', 'admin'], clientRoles: [] });
  assert.deepEqual(
    extractKeycloakRoles({ resource_access: { 'forms-ui': { roles: ['viewer'] }, other: { roles: ['admin'] } } }, 'forms-ui'),
    { realmRoles: [], clientRoles: ['viewer'] },
  );
  // Malformed claim shapes (not arrays) are ignored rather than thrown on.
  assert.deepEqual(extractKeycloakRoles({ realm_access: { roles: 'admin' } }, undefined), { realmRoles: [], clientRoles: [] });
});

test('determineHipAdminAccess grants admin from the named realm or client role, case-insensitively', () => {
  const base = { email: 'user@example.com', subject: 'sub-1', username: 'user', allowlist: [] };
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: ['ADMIN'], clientRoles: [], adminRole: 'admin' }).isAdmin, true);
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: [], clientRoles: ['forms-admin'], adminRole: 'forms-admin' }).isAdmin, true);
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: ['offline_access'], clientRoles: ['viewer'], adminRole: 'admin' }).isAdmin, false);
});

test('determineHipAdminAccess grants admin via the FORMS_HIP_ADMIN_EMAILS allowlist independent of token roles', () => {
  const result = determineHipAdminAccess({
    realmRoles: [], clientRoles: [], email: 'admin@example.com', subject: 'sub-1', username: 'admin',
    allowlist: ['admin@example.com'],
  });
  assert.equal(result.isAdmin, true);
  assert.equal(result.allowlistGrantsAdmin, true);
  assert.equal(result.tokenGrantsAdmin, false);
});

test('determineHipAdminAccess allowlist match is case-insensitive and also matches subject/username', () => {
  assert.equal(determineHipAdminAccess({ realmRoles: [], clientRoles: [], email: 'Admin@Example.com', subject: 'sub-1', username: 'admin', allowlist: ['admin@example.com'] }).isAdmin, true);
  assert.equal(determineHipAdminAccess({ realmRoles: [], clientRoles: [], email: undefined, subject: 'known-subject', username: 'someone', allowlist: ['known-subject'] }).isAdmin, true);
  assert.equal(determineHipAdminAccess({ realmRoles: [], clientRoles: [], email: undefined, subject: 'sub-1', username: 'admin', allowlist: ['admin'] }).isAdmin, true);
});

test('determineHipAdminAccess denies admin when nothing matches, including an empty allowlist', () => {
  const result = determineHipAdminAccess({ realmRoles: [], clientRoles: [], email: 'nobody@example.com', subject: 'sub-2', username: 'nobody', allowlist: [] });
  assert.equal(result.isAdmin, false);
  assert.equal(result.tokenGrantsAdmin, false);
  assert.equal(result.allowlistGrantsAdmin, false);
});

test('only the role named on the connection makes an administrator', () => {
  const base = { email: undefined, subject: 's', username: 'u', allowlist: [], clientRoles: [] };
  for (const role of ['administrative-staff', 'realm-admin', 'admin']) {
    assert.equal(determineHipAdminAccess({ ...base, realmRoles: [role], clientRoles: [role] }).isAdmin, false, `${role} without a named role`);
  }
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: ['administrative-staff'], adminRole: 'onehr-admin' }).isAdmin, false);
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: ['OnEHR-Admin'], adminRole: 'onehr-admin' }).isAdmin, true);
  assert.equal(determineHipAdminAccess({ ...base, realmRoles: [], allowlist: ['u'], adminRole: 'onehr-admin' }).isAdmin, true, 'the list still counts');
});
