# Release-Split-Bewertung

Bewertung, ob einzelne Pakete aus dem OnEHR-Monorepo in ein eigenes
Repository mit eigenem Release überführt werden sollen. Diese Entscheidung
betrifft nur Releases, **keinen Repo-Transfer** - die Pakete bleiben
zunächst im Monorepo. Ein Split setzt drei Dinge voraus:

- (a) einen **eigenständigen Build** ohne Monorepo-Vorbedingungen,
- (b) einen **stabilen Einstieg** (veröffentlichter, versionierter Vertrag
  statt Quellpfad),
- (c) **Konsum aus OnEHR ohne relative Quellpfade**.

## Kriterien

- `Nutzerkreis`
- `Verantwortlichkeit`
- `Release-Takt`
- `Aufwand`
- `Eigenständiger Build`
- `Stabiler Einstieg`
- `Relative Quellpfade`

## packages/react-form-builder2

- **Nutzerkreis:** Nur `apps/web` (Form-Builder-Canvas).
- **Verantwortlichkeit:** OnEHR-Team als Fork-Maintainer.
- **Release-Takt:** Kein eigener Takt; Änderungen landen mit OnEHR.
- **Aufwand:** Hoch - der Fork weicht vom Upstream ab und wird direkt aus
  dem Quellbaum konsumiert.
- **Eigenständiger Build:** Nur `build:lib` (Babel + Sass), nicht im
  Root-`build:packages`; keine Tests.
- **Stabiler Einstieg:** Nein - kein veröffentlichter Vertrag; `apps/web`
  mappt die Typen direkt auf
  `packages/react-form-builder2/types/index.d.ts`.
- **Relative Quellpfade:** Ja - `apps/web/src/designer/designerLocale.ts`
  importiert
  `../../../../packages/react-form-builder2/src/language-provider/locales/en-us.json`;
  `apps/web/vite.config.ts` special-cased das Paket zusätzlich in
  `optimizeDeps.include` und `build.commonjsOptions.include`.
- **Entscheidung:** Kein Split, bleibt vendored Fork.
- **Neubewertung wenn:** ein zweiter Konsument dazukommt oder eine
  geplante Upstream-Rückführung ansteht.

## packages/formbuilder-plugin-clinical-scores

- **Nutzerkreis:** OnEHR-Formulare (klinische Scores); kein externer
  Konsument bekannt.
- **Verantwortlichkeit:** OnEHR-Team.
- **Release-Takt:** Kein eigener Takt (Version 1.0.0, keine Releases).
- **Aufwand:** Mittel - `tsc`-Build vorhanden, aber keine Tests.
- **Eigenständiger Build:** Ja, `tsc`; Einstieg `dist/index.js`; hängt an
  `plugin-api` (`*`).
- **Stabiler Einstieg:** Nein - `apps/web/vite.config.ts` aliast
  `../../packages/formbuilder-plugin-clinical-scores/src` statt `dist`.
- **Relative Quellpfade:** Ja - der Vite-Alias zeigt auf `src`.
- **Entscheidung:** Kein Split. (Angenommen als das "klinische
  Basis-Paket" aus dem Audit.)
- **Neubewertung wenn:** `plugin-api` stabil ist, eigene Tests existieren
  und der Konsum über `dist` statt über den `src`-Alias läuft.

## packages/example-n8n-plugin

- **Nutzerkreis:** Beispiel-/Demonstrationspaket, kein Produktivkonsument.
- **Verantwortlichkeit:** OnEHR-Team.
- **Release-Takt:** Kein eigener Takt; Beispielcharakter.
- **Aufwand:** Mittel - `tsc` + Tests vorhanden, aber Build hängt am
  Monorepo.
- **Eigenständiger Build:** Nur innerhalb des Monorepos - `tsc`, aber der
  Test-Build baut zuerst `core`, `openehr-engine` und `plugin-api`.
- **Stabiler Einstieg:** Nein - hängt an unveröffentlichtem `plugin-api`
  sowie `core` und `openehr-engine` (jeweils `*`).
- **Relative Quellpfade:** Keine direkten; der Konsum läuft über
  Workspace-Auflösung.
- **Entscheidung:** Kein Split.
- **Neubewertung wenn:** ein externer Nutzer dazukommt und die
  Abhängigkeiten veröffentlicht sind.

## packages/formbuilder-plugin-hapi-terminology

- **Nutzerkreis:** OnEHR-Terminologie (HAPI-FHIR-Anbindung); kein externer
  Konsument bekannt.
- **Verantwortlichkeit:** OnEHR-Team.
- **Release-Takt:** Kein eigener Takt (Version 1.0.0).
- **Aufwand:** Mittel - `tsc` + Tests, aber Build setzt `core` und
  `plugin-api` voraus.
- **Eigenständiger Build:** Nur im Monorepo - der Test-Build baut zuerst
  `core` und `plugin-api`.
- **Stabiler Einstieg:** Nein - hängt an `plugin-api` und `core` (`*`) und
  implementiert den `TerminologyProvider`-Vertrag aus `core`.
- **Relative Quellpfade:** Keine direkten; Workspace-Auflösung.
- **Entscheidung:** Kein Split jetzt, Kandidat für später.
- **Neubewertung wenn:** der `plugin-api`/`core`-Terminologievertrag
  versioniert veröffentlicht ist.

## packages/openehr-architect-mcp

- **Nutzerkreis:** Assumed - kein unabhängiger Nutzerkreis außerhalb OnEHR
  bekannt.
- **Verantwortlichkeit:** Assumed - kein unabhängiger Nutzerkreis außerhalb
  OnEHR bekannt.
- **Release-Takt:** Kein eigener Takt (Version 1.0.0).
- **Aufwand:** Niedrig - `tsc` + Tests, `bin`-Einstieg vorhanden.
- **Eigenständiger Build:** Ja - `tsc`, ESM (`"type": "module"`), `bin`
  `dist/index.js`, keine Workspace-Abhängigkeiten (nur
  `@modelcontextprotocol/sdk`, `fast-xml-parser`, `zod`).
- **Stabiler Einstieg:** Ja - `bin`-/`exports`-Einstieg auf `dist`.
- **Relative Quellpfade:** Keine - keine Workspace-Abhängigkeiten.
- **Entscheidung:** Technisch splitfähig, Split zurückgestellt.
- **Neubewertung wenn:** ein externer Nutzer oder Verantwortlicher
  dazukommt.

## Gemeinsamer Blocker

- `plugin-api` und `core` sind kein veröffentlichter, versionierter und
  stabiler Vertrag (`docs/architecture/migration-plan.md`, Meilenstein 8
  "First Stable API").
- `Dockerfile.api` baut jedes Paket aus dem Monorepo - ein eigenständiges
  Release hätte keinen unabhängigen Build-/Deploy-Pfad.

## Reihenfolge

1. `plugin-api`/`core` stabilisieren und versionieren.
2. `openehr-architect-mcp`.
3. `formbuilder-plugin-hapi-terminology`.
4. `formbuilder-plugin-clinical-scores`.
5. `react-form-builder2` zuletzt.
