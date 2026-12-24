# Forms authentication and user management

Forms owns application authentication, authorization and its opaque server-side session. System connection plugins own only their target-system credentials. The active EHRbase or HIP connection is never a Forms browser session.

## Bootstrap the first administrator

Before the first start with local authentication, set these environment variables once:

```text
FORMS_BOOTSTRAP_ADMIN_USERNAME=admin-name
FORMS_BOOTSTRAP_ADMIN_PASSWORD=a-long-unique-password-of-at-least-12-characters
FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME=Forms Administrator
FORMS_BOOTSTRAP_ADMIN_EMAIL=admin-name@example.com
```

`FORMS_BOOTSTRAP_ADMIN_EMAIL` is optional and only sets the account's contact email; it is never used as the login username (usernames may not contain `@`).

## Granting admin in HIP / Keycloak mode

In `USER_AUTH_MODE=hip`, Forms accounts are shadow users created from a successful Keycloak login (see Modes below) - there is no local password to bootstrap. EHRbase/Keycloak generally has no notion of "Forms admin" role, so two mechanisms decide it, checked on **every** HIP login (not just the first):

1. **The administrator role of the connection.** Enter the exact name of a Keycloak role as **Administrator-Rolle** on the connection (Settings). Whoever has it in the access token, in `realm_access.roles` or in this connection's `resource_access[client_id]`, is granted ADMIN; upper and lower case do not matter. Without a name no role counts. Earlier versions then accepted every role containing "admin", also `administrative-staff`: name the role, or use the list below, before you update or switch to HIP. Otherwise the accounts lose their administrator rights with the next login.
2. **`FORMS_HIP_ADMIN_EMAILS`** - a comma-separated, case-insensitive allowlist of emails (or Keycloak subjects/usernames) that are always granted ADMIN on HIP login, regardless of what the token itself claims:

```text
FORMS_HIP_ADMIN_EMAILS=admin@example.com,another-admin@example.com
```

Roles are re-synced from these two sources on every login, so removing an identity from the allowlist (and it not having the administrator role) demotes it back to USER on its next login. Role changes are logged as `user.role-changed` audit events with `source: "hip-keycloak-login"`. If someone with an admin-like role signs in and the connection names no administrator role, the API log says so in an `[AUTH][HIP]` line.

The API creates the account only when no ADMIN role exists. It hashes the password with Argon2id and does not log it. Remove `FORMS_BOOTSTRAP_ADMIN_PASSWORD` after the first successful start; subsequent administrators are managed in **Users**.

The existing `LOCAL_AUTH_USERNAME` and `LOCAL_AUTH_PASSWORD` are accepted only as a one-time compatibility bootstrap source. They are no longer checked for every login.

The normal policy requires 12 characters. A shorter password is accepted only for an explicit bootstrap outside production, so a local demo can be set up without weakening password changes or user administration.

## Modes

`USER_AUTH_MODE=local` (default) uses Forms accounts. `USER_AUTH_MODE=hip` displays a username/password login and asks the active HIP / Keycloak system-connection plugin for a Keycloak token. A successful token response creates or resolves a local shadow user by the plugin's stable `issuer + subject`; the token is discarded and never reaches the browser. No separate HIP issuer, discovery, callback URL or client configuration exists in Forms. `disabled-development-only` is accepted only outside production and must never be used for deployments.

`SESSION_LIFETIME_MINUTES` (default: 480) is the time without activity after which a session ends. Every request extends it. Whoever keeps working still enters the password again 12 hours after signing in, or after `SESSION_LIFETIME_MINUTES` if that is longer: HIP roles are only read at sign-in, so a role taken away there takes effect then at the latest.

When a session ends while someone is working, the web app asks for the password on top of the page. The page behind it keeps what was entered, and requests that were refused meanwhile are sent again. If someone else signs in there, the page starts afresh and nothing of the first person is sent.

## Security properties

- Browser cookie: opaque random token, `HttpOnly`, `SameSite=Lax`, `Path=/`. It is `Secure` as soon as the browser signs in over HTTPS; `SESSION_COOKIE_SECURE=true` or `false` overrides that.
- The database and the audit log only hold a SHA-256 hash of the token. Neither they nor a backup are enough to take over a session. Sessions from versions that stored the token itself are no longer valid, so everyone signs in once after the update.
- Failed logins are limited per user name and address (10 in 15 minutes) and per address (100). Behind a reverse proxy set `TRUST_PROXY` to the number of proxies, otherwise all visitors count as one address. `compose.yaml` sets it to 1.
- Passwords use Argon2id; hashes and tokens are never returned by APIs or put in plugin/browser contexts.
- Deactivating a user and resetting a password revoke all active sessions.
- A person signing in is checked with exactly the name and password they typed, always with Keycloak's `password` grant. The account stored on the connection for the server's own requests never stands in for a missing name or password, whatever grant type the connection uses.
- Only Keycloak's `invalid_grant` counts as a wrong password. If Keycloak cannot be reached or refuses the client itself, the login answers 503, says so, and does not count towards the brake on password guessing. Plugins report this with an error that has `code: 'LOGIN_UNAVAILABLE'`.
- HIP credentials are checked only by the active HIP / Keycloak system plugin. The returned access token is not persisted, exposed to the browser or forwarded to Forms plugins.
- In the built app a Content Security Policy only allows scripts from onEHR's own address. HTML that arrives with a form or a value cannot run code, and form scripts run in a worker without network access. The policy comes from the API, so it applies when the API serves the web app (`WEB_DIST_DIR`), not to the Vite development server.
- `config.json` is written with mode 0600 and replaced atomically.
- Audit events cover authentication and user administration. Target-system authentication remains inside the relevant system connection plugin.

## Single sign-on (OpenID Connect)

`formbuilder-plugin-sso` adds a button to the sign-in page that leads to the identity service of the organisation (Microsoft Entra ID, Keycloak, Authentik, Okta, …). Name and password keep working next to it; keep at least one local administrator for the day the service is away.

1. Register onEHR as a web application at the service.
2. Switch the plugin on and enter issuer, client ID, client secret and the address people open onEHR at. *Verbindung prüfen* names the redirect address to register: `https://<onEHR>/api/auth/sso/oidc/callback`.
3. Choose who may come in. By default only the listed groups can; letting in every account of the service is a separate choice and refused for services where anyone can register.
4. Optionally name administrator groups or people. These rules then decide at every sign-in. Without them, roles are given in onEHR. An e-mail address only counts if the service marks it as verified.

How it works: authorization code flow with PKCE (S256), `state` bound to an `HttpOnly` cookie of the browser that began, `nonce`, and an ID token whose signature, issuer, audience and expiry are checked against the published keys. The access token is not kept. An account is identified by issuer and subject only: a matching e-mail address never takes over an existing account. Signing out ends the onEHR session, not the one at the service. Removing someone at the service stops their next sign-in; to end a running session at once, deactivate the user in onEHR.

Other sign-in services are plugins through the `login` extension point (`registerLoginProvider`). The host creates and checks `state`, `nonce` and the PKCE verifier, builds the redirect address from the configured one (never from the request) and creates the session; the plugin only talks to the service.
