const test = require('node:test');
const assert = require('node:assert/strict');
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const { requestToken } = require('../dist/keycloak');

const connection = { id: 'k', name: 'K', url: 'https://ehr.example', authPlugin: 'hip-keycloak', username: 'svc', password: 'test-only', keycloakBaseUrl: 'https://kc.example/', keycloakRealm: 'r', keycloakClientId: 'c' };

test('finds Keycloak with and without /auth, and tries a password only once where it is refused', async (t) => {
  const asked = [];
  let current = true;
  t.mock.method(axios, 'post', async (url) => {
    asked.push(url);
    if (url.includes('/auth/') === current) throw Object.assign(new Error('x'), { response: { status: 404 } });
    return { data: { access_token: 't', expires_in: 60 } };
  });
  assert.equal((await requestToken(connection)).token, 't');
  assert.deepEqual(asked.splice(0), ['https://kc.example/auth/realms/r/protocol/openid-connect/token', 'https://kc.example/realms/r/protocol/openid-connect/token']);
  current = false;
  await requestToken({ ...connection, keycloakBaseUrl: 'https://kc.example/auth' });
  assert.deepEqual(asked.splice(0), ['https://kc.example/auth/realms/r/protocol/openid-connect/token']);
  axios.post.mock.mockImplementation(async (url) => { asked.push(url); throw Object.assign(new Error('x'), { response: { status: 401, data: { error_description: 'Invalid user credentials' } } }); });
  await assert.rejects(requestToken(connection), /Invalid user credentials/);
  assert.equal(asked.length, 1);
});
