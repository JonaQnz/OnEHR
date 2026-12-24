import axios from 'axios';
import type { ConnectionAuthConnection } from 'plugin-api';

const value = (connection: ConnectionAuthConnection, key: string): string | undefined => {
  const raw = connection[key];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
};

export function keycloakSettings(connection: ConnectionAuthConnection) {
  return {
    baseUrl: value(connection, 'keycloakBaseUrl')?.replace(/\/$/, ''),
    realm: value(connection, 'keycloakRealm'),
    clientId: value(connection, 'keycloakClientId'),
    grantType: value(connection, 'keycloakGrantType') || 'password',
    adminRole: value(connection, 'keycloakAdminRole'),
  };
}

/** Marks a sign-in that failed for another reason than the person's name or password. */
const unavailable = (message: string) => Object.assign(new Error(message), { code: 'LOGIN_UNAVAILABLE' });

/**
 * A token for the server's own account or, with `credentials`, for a person
 * signing in. A person is always checked with exactly what was typed: the
 * stored account must never stand in for a missing name or password.
 */
export async function requestToken(connection: ConnectionAuthConnection, credentials?: { username: string; password: string }): Promise<{ token: string; expiresIn: number }> {
  const { baseUrl, realm, clientId, ...settings } = keycloakSettings(connection);
  if (!baseUrl || !realm || !clientId) {
    throw unavailable(`HIP / Keycloak configuration for EHRbase connection '${connection.name}' is incomplete`);
  }
  if (credentials && (!credentials.username.trim() || !credentials.password)) throw new Error('A user name and a password are required');
  const grantType = credentials ? 'password' : settings.grantType;
  const { username, password } = credentials || connection;
  if (grantType === 'password' && (!username || !password)) {
    throw new Error(`Credentials for EHRbase connection '${connection.name}' are not configured`);
  }
  const payload = new URLSearchParams({ grant_type: grantType, client_id: clientId });
  if (grantType === 'password') {
    payload.set('username', username!);
    payload.set('password', password!);
  }
  const ask = (prefix: string) => axios.post(
    `${baseUrl.replace(/\/auth$/, '')}${prefix}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/token`,
    payload.toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10_000 },
  );
  try {
    // Keycloak dropped "/auth" from its addresses with version 17; older ones, and HIP, still have it.
    const response = await ask('/auth').catch((error) => { if (error?.response?.status === 404) return ask(''); throw error; });
    const token = response.data?.access_token;
    if (typeof token !== 'string' || !token) throw new Error('Keycloak response did not contain an access token');
    return { token, expiresIn: Number(response.data?.expires_in || 300) };
  } catch (error: any) {
    const detail = error?.response?.data?.error_description || error?.message || 'Unknown error';
    const message = `Failed to obtain HIP / Keycloak token: ${detail}`;
    // Only "invalid_grant" speaks about the person; everything else is the connection or its settings.
    throw error?.response?.data?.error === 'invalid_grant' ? new Error(message) : unavailable(message);
  }
}

/** Which realm and client roles a decoded token carries. */
export function extractKeycloakRoles(claims: Record<string, unknown>, clientId: string | undefined): { realmRoles: string[]; clientRoles: string[] } {
  const realmRoles = Array.isArray((claims.realm_access as any)?.roles) ? (claims.realm_access as any).roles as string[] : [];
  const clientRoles = clientId && Array.isArray((claims.resource_access as any)?.[clientId]?.roles)
    ? (claims.resource_access as any)[clientId].roles as string[] : [];
  return { realmRoles, clientRoles };
}

/**
 * Whether a login becomes ADMIN: a role named like "admin" on the token, or
 * a match in the admin list (FORMS_HIP_ADMIN_EMAILS). onEHR cannot define
 * its own admin role inside Keycloak, so the list is the explicit override.
 * With `adminRole` set, only the role of exactly that name counts, so that a
 * role like "administrative-staff" does not make anyone an administrator.
 */
export function determineHipAdminAccess(input: { realmRoles: string[]; clientRoles: string[]; email?: string; subject: string; username: string; allowlist: readonly string[]; adminRole?: string }): { isAdmin: boolean; tokenGrantsAdmin: boolean; allowlistGrantsAdmin: boolean } {
  const tokenGrantsAdmin = [...input.realmRoles, ...input.clientRoles].some((role) => (input.adminRole ? role.toLowerCase() === input.adminRole.toLowerCase() : /admin/i.test(role)));
  const allowlistGrantsAdmin = input.allowlist.length > 0 && [input.email, input.subject, input.username]
    .some((entry) => typeof entry === 'string' && input.allowlist.includes(entry.toLowerCase()));
  return { isAdmin: tokenGrantsAdmin || allowlistGrantsAdmin, tokenGrantsAdmin, allowlistGrantsAdmin };
}
