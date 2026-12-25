# OnEHR

<p align="center">
  <img src="docs/assets/onehr-logo.png" alt="OnEHR" width="360" />
</p>

OnEHR is a visual form builder and clinical runtime for openEHR. Import a WebTemplate, arrange fields on a canvas, then publish a form that writes structured data to EHRbase. Teams can reuse sections, look up codes through FHIR terminology services and show earlier observations through AQL widgets.

[Get started](#getting-started) · [Form packages](docs/form-bundles.md) · [Deployment](docs/deployment.md) · [Release checks](docs/testing/release-candidate.md)

## Product tour

### Build a reusable section

Drag fields from the template tree into rows and groups. The mobility example pairs walking distance with the time of the assessment and records the assistance required.

![OnEHR designer with the mobility WebTemplate and a two-column form](docs/assets/builder.png)

### Share a complete form

The Hub includes [thirteen example packages](examples/bundles/README.md) covering diagnoses, allergies, medication history, procedures, family history, mobility, fluid intake and sleep, plus [vital signs with NEWS2, pain, care assessment, social history and a patient overview](examples/bundles/BASISPAKETE.md). When reusing a section, you can switch off optional groups for that form. Check the dependencies and scripts before importing a package. Imports start as drafts. A team member can submit a package for review in the local catalog.

![OnEHR Hub showing the included form packages](docs/assets/hub.png)

### Run published forms

The live overview shows the sections, templates and widgets in each form. Open a published form from here or start a session in the patient record.

![Live forms with synthetic session counts and dependencies](docs/assets/live-forms.png)

*Screenshots show the German interface with example packages and simulated usage. No patient records are shown.*

## Terminology: Form Section vs. Form

onEHR draws a hard line between two kinds of definitions:

- **Form Section** — a reusable clinical building block (e.g. "Diagnosis", "Vital Signs", "Kleines Blutbild"). Bound to an openEHR archetype/template, but not launchable on its own.
- **Form** (a Composition) — a patient-launchable assembly of one or more Form Sections into pages, plus widgets and shared/general data. This is what gets started, filled in, and submitted for a real patient.

Designing at the Form Section level keeps clinical building blocks small, testable, and reusable across many Forms, while every patient-facing launch always goes through a proper Form wrapper.

---

## Features

### Design

- **Visual Form Designer** — Build clinical forms using an intuitive drag-and-drop editor with flexible layouts, reusable components, and configurable validation.
- **openEHR WebTemplate Integration** — Import openEHR WebTemplates and automatically generate structured, editable form models while preserving clinical semantics.
- **Mapping Inspector** — Inspect and customize openEHR paths, RM types, metadata, and field mappings directly within the designer.
- **Portable Form Definitions** — Create reusable, versioned form packages that can be shared, embedded, and deployed across different applications.
- **Repeatable Groups** — Model fixed or variable-length repeating structures (e.g. a lab panel's analyte rows) with `repeatMin`/`repeatMax`, script-driven pre-fill, add/duplicate/remove/reorder controls, and a per-group card or compact table display mode.
- **openEHR Constraint Completeness** — Broad, archetype-driven RM Data Type coverage (DV_QUANTITY, DV_PROPORTION, DV_ORDINAL, DV_CODED_TEXT unions, DV_INTERVAL, DV_IDENTIFIER, and more) with real magnitude range/precision validation pulled straight from the WebTemplate, not just a generic text box.
- **Terminology Binding** — Bind a field to a codeable terminology (ICD-10-GM, OPS, SNOMED, or your own custom code lists) with live search/autocomplete, server-side code validation, and versioned custom terminology authoring — all through a provider-neutral core contract, decoupled from any specific terminology server.

### Runtime

- **Embedded Form Engine** — Run forms directly inside your own applications with support for create, edit, view, and draft workflows.
- **Live Data Capture** — Load existing patient data, manage drafts with autosave (configurable debounce, per-form or global default), and submit Compositions to openEHR repositories such as EHRbase.
- **Form Scripting Engine** — Implement calculations, conditional logic, validation rules, API calls, and lifecycle events using TypeScript.
- **Composition Lifecycle & Versioning** — Full version history, audit trail, and semantic diffing for every Composition, with a clinical-editing lifecycle (draft validation, navigation guards) and grouped Contribution saves across multi-block Compositions.
- **Session Reuse & Storage Strategy** — Configure per-form (or system-wide default) whether a new session is created per visit or an existing draft/composition is reused.

### Security & Access Control

- **Application Authentication** — Forms owns its own authentication and opaque server-side session, independent of any EHRbase/HIP connection. Supports local username/password accounts (Argon2id-hashed) or `hip` mode, which authenticates through the active connection's HIP / Keycloak method (plugin `formbuilder-plugin-hip`) and creates a local shadow user — the upstream token never reaches the browser.
- **Role-Based Access Control** — Granular, permission-based authorization (`ApplicationUser`, `RoleAssignment`) rather than a fixed admin/user split.
- **Audit Logging** — Authentication events, user administration, and role changes are recorded as structured audit events (`AuditEvent`).
- **Session Security** — `HttpOnly`, `SameSite=Lax` cookies, configurable session lifetime, and full session revocation on deactivation or password reset.

### Integration & Data

- **Multi-Connection EHRbase Support** — Configure and switch between multiple EHRbase (or HIP) connections, each with its own authentication method. None and HTTP Basic are built in; HIP / Keycloak comes from `formbuilder-plugin-hip`.
- **AQL & Code Functions** — Define reusable, versioned AQL queries or sandboxed JavaScript functions (`AqlFunction`, `CodeFunction`) that forms can call at runtime for prefill, validation, or derived values — backed by EHRbase's own stored-query service.
- **Clinical Data Widgets** — Build read-only "show me patient data" cards (`DataWidget`) driven by AQL functions, independent of any single form.
- **EHRbase-Native Drafts** — Drafts persist as real EHRbase versions, not just rows in the local database.
- **Patient Discovery** — Discover every EHR in a connected EHRbase instance as a patient, flagging native vs. imported records.
- **EHR_STATUS & FOLDER Management** — Admin-configurable `is_queryable`/`is_modifiable` EHR_STATUS toggles and per-Form FOLDER filing on submit.
- **FHIR Mappings** — See which form fields a connected HIP platform converts into FHIR, drawn as a flow from field to resource. A test run with an invented patient finds out what really arrives, and gaps can be planned and handed over; see [docs/features/fhir-mappings.md](docs/features/fhir-mappings.md).
- **FHIR Check After Sending** — The designer's FHIR tab looks up whether a sent document arrived as the expected FHIR resource. After every submit it waits up to half a minute for exactly this version, and by hand it can look for any person.

### Platform

- **Plugin SDK** — Extend the platform with custom fields, functions, integrations, workflow hooks, backend services, and frontend components.
- **Developer-Focused Architecture** — Modular packages, strong TypeScript typing, clean APIs, and a clear separation between clinical models, runtime, and presentation.
- **CambioForm v1.1 Export** — Export form structures and mapping definitions in the standard `CambioForm.v1.1` format.

---

## Integration tools

Two optional [Model Context Protocol](https://modelcontextprotocol.io/) servers provide programmatic access.

- **formbuilder-mcp-server** works through the OnEHR API to manage forms, versions, sessions, widgets and queries.
- **openehr-architect-mcp** connects to the EHRbase Definitions API to inspect WebTemplates and work with Operational Templates.

## 🔌 Plugin Ecosystem

Plugins are ordinary TypeScript/JavaScript npm packages using the shared `plugin-api` contract. The server securely executes trusted backend code while dynamically serving frontend React extensions.

### Included plugins

- **`formbuilder-plugin-hapi-terminology`** — A full `TerminologyProvider` implementation backed by a HAPI FHIR terminology server: search/autocomplete, code validation, and versioned custom-terminology authoring. AQL prefill and per-field terminology binding are core platform capabilities (see the Form Scripting Engine and Terminology Binding sections above) rather than plugins — this is the one provider plugin that backs the latter.
- **`formbuilder-plugin-icd10gm`** — Fetches ICD-10-GM from BfArM (ClaML/XML), checks it against the schema shipped with it and loads it into the terminology server; see [docs/icd10gm-import.md](docs/icd10gm-import.md).
- **`formbuilder-plugin-iframe`** — A frontend custom field plugin that embeds an iframe anywhere in a form; demonstrates custom layout fields and runtime renderers.
- **`formbuilder-plugin-clinical-scores`** — Ships reusable clinical calculation functions (e.g. BMI, NEWS2) usable from any form's scripting engine.
- **`formbuilder-plugin-postal-lookup`** — Looks up city/state from a German/Austrian/Swiss/Liechtenstein postal code via the open-source OpenPLZ API.
- **`formbuilder-plugin-hip`** — HIP integration: signs in to a HIP platform's EHRbase through Keycloak, lets users log in with their HIP account, creates patients as ISiK Patient through the HIP FHIR connector and reads the platform's list of FHIR and HL7v2 mappings. Without it onEHR talks to a plain EHRbase (no authentication or HTTP Basic). It loads automatically while a system connection uses HIP / Keycloak.
- **`formbuilder-plugin-kataloge`** — Loads OPS (with the extra digits of its lists), ICF, ICD-O-3 and Alpha-ID-SE from BfArM, ATC from WIdO and LOINC from an uploaded loinc.org file (German linguistic variant where present) into the terminology server. The publishers' terms have to be confirmed first; WIdO asks for a permission before ATC is reproduced.
- **`formbuilder-plugin-pdf`** — Turns a filled-in form into a PDF (form layout or a DIN 5008 doctor's letter) with letterhead, patient box and signature field; the buttons stay usable after submission.
- **`formbuilder-plugin-outbox`** — Passes events such as "document submitted" on through a signed webhook or a notification e-mail (own SMTP), with a durable outbox and retries. Replaces the former n8n integration.
- **`formbuilder-plugin-patientenlink`** — Lets a patient fill in one form by link (PROMs, questionnaires before an appointment): expiring, revocable codes stored as hashes, no account and no other data for the patient; the result waits as "ready" for the team to send.
- **`formbuilder-plugin-auswertung`** — Evaluates sent documents across all patients: an overview per field on screen, all values as XLSX or CSV with a sheet per repeating group. Patients appear under a pseudonym; every reading is written to the audit log.
- **`formbuilder-plugin-kis`** — Keeps the patient list in step with the hospital or practice system: receives HL7 v2 ADT messages over MLLP from listed senders, creates and updates patients, keeps what EHRbase cannot take yet, and lists merges for people to check. See [docs/kis-hl7.md](docs/kis-hl7.md).
- **`formbuilder-plugin-sso`** — Single sign-on through OpenID Connect (Microsoft Entra ID, Keycloak, Authentik, …) next to name and password, limited to chosen groups. See [docs/authentication.md](docs/authentication.md#single-sign-on-openid-connect).
- **`formbuilder-plugin-ki`** — Reads a free text such as a dictation and proposes values for the open form, each with the words it comes from. Works with any OpenAI-compatible service, also in the own network; name, birth date and number of the patient are replaced before sending.
- **`formbuilder-plugin-koerperschema`** — A body chart under the open form: tap or drag across regions for pain, wounds and other findings, with severity, wound size and arrows for radiation. The form gets a readable sentence and that sentence is all that is stored; the drawing is read back from it. Prints as a PDF.

### Extending the SDK (Frontend Custom Fields)

The SDK supports powerful UI injections:
- **`registerField`** — Inject entirely new drag-and-drop components into the Form Builder's *Layout Elements* toolbox.
- **`registerRenderer`** — Provide native React implementations for those custom fields when executed inside `FormRuntime` (Live Mode / Preview).

Installed plugins are listed under *Plugins* with their permissions and dependencies and can be switched on and off there. The page also has a local hub for submitting and reviewing plugins (see [docs/plugin-store.md](docs/plugin-store.md)). To enable them for a deployment, list them in your environment variables or local, untracked `data/config.json` (template: `apps/data/config.example.json`):
```json
"pluginPackages": [
  "formbuilder-plugin-hapi-terminology",
  "formbuilder-plugin-iframe",
  "formbuilder-plugin-clinical-scores",
  "formbuilder-plugin-postal-lookup",
  "formbuilder-plugin-hip"
]
```

---

## 🧠 Form Scripting Engine

The built-in Scripting Engine allows you to attach dynamic behavior directly to forms without writing external plugins.

- **Lifecycle Hooks** — Write code that triggers on events like `beforeLoad`, `afterLoad`, `onValidation`, `beforeSubmit`, and `afterSubmit`.
- **UI State Management** — Dynamically change field properties via `uiStates` (e.g., hiding a field if a specific checkbox is ticked, or disabling input).
- **Validation** — Enforce complex, cross-field validation rules that block submission until resolved.
- **Repeatable Group Operations** — Read, replace, add, and remove items in repeatable groups (`form.group(...).replaceItems([...])`), typically used to pre-fill fixed-structure panels.
- **Context Injection** — Access form metadata, `patientId`, `ehrId`, integration function results, and other session parameters directly within your scripts.

---

## 🏗️ Architecture & Technology Stack

The project is structured as an **npm workspaces monorepo**:

```text
onehr/
├── Dockerfile                   # Single deployment image (API serves the built SPA)
├── compose.yaml                 # TEST/PROD deployment stack (one image + PostgreSQL)
├── docker-compose.yml           # Local dev stack (PostgreSQL, API, Web)
├── Dockerfile.api               # API image for the local dev stack
├── docker-compose.ehrbase-test.yml   # Isolated EHRbase for the opt-in integration test
├── docker-compose.debug-ehrbase.yml  # Overlay wiring the dev API to a local debug EHRbase
├── .github/workflows/ci.yml     # CI: unit tests, web build, deployment image build
├── scripts/                     # debug-ehrbase.sh, integration-smoke.sh, smoke-test.mjs
├── .mcp.json                    # MCP server registration (formbuilder + openehr-architect)
├── package.json                 # Workspace root configuration
├── apps/
│   ├── api/                     # Express.js + TypeScript + Prisma ORM backend
│   └── web/                     # React + Vite + TypeScript frontend
├── packages/
│   ├── core/                            # Shared TypeScript interfaces & canonical models
│   ├── openehr-engine/                  # Pure openEHR mapping & form-definition helpers
│   ├── plugin-api/                      # Plugin SDK definitions & runtime interfaces
│   ├── react-form-builder2/             # Drag-and-drop UI component library for form editing
│   ├── mcp-server/                      # formbuilder-mcp-server (Forms app as MCP tools)
│   ├── openehr-architect-mcp/           # Direct EHRbase Definitions API as MCP tools
│   ├── formbuilder-plugin-hapi-terminology/ # HAPI FHIR-backed TerminologyProvider
│   ├── formbuilder-plugin-icd10gm/      # ICD-10-GM import from BfArM
│   ├── formbuilder-plugin-iframe/       # Custom iframe field implementation
│   ├── formbuilder-plugin-clinical-scores/ # Clinical calculation functions (BMI, NEWS2, ...)
│   ├── postal-lookup-plugin/            # Postal code lookup plugin
│   ├── formbuilder-plugin-hip/          # HIP: Keycloak sign-in, HIP login, ISiK patients via FHIR
│   ├── formbuilder-plugin-kataloge/     # OPS, ATC, ICF, ICD-O-3, Alpha-ID-SE and LOINC import
│   ├── formbuilder-plugin-pdf/          # Form PDF and doctor's letter with letterhead and signature
│   ├── formbuilder-plugin-outbox/       # Webhook and e-mail outbox for events
│   ├── formbuilder-plugin-auswertung/  # Overview, Excel and CSV of sent forms
│   ├── formbuilder-plugin-kis/         # Patients from HL7 v2 ADT messages
│   ├── formbuilder-plugin-sso/         # Sign-in through OpenID Connect
│   ├── formbuilder-plugin-ki/          # Proposes form values from free text
│   ├── formbuilder-plugin-koerperschema/ # Body chart that writes its findings as text
│   └── formbuilder-plugin-patientenlink/ # Patient fills in a form by link (PROMs)
└── data/                        # Local configuration and exports (git-ignored secrets)
```

### Core Technologies
- **Frontend (`apps/web`)**: React 18, Vite, TypeScript, React Router, Recharts, customized `react-form-builder2` library.
- **Backend (`apps/api`)**: Node.js, Express.js, TypeScript, Prisma ORM, Argon2id password hashing, `jose` (JWT/JWK), Axios.
- **Database**: PostgreSQL (with JSONB support for canonical form definitions, live sessions, and audit events).
- **Integration tooling**: Two MCP servers built on `@modelcontextprotocol/sdk` and `zod`.
- **Containerization**: Docker & Docker Compose.

---

## Getting started

### Prerequisites

Ensure you have the following installed on your machine:
- **Node.js**: `v22.x` (at least `v20.x`; the test runner requires Node 20 or newer)
- **npm**: `v9.x` or higher
- **Docker & Docker Compose** (highly recommended for the EHRbase backend stack)

---

### Method 1: Running with Docker Compose (Recommended)

1. Clone the repository:
   ```bash
   git clone https://github.com/JonaQnz/OnEHR.git
   cd OnEHR
   ```

2. Set `FORMS_BOOTSTRAP_ADMIN_PASSWORD` in a git-ignored root `.env` file to choose a password for the first administrator. The local Compose stack reads this file. See `apps/api/.env.example` and `apps/data/config.example.json` for API configuration options.

3. Start all services (Database, API, Web):
   ```bash
   docker compose -f docker-compose.yml up --build
   ```

4. Access the applications:
   - **Frontend App**: [http://localhost:3000](http://localhost:3000)
   - **API Server**: [http://localhost:3001/api/health](http://localhost:3001/api/health)
   - **PostgreSQL Database**: `localhost:5432`

5. Optional - local EHRbase on port `8082` (imports the `.opt` files from `debug/ehrbase/templates`):
   ```bash
   ./scripts/debug-ehrbase.sh on
   ```
   `./scripts/debug-ehrbase.sh off` stops it, `./scripts/debug-ehrbase.sh reset` additionally wipes its data. See [docs/debug-ehrbase.md](docs/debug-ehrbase.md).

---

### Method 2: Local Development Setup

1. **Install Dependencies**:
   ```bash
   npm install
   ```

2. **Build Shared Packages**:
   ```bash
   npm run build:packages
   ```

3. **Database Setup**:
   Ensure PostgreSQL is running locally, then configure environment variables:
   ```bash
   cp apps/api/.env.example apps/api/.env
   # Update DATABASE_URL in apps/api/.env if needed
   ```

   **Configuration & secrets**: credentials are never committed. The API reads them from environment variables (all listed in `apps/api/.env.example`) or from an untracked runtime `config.json` in `DATA_DIR` (Docker Compose mounts `./data`). For local development copy the template and fill in your own values: `cp apps/data/config.example.json apps/data/config.json`. `config.json` and `.env` files are git-ignored - never commit them.

   Apply the Prisma schema to your local development database:
   ```bash
   cd apps/api
   npx prisma db push --schema=prisma/schema.prisma
   cd ../..
   ```

4. **Bootstrap the first administrator** (local auth mode). Set these variables in `apps/api/.env` before starting the API:
   ```dotenv
   FORMS_BOOTSTRAP_ADMIN_USERNAME=admin-name
   FORMS_BOOTSTRAP_ADMIN_PASSWORD=a-long-unique-password-of-at-least-12-characters
   FORMS_BOOTSTRAP_ADMIN_DISPLAY_NAME=Forms Administrator
   ```
   See the [Wiki: Authentication & Access Control](../../wiki/Authentication-and-Access-Control) for HIP/Keycloak mode and role management.

5. **Start Development Servers**:
   - **Backend API** (there is no watch script; build first, then run the compiled server):
     ```bash
     cd apps/api
     npm run build
     node dist/index.js
     ```
   - **Frontend Web**:
     ```bash
     cd apps/web
     npm run dev
     ```

After signing in, use the Dashboard to create a Form Section or open a draft with **Edit Draft**. Use **Designer** to edit the form and **Preview** to try it. See [deployment instructions](docs/deployment.md) for TEST and PROD setup.

---

## Tests & CI

See the [release checklist](docs/testing/release-candidate.md) for database migrations, concurrent edits, interrupted submissions and live terminology tests.

Install once, then run the full unit test aggregate (it builds the shared packages first):

```bash
npm ci
npm test
```

The aggregate covers `packages/core`, `packages/openehr-engine`, `packages/plugin-api`, the plugins and MCP servers, `apps/api` (Node `node:test`), `apps/web` (Vitest) and the deploy/documentation contract tests in `tests/deploy/`. Node 20 or newer is required.

`.github/workflows/ci.yml` runs on pushes and pull requests to `main` and `develop`:

- `test` - Node 22, `npm ci`, `prisma generate`, `npm test`;
- `build-web` - Node 18, builds the shared packages and `apps/web`;
- `build-image` - `docker build` of the root `Dockerfile`.

The host proof `bash scripts/integration-smoke.sh` (Docker, Node >= 18) is run by the integration platform against the integration head before a task closes - workers do not run it. See [docs/deployment.md](docs/deployment.md) for the deployment contract and [docs/testing/ehrbase-integration.md](docs/testing/ehrbase-integration.md) for the opt-in EHRbase integration test.

---

## 📊 Database Schema

The system uses PostgreSQL with Prisma ORM. Key tables, grouped by area:

**Forms & Templates**
- `Form` — canonical Form Section / Form models (`id`, `name`, `version`, `status`, `canonical_json`).
- `Template` — imported and parsed openEHR WebTemplates.

**Sessions & Clinical Data**
- `CompositionSession` / `FormSession` — live Form/Form Section instances tied to a patient, with autosave state.
- `CompositionVersionEvent` — version history, audit trail, and semantic diff entries per Composition.
- `ClinicalTransaction` / `ClinicalTransactionOperation` — grouped Contribution saves spanning multiple Composition blocks.
- `Patient` — discovered or imported patient/EHR records.

**Integration & Widgets**
- `AqlFunction` / `CodeFunction` — reusable, versioned AQL queries and sandboxed JS functions.
- `DataWidget` — read-only clinical data cards driven by AQL functions.
- `IntegrationCallLog` — call-log history for outbound integration calls (e.g. the FHIR check after sending).
- `MappingProbeRun` / `MappingTestPatient` / `MappingTargetPlan` — test runs of FHIR mappings, their invented patient, and planned targets.

**Auth & Audit**
- `ApplicationUser` / `RoleAssignment` / `IdentityLink` — accounts, permissions, and linked external identities (e.g. HIP/Keycloak).
- `ApplicationSession` — opaque server-side sessions.
- `AuditEvent` — structured audit log for auth and administrative actions.

---

## 🔌 Core API Endpoints

A representative slice — see the [Wiki](../../wiki) for the full route reference.

### Forms (`/api/forms`)
- `GET /api/forms` / `GET /api/forms/:id` — list / fetch canonical forms.
- `POST /api/forms/generate` — generate a new canonical form model from a WebTemplate registry.
- `GET /api/forms/:id/export/cambio` — export to `CambioForm.v1.1` format.

### Live Sessions (`/api/form-sessions`, `/api/composition-sessions`)
- `POST /api/form-sessions` — start a new Form Section session for a patient.
- `PATCH /api/form-sessions/:id` — autosave form values (draft mode).
- `POST /api/form-sessions/:id/provider/submit` — submit a composition to a provider (e.g. EHRbase).
- `POST /api/composition-sessions/:id/blocks` — attach a Form Section block to a running Composition.

### WebTemplates (`/api/templates`)
- `GET /api/templates` / `POST /api/templates/import` — list / upload & parse WebTemplates.

### Integration functions (`/api/functions/aql`, `/api/functions/code`, `/api/widgets`)
- CRUD + `run`/`query` endpoints for AQL functions, sandboxed code functions, and the clinical data widgets built on top of them.

### Auth & Users (`/api/auth`, `/api/admin/users`)
- Login/logout/session endpoints, user administration, role assignment, and audit event retrieval.

### Plugins (`/api/plugins`)
- `GET /api/plugins` — retrieve loaded plugin manifests and UI contributions.
- `POST /api/plugins/actions/:pluginId/:actionId` — proxy execution requests to secure plugin backend handlers.

---

## 📚 Documentation

Deeper, topic-specific documentation lives in the [GitHub Wiki](../../wiki), covering architecture, authentication & RBAC, multi-connection EHRbase, the Form Scripting Engine, integration functions, the plugin SDK, and the MCP servers in detail.

---

## 📜 License

This project is licensed under the MIT License.
