# Credential hygiene audit

- Date: 2026-12-29

## Method

Scan command:

```
node scripts/secret-scan.js --history --allowlist scripts/secret-scan-allowlist.json
```

Rules (ids are the values the scanner reports):

| id | description |
| --- | --- |
| private-key | PEM private key header |
| aws-access-key | AWS access key id |
| github-token | GitHub personal access or app token |
| llm-api-key | LLM provider API key |
| slack-token | Slack bot, app, user or refresh token |
| url-credentials | Password embedded in a URL |
| json-secret-field | Secret-looking JSON field with a literal value |
| env-secret-assignment | Secret-looking environment or compose assignment |

Redaction: this audit reports only paths, line numbers, rule ids, commit ids, counts and
same-value group ids. Matched values are never reported - not as values, hashes, prefixes
or lengths. The scanner keeps matched values in a non-enumerable property so they cannot be
serialised by accident.

Placeholders the scanner ignores by design: empty values, `***`, `$`/`${` references,
`process.env` references, and the literal words changeme, placeholder, `<redacted>`,
example and xxx. The translation files name the password field, so the exact pair
`Passwort` / `Password` is ignored too; any other value next to that key is a finding.

## Tracked files

Tree scan of the tracked files, after the allowlist:

| path | rule | findings | class | reason |
| --- | --- | --- | --- | --- |
| README.md | env-secret-assignment | 1 | doc-example | placeholder example value in documentation |
| apps/api/tests/http/hardening.test.js | url-credentials | 1 | test-fixture | invented address that the server has to refuse |
| apps/api/tests/http/health.test.js | url-credentials | 1 | test-fixture | synthetic connection string of the health endpoint test |
| docker-compose.ehrbase-test.yml | env-secret-assignment | 7 | dev-default | local EHRbase test stack |
| docker-compose.yml | env-secret-assignment | 2 | dev-default | local development stack (Postgres/EHRbase containers) |
| docker-compose.yml | url-credentials | 1 | dev-default | local development stack (Postgres/EHRbase containers) |
| docs/authentication.md | env-secret-assignment | 1 | doc-example | placeholder example value in documentation |
| docs/scripting-integration.md | env-secret-assignment | 1 | doc-example | placeholder example value in documentation |
| packages/formbuilder-plugin-outbox/tests/outbox.test.js | url-credentials | 1 | test-fixture | invented address that the plugin has to refuse |
| project.yaml | env-secret-assignment | 1 | dev-default | documented default account of a tool, for TEST only |
| tests/deploy/smoke-test.test.js | env-secret-assignment | 1 | test-fixture | synthetic credential of the smoke-test unit test |

Total: 18 findings in 11 path/rule pairs. 0 unclassified after the allowlist - proven by
`apps/api/tests/secret-scan-tree.test.js`, which re-runs the tree scan and the allowlist on
every test run. The deployment stack reads credentials from environment variables.
See [deployment configuration](../deployment.md#environment-variables) for defaults.

Limitation: the allowlist matches by path + rule, not by line or group. A new credential
added to an already-allowlisted path with an already-allowlisted rule would be hidden, so
those paths stay under review whenever they change. The test also asserts that no entry
covers `compose.yaml`, runtime config (`apps/data/`, `.data/`), env files or this document.

## Git history

The history of this repository begins with 1.0.0-beta.1. The command above scans all of it; there is nothing in it
beyond the findings in the tracked files. Runtime configuration (`apps/data/config.json`, `.data/config.json`) has never been
part of it and is git-ignored.

## Build context and images

`.dockerignore` keeps secrets out of the build context and therefore out of every image:

- `.env` and `**/.env` / `**/.env.*` (with `!**/.env.example`);
- `data` and `.data` at the context root, plus `**/data/config.json` and `**/.data`;
- `docker-compose*.yml`, so no local stack file is ever copied;
- `**/docs` and `**/*.md`, so documentation examples are excluded;
- the key material patterns `**/*.pem` and `**/*.key` (lines 23-31).

The production `Dockerfile` (TEST/PROD): the build stage runs `COPY . .` and the runtime
stage runs `COPY --from=build /app /app`, so the image holds every tracked file that passes
`.dockerignore`. From the table above, the only allowlisted findings that reach that image
are the test fixtures (`apps/api/tests/http/health.test.js`,
`tests/deploy/smoke-test.test.js`), the two tests with invented addresses and `project.yaml`. The compose-file and documentation findings do not
reach it.

`Dockerfile.api` additionally copies `node_modules`, `apps/api` and the `packages/*`
directories from the build stage into its runtime; it inherits the same `.dockerignore`
exclusions, so the same files are the only allowlisted findings present
there. `Dockerfile.web` was removed as unused.

`compose.yaml` uses `${VAR}` references only. Its database password default inside the
`${ONEHR_DB_PASSWORD:-...}` form is reachable on the internal compose network only, not
publicly. Recommended: set `ONEHR_DB_PASSWORD` explicitly in the CI/CD
environment settings rather than relying on that default; the default value is deliberately
not repeated here.

## Environment configuration

Credentials never live in tracked files. They come from:

- environment variables, documented in `apps/api/.env.example`;
- the untracked runtime config in `DATA_DIR`, templated by
  `apps/data/config.example.json` (copy it to `apps/data/config.json` locally);
- the "Configuration & secrets" note in `README.md`.

Runtime `data/config.json` and `.env` files are untracked and git-ignored.

## When a credential was committed after all

Treat it as exposed, even if the commit is removed again.

1. Change it in the issuing service. For an EHRbase container that is its `SECURITY_AUTHPASSWORD` environment setting; restart
   the container afterwards.
2. Put the new value only into the untracked runtime config or the deployment settings of each instance that uses it. In
   OnEHR, open **Settings → EHRbase Connections**, update **Service password**, and select **Save Configuration**.
   Never put it into git or a chat.

## Out of scope

The literal dev-default passwords in `docker-compose*.yml` stay as they are: they belong to
local development stacks, and those files are excluded from every image.
