<p align="center">
  <img src="docs/assets/onehr-logo.png" alt="OnEHR" width="360" />
</p>

<p align="center">
  Visual form builder and clinical runtime for openEHR and EHRbase.
</p>

<p align="center">
  <a href="https://codespaces.new/JonaQnz/OnEHR"><img src="https://github.com/codespaces/badge.svg" alt="Open in GitHub Codespaces" /></a>
</p>

<p align="center">
  <a href="https://github.com/JonaQnz/OnEHR/actions/workflows/ci.yml"><img src="https://github.com/JonaQnz/OnEHR/actions/workflows/ci.yml/badge.svg?branch=develop" alt="CI status" /></a>
  <a href="https://github.com/JonaQnz/OnEHR/actions/workflows/cdr.yml"><img src="https://github.com/JonaQnz/OnEHR/actions/workflows/cdr.yml/badge.svg?branch=develop" alt="Tests against EHRbase" /></a>
</p>

<p align="center">
  <a href="#try-it">Try it</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#features">Features</a> ·
  <a href="#plugins">Plugins</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="docs/deployment.md">Deployment</a>
</p>

# OnEHR

OnEHR turns openEHR templates into working clinical forms. Import a WebTemplate, arrange its fields on a canvas and publish a form that reads and writes structured data in EHRbase. Form sections can be reused across forms, codes are looked up through a FHIR terminology server, and earlier observations appear next to the fields through AQL widgets.

The web interface is in English and German, and [further languages](docs/languages.md) can be added as files. Forms can carry their texts in several languages too, taken from the openEHR template where it has them.

> [!WARNING]
> **OnEHR is a beta.** Use it with invented patients on a test system. It is not a medical device and has no clinical
> approval, and formats and interfaces can still change. What is missing is listed under [known limits](docs/limitations.md),
> what changed in the [changelog](CHANGELOG.md).

## Try it

