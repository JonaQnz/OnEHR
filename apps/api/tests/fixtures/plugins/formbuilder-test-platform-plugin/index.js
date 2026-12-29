'use strict';
// Stands in for a plugin that connects onEHR to a platform. The connection of
// a test says itself what the platform answers: `signIn(credentials)`.
module.exports = {
  manifest: {
    id: 'test-platform', version: '1.0.0', apiVersion: '1.0', name: 'Test-Plattform', description: 'Nur für Tests.',
    extensionPoints: ['connection'], permissions: ['network:request'],
  },
  activate(context) {
    context.registerConnectionAuthProvider({
      id: 'platform-keycloak',
      displayName: 'Test-Plattform',
      fields: [
        { key: 'keycloakBaseUrl', label: 'Token-URL', type: 'url', required: true },
        { key: 'keycloakRealm', label: 'Realm', required: true },
        { key: 'keycloakClientId', label: 'Client-ID', required: true },
        { key: 'mappingBaseUrl', label: 'Mapping-Service-URL', type: 'url' },
      ],
      createRequestConfig: async () => ({ headers: { Authorization: 'Bearer test' } }),
      authenticateLogin: async (connection, credentials) => connection.signIn(credentials),
      createFhirPatient: async () => ({ fhirPatientId: 'p1', resource: {} }),
    });
  },
};
