import axios from 'axios';
import { decodeJwt } from 'jose';
import type { ConnectionAuthConnection, ConnectionAuthProvider, FormBuilderPlugin } from 'plugin-api';
import { buildIsikPatientResource } from './isikPatient';
import { determineHipAdminAccess, extractKeycloakRoles, keycloakSettings, requestToken } from './keycloak';
import { fetchHipMappings, mappingServiceAddress } from './mappings';

export { buildIsikPatientResource } from './isikPatient';
export { determineHipAdminAccess, extractKeycloakRoles } from './keycloak';

export const HIP_PROVIDER_ID = 'hip-keycloak';

/** The system the FHIR connector uses for the openEHR EHR id it links to a created Patient. */
const EHR_LINK_IDENTIFIER_SYSTEM = 'ehrbase://love.is.in.the.ehr';

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/** EHRbase and the FHIR connector accept the same bearer token (same realm and client). */
async function bearerToken(connection: ConnectionAuthConnection): Promise<string> {
  const cached = tokenCache.get(connection.id);
  if (cached && Date.now() < cached.expiresAt - 10_000) return cached.token;
  const result = await requestToken(connection);
  tokenCache.set(connection.id, { token: result.token, expiresAt: Date.now() + result.expiresIn * 1000 });
  return result.token;
}

function bearerHeaders(token: string) {
  const value = `Bearer ${token}`;
  return { Authorization: value };
}

function describeFhirError(error: any): string {
  const issues = error?.response?.data?.issue;
  const diagnostics = Array.isArray(issues)
    ? issues.map((issue: any) => issue.diagnostics || issue.details?.text || issue.code).filter(Boolean).join('; ')
    : undefined;
  const status = error?.response?.status;
  return [status ? `HTTP ${status}` : undefined, diagnostics || error?.message].filter(Boolean).join(': ');
}

export const hipConnectionProvider: ConnectionAuthProvider = {
  id: HIP_PROVIDER_ID,
  displayName: 'HIP / Keycloak OAuth2',
  description: 'onEHR holt sich bei Keycloak ein Token und meldet sich damit an der EHRbase der HIP an.',
  fields: [
    { key: 'keycloakBaseUrl', label: 'Keycloak-URL', type: 'url', required: true, placeholder: 'https://keycloak.example.org' },
    { key: 'keycloakRealm', label: 'Realm', required: true },
    { key: 'keycloakClientId', label: 'Client-ID', required: true },
    { key: 'keycloakGrantType', label: 'Grant-Typ', placeholder: 'password' },
    { key: 'keycloakAdminRole', label: 'Administrator-Rolle', description: 'Wer in Keycloak genau diese Rolle hat, wird in onEHR Administrator. Leer: Keine Rolle zählt, dann entscheidet allein die Liste FORMS_HIP_ADMIN_EMAILS auf dem Server.' },
    { key: 'fhirBaseUrl', label: 'FHIR-Connector-URL', type: 'url', description: 'Für Patientenanlage, FHIR-Prüfung und Probelauf.' },
    { key: 'fhirPatientProfile', label: 'ISiK-Patientenprofil', type: 'url' },
    { key: 'mappingBaseUrl', label: 'Mapping-Service-URL', type: 'url', description: 'Liefert die Liste der Umwandlungen für die Seite „FHIR-Mappings“. onEHR liest dort nur.' },
  ],
  clearCache() { tokenCache.clear(); },
  async createRequestConfig(connection) {
    return { headers: bearerHeaders(await bearerToken(connection)) };
  },
  async listMappings(connection) {
    const address = mappingServiceAddress(connection);
    return fetchHipMappings(address, bearerHeaders(await bearerToken(connection)));
  },
  async createFhirPatient(connection, values, host) {
    const fhirBaseUrl = typeof connection.fhirBaseUrl === 'string' ? connection.fhirBaseUrl.trim().replace(/\/$/, '') : '';
    if (!fhirBaseUrl) throw new Error(`FHIR base URL for connection '${connection.name}' is not configured`);
    const token = await bearerToken(connection);
    const { resource } = buildIsikPatientResource(connection, values);
    const url = `${fhirBaseUrl}/fhir/R4/Patient`;
    try {
      const response = await axios.post(url, resource, {
        headers: { ...bearerHeaders(token), 'Content-Type': 'application/fhir+json' }, timeout: 20_000,
      });
      const data = response.data as Record<string, unknown>;
      const identifiers = Array.isArray(data.identifier) ? data.identifier as Array<Record<string, unknown>> : [];
      const ehrLink = identifiers.find((entry) => entry.system === EHR_LINK_IDENTIFIER_SYSTEM);
      const ehrId = typeof ehrLink?.value === 'string' ? ehrLink.value : undefined;
      host.logIntegrationCall({
        protocol: 'fhir', resourceType: 'Patient', operation: 'create', method: 'POST', url,
        requestBody: resource, responseBody: data, statusCode: response.status, success: true,
        ...(ehrId ? { ehrId } : {}), fhirPatientId: String(data.id),
      });
      return { fhirPatientId: String(data.id), ...(ehrId ? { ehrId } : {}), resource: data };
    } catch (error: any) {
      host.logIntegrationCall({
        protocol: 'fhir', resourceType: 'Patient', operation: 'create', method: 'POST', url,
        requestBody: resource, responseBody: error?.response?.data, statusCode: error?.response?.status,
        success: false, errorMessage: describeFhirError(error),
      });
      throw new Error(`Failed to create FHIR Patient on '${connection.name}': ${describeFhirError(error)}`);
    }
  },
  async authenticateLogin(connection, credentials, host) {
    // Keycloak decides. The token only establishes an onEHR session and never reaches the browser.
    const result = await requestToken(connection, credentials);
    let claims: Record<string, unknown> = {};
    try { claims = decodeJwt(result.token); } catch { /* an opaque token still proves the login */ }
    const { baseUrl, realm, clientId, adminRole } = keycloakSettings(connection);
    const subject = typeof claims.sub === 'string' && claims.sub ? claims.sub : credentials.username;
    const email = typeof claims.email === 'string' ? claims.email : undefined;
    const { realmRoles, clientRoles } = extractKeycloakRoles(claims, clientId);
    const access = determineHipAdminAccess({ realmRoles, clientRoles, email, subject, username: credentials.username, allowlist: host.adminIdentities, adminRole });
    if (!adminRole && !access.isAdmin && [...realmRoles, ...clientRoles].some((role) => /admin/i.test(role))) {
      console.warn('[AUTH][HIP] Someone with an admin-like Keycloak role signed in without administrator rights, because the connection names no "Administrator-Rolle".');
    }
    return {
      issuer: `hip-keycloak:${baseUrl}/realms/${realm}`,
      subject,
      displayName: typeof claims.name === 'string' ? claims.name : typeof claims.preferred_username === 'string' ? claims.preferred_username : credentials.username,
      ...(email ? { email } : {}),
      roles: access.isAdmin ? ['ADMIN'] : ['USER'],
    };
  },
};

const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'hip',
    version: '1.0.0',
    apiVersion: '1.0',
    name: 'HIP-Integration',
    description: 'Keycloak-Anmeldung an der HIP-EHRbase, Login mit HIP-Konten und ISiK-Patientenanlage über FHIR.',
    extensionPoints: ['connection'],
    permissions: ['network:request', 'patient:read', 'ehrbase:read', 'ehrbase:write'],
  },
  activate(context) {
    context.registerConnectionAuthProvider(hipConnectionProvider);
  },
};

export default plugin;