[Open the demo in GitHub Codespaces](https://codespaces.new/JonaQnz/OnEHR), or start it on your own machine with Docker and Node.js 20 or newer:

```bash
npm run demo:start
```

Either way you get OnEHR with its own EHRbase, synthetic patients, example forms and widgets, and a sign-in without a password. Nothing has to be configured. The [demo guide](docs/demo.md) describes the content, the commands, the resources it needs and what a codespace costs.

## Product tour

### Design a reusable section

Drag fields from the template tree into rows and groups. The mobility example pairs walking distance with the time of the assessment and records the assistance required.

![OnEHR designer with the mobility WebTemplate and a two-column form](docs/assets/builder.png)

### Fill it in

Published forms open for a patient. Units, ranges and code lists come from the template. Here a script calculates the NEWS2 score while the measurements are entered.

![Vital signs form with the calculated NEWS2 score](docs/assets/runtime.png)

### See what is already known

Widgets read earlier documents through AQL and show them next to the form, as a chart, table or timeline. A row can be opened or corrected in place.

![Overview page with charts for NEWS2 and oxygen saturation, allergies and medication](docs/assets/widgets.png)

### Share a complete form

The Hub includes [thirteen example packages](examples/bundles/README.md). A package contains the form and everything it depends on. Imports are previewed first and always start as drafts.

![OnEHR Hub showing the included form packages](docs/assets/hub.png)

*All patients and values in the screenshots are invented. The interface is in English here; the texts of the example forms are German.*

**Start with the complete example:** [Stationäre Aufnahme](examples/bundles/aufnahme/README.md) is an admission form on four pages, from allergies and medication to vital signs and nursing assessment, with an invented case to play through.

## Concepts

| Term | Meaning |
| --- | --- |
| **Form section** | A reusable clinical building block such as "Diagnosis" or "Vital signs", bound to an openEHR template. It cannot be started on its own. |
| **Form** | One or more form sections arranged into pages, with widgets and shared data. This is what is started, filled in and submitted for a patient. In openEHR terms it is stored as one or more Compositions. |
| **Form package** | A single file with a form and its sections, templates, queries, widgets and terminologies, for transfer to another installation. |
| **Plugin** | An npm package that extends the server or the interface through the `plugin-api` contract. |

## Features

**Design**

- Drag-and-drop designer for openEHR WebTemplates with inspection of paths, RM types and mappings
- Validation taken from the template: ranges, precision, units, occurrences and code lists
- Repeatable groups as cards or tables, with pre-filled and script-controlled rows
- Terminology binding (ICD-10-GM, OPS, SNOMED CT, LOINC or own code lists) with search and server-side validation
- Versioned form packages with dependency check, import preview and a local review process
- Export in the `CambioForm.v1.1` format

**Runtime**

- Create, edit and view modes, autosaved drafts and version history with semantic comparison
- Drafts stay in onEHR until the form is finalized; related documents saved together as one Contribution in EHRbase
- TypeScript form scripts for calculations, conditional logic, validation and lifecycle events, run in an isolated worker
- AQL functions, sandboxed code functions and read-only data widgets
- Embedding in other applications through a [launch contract](docs/integration/form-launch-v1.md)

**Administration and security**

- Local accounts with Argon2id password hashes, optional single sign-on through OpenID Connect
- Role-based permissions, server-side sessions and an audit log
- Several EHRbase connections with separate sign-in methods; further methods can be added by plugins
- EHR_STATUS and FOLDER management, patient discovery from a connected EHRbase
- [FHIR mapping view](docs/features/fhir-mappings.md) for platforms that convert openEHR documents into FHIR

## Getting started

### Requirements

- Docker with Docker Compose, or
- Node.js 22 (at least 20), npm 9 or newer and PostgreSQL 15 for a local setup

### Run with Docker Compose

1. Clone the repository:

   ```bash
   git clone https://github.com/JonaQnz/OnEHR.git
   cd OnEHR
   ```

2. Create a `.env` file in the project root and set `FORMS_BOOTSTRAP_ADMIN_PASSWORD` to a password for the first administrator. The file is ignored by Git.

3. Start the database, API and web application:

   ```bash
   docker compose -f docker-compose.yml up --build
   ```

4. Open [http://localhost:3000](http://localhost:3000). The API reports its state at [http://localhost:3001/api/health](http://localhost:3001/api/health). Both answer on this computer only; to run OnEHR for others, see [Deployment](docs/deployment.md).

OnEHR needs an EHRbase to store clinical data. To start a local one on port 8082 and import the templates from `debug/ehrbase/templates`:

```bash
./scripts/debug-ehrbase.sh on
```

See [Local EHRbase](docs/debug-ehrbase.md) for stopping and resetting it.

### Run from source

1. Install the dependencies and build the shared packages:

   ```bash
   npm install
   npm run build:packages
   ```

2. Create the configuration and adjust `DATABASE_URL`:

   ```bash
   cp apps/api/.env.example apps/api/.env
   ```

3. Set the first administrator in `apps/api/.env`:

   ```dotenv
   FORMS_BOOTSTRAP_ADMIN_USERNAME=admin-name
   FORMS_BOOTSTRAP_ADMIN_PASSWORD=a-long-unique-password-of-at-least-12-characters
   FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME=Forms Administrator
   ```

4. Create the database schema:

   ```bash
   cd apps/api
   npx prisma db push --schema=prisma/schema.prisma
   cd ../..
   ```

5. Start the API:

   ```bash
   cd apps/api
   npm run build
   node dist/index.js
   ```

6. Start the web application in a second terminal:

   ```bash
   cd apps/web
   npm run dev
   ```

### Configuration

The API reads its settings from environment variables, listed in `apps/api/.env.example`, or from a `config.json` in `DATA_DIR` (template: `apps/data/config.example.json`). Both `.env` and `config.json` are ignored by Git. Never commit credentials. For TEST and production environments see [Deployment](docs/deployment.md).

## Plugins

Plugins are managed under **Administration → Plugins**, where their permissions, dependencies and source code can be reviewed before they are switched on. A plugin runs as server code with full access; install only what has been reviewed. The [plugin guide](docs/plugin-store.md) covers installation, development and submission.

| Plugin | Purpose |
| --- | --- |
| **Terminology** | |
| `formbuilder-plugin-hapi-terminology` | Code search, validation and own code lists on a HAPI FHIR server |
| `formbuilder-plugin-icd10gm` | [ICD-10-GM import](docs/icd10gm-import.md) from BfArM |
| `formbuilder-plugin-kataloge` | Import of OPS, ICF, ICD-O-3, Alpha-ID-SE, ATC and LOINC |
| **Integration** | |
| `formbuilder-plugin-kis` | [Patient data from HL7 v2 ADT messages](docs/kis-hl7.md) |
| `formbuilder-plugin-outbox` | Signed webhooks and e-mail notifications with retries |
| `formbuilder-plugin-sso` | [Single sign-on](docs/authentication.md#single-sign-on-openid-connect) through OpenID Connect |
| **Documentation** | |
| `formbuilder-plugin-pdf` | Forms and doctor's letters as PDF |
| `formbuilder-plugin-koerperschema` | Body chart for pain, wounds and other findings |
| `formbuilder-plugin-ki` | Suggests form values from free text for confirmation by a person |
| `formbuilder-plugin-patientenlink` | Lets patients fill in a form through an expiring link |
| **Data and form design** | |
| `formbuilder-plugin-auswertung` | Pseudonymised overview, XLSX and CSV export of submitted forms |
| `formbuilder-plugin-clinical-scores` | Clinical scores for form scripts, such as BMI, NEWS2, SOFA and eGFR |
| `formbuilder-plugin-iframe` | Form field that embeds a web page |
| `formbuilder-plugin-postal-lookup` | City and state for postal codes in DE, AT, CH and LI |

The code catalogues are subject to the terms of their publishers. OnEHR does not ship them.

The plugins and form packages are also available as separate catalogues: [onehr-plugins](https://github.com/JonaQnz/onehr-plugins) and [onehr-packages](https://github.com/JonaQnz/onehr-packages).

## Architecture

OnEHR is an npm workspaces monorepo.

| Path | Content |
| --- | --- |
| `apps/web` | React 18, Vite and TypeScript |
| `apps/api` | Express, TypeScript, Prisma and PostgreSQL |
| `packages/core` | Shared types and canonical form model |
| `packages/openehr-engine` | WebTemplate parsing, openEHR data types and Composition mapping |
| `packages/plugin-api` | Plugin SDK |
| `packages/react-form-builder2` | Vendored form canvas |
| `packages/formbuilder-plugin-*` | Plugins |
| `packages/mcp-server` | MCP server for forms, sessions, widgets and queries |
| `packages/openehr-architect-mcp` | MCP server for EHRbase templates |
| `examples/bundles` | Form packages shown in the Hub |
| `registry-kit` | Template for a separate form or plugin catalogue |

Clinical data is stored in EHRbase. PostgreSQL holds form definitions, sessions, accounts and audit events. The [data model and API overview](docs/api-overview.md) lists the main tables and endpoints.

## Development

```bash
npm ci
npm test
```

`npm test` builds the shared packages and runs the tests of all packages, the API, the web application and the deployment files. Continuous integration runs the same tests for every push and pull request to `main` and `develop`, and builds the web application and the deployment image.

A second workflow stores documents in a real EHRbase, in versions 2.30.0 and 2.38.0, and reads them back. The [test results](docs/testing/results.md) list every check. To run it locally with Docker, after building the packages and the API:

```bash
npm run test:cdr
```

Details are in [EHRbase integration tests](docs/testing/ehrbase-integration.md). Before a release, follow the [release checklist](docs/testing/release-candidate.md).

## Documentation

| Topic | Document |
| --- | --- |
| Demo in Codespaces or with Docker | [Demo](docs/demo.md) |
| Installation and updates | [Deployment](docs/deployment.md) |
| Languages and translations | [Languages](docs/languages.md) |
| Accounts, roles and sessions | [Authentication](docs/authentication.md) |
| Form packages | [Format and import](docs/form-bundles.md), [included packages](examples/bundles/README.md) |
| Form scripts | [Scripting integration](docs/scripting-integration.md) |
| Plugins | [Plugin guide](docs/plugin-store.md) |
| openEHR support | [Data types](docs/rm-data-types.md), [saving as a contribution](docs/testing/contributions.md), [test results](docs/testing/results.md) |
| Security | [Report a vulnerability](SECURITY.md), [scripts and plugins](docs/security/scripts-and-plugins.md) |
| Limits | [Known limits](docs/limitations.md) |
| Architecture | [Current state](docs/architecture/current-state.md), [data model and API](docs/api-overview.md) |
| Further topics | [Wiki](https://github.com/JonaQnz/OnEHR/wiki) |

## License

The core, the runtime, the plugin SDK, the plugins and the form packages are licensed under the [MIT License](LICENSE). International openEHR archetypes in the form packages keep their CC BY-SA licence; [NOTICE](NOTICE) lists all content of others.
