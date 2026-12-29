const assert = require('node:assert/strict');
const test = require('node:test');
const { deriveAuthMode } = require('../dist/middleware/auth');

// QA review finding: 4 route files (formLaunchRoutes, formSessionRoutes,
// compositionSessionRoutes, scriptConnectorRoutes) independently checked
// `authSource === 'oidc'` to decide authMode 'platform' vs 'local'. The real
// platform login flow (userAuthService.ts's loginThroughConnection) always sets
// authSource to 'plugin:platform-keycloak', never 'oidc' - so every real
// such clinician silently got authMode: 'local' everywhere
// that flowed (n8n workflows, plugins, script connectors). Now one
// shared helper, so this can't drift back apart across 4 files again.
test('a login through the platform (authSource "plugin:platform-keycloak") resolves to authMode "platform"', () => {
  assert.equal(deriveAuthMode('plugin:platform-keycloak'), 'platform');
});

test('a local Forms-managed account resolves to authMode "local"', () => {
  assert.equal(deriveAuthMode('local'), 'local');
});

test('a generic oidc identity resolves to authMode "local", not "platform"', () => {
  // This is the exact bug: the old check treated 'oidc' as the platform, which is
  // wrong in the other direction too - a generic OIDC identity provider
  // is not the platform sign-in this flag exists to signal.
  assert.equal(deriveAuthMode('oidc'), 'local');
});

test('a form-launch identity resolves to authMode "local"', () => {
  assert.equal(deriveAuthMode('launch'), 'local');
});

test('an undefined authSource (no principal) resolves to authMode "local"', () => {
  assert.equal(deriveAuthMode(undefined), 'local');
});

test('the sign-in method of any connection plugin resolves to authMode "platform"', () => {
  assert.equal(deriveAuthMode('plugin:some-other-method'), 'platform');
});
