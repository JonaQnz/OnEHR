import { msg, t } from 'plugin-api';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { ConnectionLoginIdentity, FormBuilderPlugin, LoginProvider, PluginActivationContext } from 'plugin-api';

export interface SsoSettings {
  issuer?: string; clientId?: string; clientSecret?: string; publicUrl?: string; label?: string; scope?: string;
  access?: string; allowedGroups?: string; adminGroups?: string; adminUsers?: string; groupsClaim?: string;
}
interface Discovery {
  issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

const PROVIDER_ID = 'oidc';
const TIMEOUT_MS = 8_000;
const DISCOVERY_MS = 10 * 60_000;
/** Signed with the key of the service. Never "none", never HS256, which only proves knowledge of the client secret. */
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];
/** Anyone in the world can have an account there. */
const PUBLIC_ISSUERS = /^https:\/\/(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com\/9188040d-6c67-4c5b-b112-36a304b66dad)(\/|$)/i;

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const list = (value: unknown) => text(value).split(/[\n,;]+/).map((entry) => entry.trim()).filter(Boolean);
const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

/** HTTPS, or a service on this very machine. */
function webAddress(value: string, name: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(t('{name}: Das ist keine gültige Adresse.', { name })); }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error(t('{name}: Die Adresse muss mit https:// beginnen.', { name }));
  if (url.username || url.password) throw new Error(t('{name}: Die Adresse darf keine Zugangsdaten enthalten.', { name }));
  return value;
}

export function problemOf(settings: SsoSettings): string | undefined {
  const missing = ([['issuer', t('Aussteller')], ['clientId', t('Client-ID')], ['publicUrl', t('Adresse von onEHR')]] as const).filter(([key]) => !text(settings[key])).map(([, name]) => name);
  if (missing.length) return t('Es fehlt noch: {missing}.', { missing: missing.join(', ') });
  try { webAddress(text(settings.issuer), t('Aussteller')); webAddress(text(settings.publicUrl), t('Adresse von onEHR')); } catch (error) { return (error as Error).message; }
  if (settings.access === 'all') return PUBLIC_ISSUERS.test(text(settings.issuer)) ? t('Bei diesem Anbieter kann sich jeder ein Konto anlegen. Bitte den Zugang auf Gruppen oder eingetragene Personen beschränken.') : undefined;
  if (!list(settings.allowedGroups).length && !list(settings.adminGroups).length && !list(settings.adminUsers).length) return t('Bitte festlegen, welche Gruppen sich anmelden dürfen.');
  return undefined;
}

async function getJson<T>(url: string, what: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch (error) { throw coded('LOGIN_UNAVAILABLE', t('{what} ist nicht erreichbar ({code}).', { what, code: (error as { cause?: { code?: string } }).cause?.code || (error as Error).name })); }
  const body = await response.json().catch(() => undefined) as (T & { error?: unknown }) | undefined;
  if (response.status >= 500) throw coded('LOGIN_UNAVAILABLE', t('{what} antwortet mit Status {status}.', { what, status: response.status }));
  if (!response.ok || !body) throw new Error(t('{what} antwortet mit Status {status}{value}.', { what, status: response.status, value: typeof body?.error === 'string' ? ` (${body.error.slice(0, 80)})` : '' }));
  return body;
}

/** A claim by name, or by path as in Keycloak's `realm_access.roles`. Names of claims may contain dots themselves. */
export function groupsOf(claims: Record<string, unknown>, path: string): string[] {
  const value = path in claims ? claims[path] : path.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), claims);
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter((entry): entry is string => typeof entry === 'string');
}

/** Who may come in, and as what. Without rules for administrators the roles stay as given in onEHR. */
export function admit(settings: SsoSettings, person: { subject: string; verifiedEmail?: string; groups: readonly string[] }): { roles?: string[] } | undefined {
  const inAny = (names: string[]) => names.some((name) => person.groups.includes(name));
  const adminUsers = list(settings.adminUsers).map((entry) => entry.toLowerCase());
  const adminGroups = list(settings.adminGroups);
  const admin = inAny(adminGroups) || adminUsers.includes(person.subject.toLowerCase()) || Boolean(person.verifiedEmail && adminUsers.includes(person.verifiedEmail.toLowerCase()));
  if (!admin && settings.access !== 'all' && !inAny(list(settings.allowedGroups))) return undefined;
  return adminGroups.length || adminUsers.length ? { roles: [admin ? 'ADMIN' : 'USER'] } : {};
}

