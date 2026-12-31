import { msg, t } from 'core';
import type { ConnectionAuthConnection, ConnectionAuthHost, ConnectionAuthProvider, ConnectionFhirPatientResult, ConnectionLoginIdentity } from 'plugin-api';
import { connectionAuthPackage, pluginRegistry } from '../plugins/pluginRegistry';
import { getActiveEhrbaseConnection, getConfig, setReadableConnectionFields, type EhrbaseConnection } from './configService';
import { logIntegrationCall } from './integrationCallLogService';

export interface EhrbaseRequestConfig {
  ehrbaseUrl: string;
  headers: Record<string, string>;
  auth?: { username: string; password: string };
  connection: EhrbaseConnection;
}

export type FhirPatientCreationResult = ConnectionFhirPatientResult;

/**
 * How onEHR authenticates against EHRbase for one connection. The core ships
 * only "none" and HTTP Basic Auth, so onEHR runs against a plain EHRbase on
 * its own. Everything else is a plugin that registers a ConnectionAuthProvider.
 */
export type EhrbaseConnectionAuthPlugin = ConnectionAuthProvider;

function cleanUrl(value: string): string {
  const url = value.trim().replace(/\/$/, '');
  if (!url) throw new Error('EHRbase URL is not configured');
  return url;
}

const nonePlugin: ConnectionAuthProvider = { id: 'none', displayName: msg('Keine Authentisierung'), async createRequestConfig() { return { headers: {} }; } };
const basicPlugin: ConnectionAuthProvider = {
  id: 'basic', displayName: 'HTTP Basic Auth',
  async createRequestConfig(connection) {
    if (!connection.username || !connection.password) throw new Error(`Credentials for EHRbase connection '${connection.name}' are not configured`);
    return { headers: {}, auth: { username: connection.username, password: connection.password } };
  },
};
const BUILT_IN: Record<string, ConnectionAuthProvider> = { none: nonePlugin, basic: basicPlugin };

export class ConnectionAuthUnavailableError extends Error {
  constructor(public readonly authPlugin: string, connectionName: string) {
    const plugin = connectionAuthPackage(authPlugin);
    super(plugin
      ? t('Die Verbindung „{connectionName}“ meldet sich mit „{authPlugin}“ an. Dafür muss das Plugin „{plugin}“ eingeschaltet sein.', { connectionName, authPlugin, plugin: plugin.label ? t(plugin.label) : plugin.packageName })
      : t('Die Verbindung „{connectionName}“ meldet sich mit „{authPlugin}“ an. Dafür muss ein Plugin mit dieser Anmeldeart installiert und eingeschaltet sein.', { connectionName, authPlugin }));
    this.name = 'ConnectionAuthUnavailableError';
  }
}

export function findConnectionAuthProvider(id: string): ConnectionAuthProvider | undefined {
  return BUILT_IN[id] || pluginRegistry.getConnectionAuthProvider(id);
}

setReadableConnectionFields((id) => (findConnectionAuthProvider(id)?.fields || []).filter((field) => field.type !== 'secret').map((field) => field.key));

/** Every authentication method available right now: built in plus switched-on plugins. */
export function listConnectionAuthProviders(): ConnectionAuthProvider[] {
  return [nonePlugin, basicPlugin, ...pluginRegistry.listConnectionAuthProviders()];
}

export function connectionAuthProvider(connection: EhrbaseConnection): ConnectionAuthProvider {
  const provider = findConnectionAuthProvider(connection.authPlugin);
  if (!provider) throw new ConnectionAuthUnavailableError(connection.authPlugin, connection.name);
  return provider;
}

export function connectionAuthHost(): ConnectionAuthHost {
  return {
    adminIdentities: getConfig().platformAdminIdentities || [],
    logIntegrationCall: (entry) => { void logIntegrationCall(entry as any); },
  };
}

export function clearConnectionTokens() {
  for (const provider of listConnectionAuthProviders()) provider.clearCache?.();
}

/** Kept for callers that index by id; resolves plugins at lookup time. */
export const ehrbaseConnectionAuthPlugins: Record<string, ConnectionAuthProvider | undefined> = new Proxy({} as Record<string, ConnectionAuthProvider | undefined>, {
  get: (_target, key) => typeof key === 'string' ? findConnectionAuthProvider(key) : undefined,
});

/** Whether people can sign in to onEHR through the active connection. */
export function activeConnectionSupportsLogin(): boolean {
  const connection = getActiveEhrbaseConnection();
  return typeof findConnectionAuthProvider(connection.authPlugin)?.authenticateLogin === 'function';
}

export async function authenticateThroughConnection(username: string, password: string): Promise<ConnectionLoginIdentity> {
  const connection = getActiveEhrbaseConnection();
  const provider = connectionAuthProvider(connection);
  if (!provider.authenticateLogin) throw new Error('The active system connection does not offer a login');
  const identity = await provider.authenticateLogin(connection as ConnectionAuthConnection, { username, password }, connectionAuthHost());
  if (connectionOfIssuer(identity.issuer) !== provider.id) {
    throw Object.assign(new Error(`The sign-in method '${provider.id}' must name itself in the issuer`), { code: 'LOGIN_UNAVAILABLE' });
  }
  return identity;
}

/**
 * The sign-in method that vouches for an account: the issuer reads `<id of the method>:<address>`.
 * Undefined for accounts of onEHR itself and for single sign-on, whose issuer is a web address.
 */
export function connectionOfIssuer(issuer: string): string | undefined {
  const id = /^([a-z][\w.-]*):./i.exec(issuer)?.[1];
  return id && !['http', 'https', 'forms'].includes(id.toLowerCase()) ? id : undefined;
}

export async function getEhrbaseRequestConfig(connection = getActiveEhrbaseConnection()): Promise<EhrbaseRequestConfig> {
  const authConfig = await connectionAuthProvider(connection).createRequestConfig(connection as ConnectionAuthConnection);
  return { ehrbaseUrl: cleanUrl(connection.url), headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authConfig.headers }, ...(authConfig.auth ? { auth: authConfig.auth } : {}), connection };
}

export async function getActiveEhrbaseBearerToken(): Promise<string> {
  const config = await getEhrbaseRequestConfig();
  const header = config.headers.Authorization;
  if (!header?.startsWith('Bearer ')) throw new Error('The active EHRbase connection does not use bearer authentication');
  return header.slice('Bearer '.length);
}

/** A ready-to-send `Authorization` header value for the active EHRbase
 * connection, covering both bearer tokens and Basic Auth, or
 * `undefined` for the `none` plugin. For handing a pre-resolved header to
 * plugin action handlers that need to call EHRbase themselves, so they don't
 * need their own copy of the connection-plugin/credential logic. */
export async function resolveActiveEhrbaseAuthorizationHeader(): Promise<string | undefined> {
  const config = await getEhrbaseRequestConfig();
  if (config.headers.Authorization) return config.headers.Authorization;
  if (config.auth) return `Basic ${Buffer.from(`${config.auth.username}:${config.auth.password}`).toString('base64')}`;
  return undefined;
}