export function createProvider(getSettings: () => SsoSettings): LoginProvider & { discover(): Promise<Discovery> } {
  let known: { issuer: string; at: number; discovery: Discovery; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

  async function service() {
    const issuer = text(getSettings().issuer);
    if (known?.issuer === issuer && Date.now() - known.at < DISCOVERY_MS) return known;
    const discovery = await getJson<Discovery>(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, t('Der Anmeldedienst'));
    if (text(discovery.issuer).replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) throw new Error(t('Der Anmeldedienst nennt sich „{text}“. Bitte genau diese Adresse als Aussteller eintragen.', { text: text(discovery.issuer).slice(0, 200) }));
    for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) webAddress(text(discovery[key]), key);
    if (discovery.userinfo_endpoint) webAddress(discovery.userinfo_endpoint, 'userinfo_endpoint');
    return known = { issuer, at: Date.now(), discovery, keys: createRemoteJWKSet(new URL(discovery.jwks_uri), { timeoutDuration: TIMEOUT_MS }) };
  }

  return {
    id: PROVIDER_ID,
    displayName: 'Single Sign-on (OpenID Connect)',
    discover: async () => { known = undefined; return (await service()).discovery; },
    config() {
      const settings = getSettings();
      return problemOf(settings) ? undefined : { label: text(settings.label) || t('Mit Konto der Einrichtung anmelden'), publicUrl: text(settings.publicUrl) };
    },
    async begin({ redirectUri, state, nonce, codeChallenge }) {
      const settings = getSettings();
      const url = new URL((await service()).discovery.authorization_endpoint);
      const scope = new Set(['openid', ...(text(settings.scope) || 'profile email').split(/\s+/)]);
      for (const [name, value] of Object.entries({
        response_type: 'code', client_id: text(settings.clientId), redirect_uri: redirectUri, scope: [...scope].join(' '), state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256',
      })) url.searchParams.set(name, value);
      return url.toString();
    },
    async complete({ redirectUri, params, nonce, codeVerifier }): Promise<ConnectionLoginIdentity> {
      const settings = getSettings();
      const { discovery, keys } = await service();
      const clientId = text(settings.clientId);
      const secret = text(settings.clientSecret);
      if (!params.code) throw new Error(t('Der Anmeldedienst hat keinen Code geschickt.'));
      // Services that say who they are must be the one asked.
      if (params.iss && params.iss !== discovery.issuer) throw new Error(t('Die Antwort kommt von einem anderen Aussteller.'));

      const body = new URLSearchParams({ grant_type: 'authorization_code', code: params.code, redirect_uri: redirectUri, code_verifier: codeVerifier });
      const headers = new Headers({ 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' });
      const methods = discovery.token_endpoint_auth_methods_supported;
      const encoded = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
      if (secret && (!methods || methods.includes('client_secret_basic'))) headers.set('Authorization', `Basic ${Buffer.from(`${encoded(clientId)}:${encoded(secret)}`).toString('base64')}`);
      else { body.set('client_id', clientId); if (secret) body.set('client_secret', secret); }
      const tokens = await getJson<{ id_token?: string; access_token?: string }>(discovery.token_endpoint, t('Die Token-Ausgabe'), { method: 'POST', headers, body });
      if (!tokens.id_token) throw new Error(t('Der Anmeldedienst hat kein ID-Token geschickt. Bitte den Bereich „openid“ erlauben.'));

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(tokens.id_token, keys, { issuer: discovery.issuer, audience: clientId, algorithms: ALGORITHMS, clockTolerance: 60, requiredClaims: ['sub', 'exp', 'iat'] }));
      } catch (error) {
        const code = (error as { code?: string }).code || '';
        if (code === 'ERR_JWKS_TIMEOUT' || /^E[A-Z]+$/.test(code)) throw coded('LOGIN_UNAVAILABLE', t('Die Schlüssel des Anmeldedienstes sind nicht erreichbar.'));
        throw new Error(t('Das ID-Token ist ungültig ({code}).', { code: code || (error as Error).name }));
      }
      if (payload.nonce !== nonce) throw new Error(t('Das ID-Token gehört zu einer anderen Anmeldung.'));
      if ((Array.isArray(payload.aud) && payload.aud.length > 1 && !payload.azp) || (payload.azp !== undefined && payload.azp !== clientId)) throw new Error(t('Das ID-Token ist für eine andere Anwendung ausgestellt.'));

      const path = text(settings.groupsClaim) || 'groups';
      let claims: Record<string, unknown> = payload;
      if (discovery.userinfo_endpoint && tokens.access_token && (!payload.name || !groupsOf(claims, path).length)) {
        const bearer = new Headers({ Accept: 'application/json' });
        bearer.set('Authorization', `Bearer ${tokens.access_token}`);
        const more = await getJson<Record<string, unknown>>(discovery.userinfo_endpoint, t('Die Benutzerauskunft'), { headers: bearer })
          .catch((error) => { if (error.code === 'LOGIN_UNAVAILABLE') throw error; return undefined; });
        // Only about the same person; what the signed token says wins.
        if (more?.sub === payload.sub) claims = { ...more, ...payload };
      }
      const email = text(claims.email) || undefined;
      const access = admit(settings, { subject: payload.sub!, ...(email && claims.email_verified === true ? { verifiedEmail: email } : {}), groups: groupsOf(claims, path) });
      if (!access) throw coded('LOGIN_NOT_ALLOWED', t('Das Konto ist in keiner der zugelassenen Gruppen.'));
      const displayName = text(claims.name) || [text(claims.given_name), text(claims.family_name)].filter(Boolean).join(' ') || text(claims.preferred_username) || email;
      return { issuer: discovery.issuer, subject: payload.sub!, ...(displayName ? { displayName } : {}), ...(email ? { email } : {}), ...access };
    },
  };
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'sso', version: '1.0.0', apiVersion: '1.0', name: 'Single Sign-on (OpenID Connect)',
    description: msg('Anmeldung an onEHR mit dem Konto der Einrichtung.'),
    extensionPoints: ['settings', 'login'], permissions: ['network:request'],
  },
  activate(context: PluginActivationContext) {
    const getSettings = () => context.getSettings() as SsoSettings;
    const provider = createProvider(getSettings);
    context.registerLoginProvider(provider);
    context.registerSettingsPanel({
      key: 'sso-settings', panelId: 'formbuilder.sso.settings', label: 'Single Sign-on', scope: 'global', secretKeys: ['clientSecret'], actionId: 'sso.check', actionLabel: msg('Verbindung prüfen'),
      propertySchema: { type: 'object', properties: {
        issuer: { type: 'string', format: 'uri', title: msg('Aussteller (Issuer)'), group: msg('Anmeldedienst'), description: msg('Keycloak: https://…/realms/<Name>. Entra ID: https://login.microsoftonline.com/<Mandanten-ID>/v2.0') },
        clientId: { type: 'string', title: msg('Client-ID'), group: msg('Anmeldedienst') },
        clientSecret: { type: 'string', format: 'password', boundTo: 'issuer', title: msg('Client-Geheimnis'), group: msg('Anmeldedienst'), description: msg('Leer lassen, wenn die Anwendung dort als öffentlicher Client angelegt ist.') },
        scope: { type: 'string', title: msg('Bereiche (Scopes)'), default: 'profile email', group: msg('Anmeldedienst'), description: msg('„openid“ kommt immer dazu.') },
        publicUrl: { type: 'string', format: 'uri', title: msg('Adresse von onEHR'), group: 'onEHR', description: msg('So, wie sie im Browser steht, z. B. https://onehr.klinik.de') },
        label: { type: 'string', title: msg('Text des Knopfes'), default: msg('Mit Konto der Einrichtung anmelden'), group: 'onEHR' },
        access: { type: 'string', title: msg('Wer darf sich anmelden?'), default: 'groups', enum: ['groups', 'all'], enumLabels: [msg('Nur die Gruppen und Personen unten'), msg('Alle Konten dieses Anmeldedienstes')], group: msg('Zugang'), description: msg('Wer sich anmeldet, sieht Patientendaten. „Alle Konten“ nur wählen, wenn das für jedes Konto dort gelten soll.') },
        allowedGroups: { type: 'string', format: 'textarea', title: msg('Gruppen mit Zugang'), group: msg('Zugang'), description: msg('Je Zeile eine, genau wie im Anmeldedienst. Entra ID schickt meist die Objekt-ID der Gruppe.') },
        adminGroups: { type: 'string', format: 'textarea', title: msg('Gruppen mit Administratorrechten'), group: msg('Zugang'), description: msg('Sind hier oder darunter Einträge, gilt das bei jeder Anmeldung: Wer nicht passt, ist normaler Benutzer. Sonst vergeben Administratoren die Rolle in onEHR.') },
        adminUsers: { type: 'string', format: 'textarea', title: msg('Einzelne Administratoren'), group: msg('Zugang'), description: msg('E-Mail-Adresse, wenn der Anmeldedienst sie als bestätigt meldet, sonst die dortige Benutzerkennung (sub).') },
        groupsClaim: { type: 'string', title: msg('Feld mit den Gruppen'), default: 'groups', group: msg('Zugang'), description: msg('Keycloak-Rollen: realm_access.roles') },
      } },
    });
    context.registerAction('sso.check', async () => {
      const settings = getSettings();
      const failed = (message: string) => ({ errors: [{ path: 'plugin:sso', message }] });
      try {
        // The connection can be right while the rules are not finished yet.
        if (text(settings.issuer)) { webAddress(text(settings.issuer), t('Aussteller')); await provider.discover(); }
        const problem = problemOf(settings);
        if (problem) return failed(`${text(settings.issuer) ? t('Der Anmeldedienst antwortet. ') : ''}${problem}`);
        return { message: t('Der Anmeldedienst antwortet. Dort als Weiterleitungsadresse eintragen: {text}/api/auth/sso/{PROVIDER_ID}/callback', { text: text(settings.publicUrl).replace(/\/+$/, ''), PROVIDER_ID }) };
      } catch (error) { return failed((error as Error).message); }
    }, { timeoutMs: 20_000 });
  },
};
export default plugin;
