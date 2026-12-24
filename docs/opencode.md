# Formulare mit OpenCode und kleinen Modellen bauen

Damit Routine-Formulare nicht das Claude-Budget verbrauchen, baut ein günstiges „Flash“-Modell sie
über OpenCode und den onEHR-MCP-Server. Claude bleibt für Architektur und Reviews.

```
OpenCode (TUI/CLI) ── Agent "form-author" ── MCP "onehr" (Profil "author", 24 Tools) ── onEHR-API :3001 ── EHRbase
```

## Einrichten (einmalig)

1. Docker-Stack von onEHR läuft (API auf `http://localhost:3001`).
2. `opencode.example.json` nach `opencode.json` kopieren und `/PFAD/ZU/` überall durch die eigenen Pfade ersetzen.
   `opencode.json` bleibt auf dem Rechner (gitignored).
3. In onEHR unter **Administration → Benutzer** einen eigenen Benutzer anlegen, z. B. `opencode-agent`,
   Rolle **ADMIN** (nur ADMIN hat `form.design`). Im Audit-Log ist so sichtbar, was der Agent tut.
4. Setup ausführen:

   ```bash
   ./scripts/opencode/setup.sh
   ```

   Das Script prüft node/Docker/OpenCode, baut den MCP-Server im Container zu einer Datei
   (`.opencode/mcp/formbuilder-mcp.mjs`, gitignored), fragt einmal Benutzer und Passwort ab
   (`FORMBUILDER_MCP_USERNAME`/`FORMBUILDER_MCP_PASSWORD` in `.env`, gitignored) und prüft die Verbindung.

Nach Änderungen am MCP-Server (`packages/mcp-server`) nur neu bauen:

```bash
./scripts/opencode/build-mcp.sh
```

## Modelle

Voreingestellt ist ein kostenloses Testmodell: `opencode/deepseek-v4.1-flash-free`.
Für den Alltag ein günstiges OpenRouter-Modell (eigener Key, `opencode auth login` → OpenRouter):

| Modell | Hinweis |
|---|---|
| `openrouter/deepseek/deepseek-v4.1-flash` | sehr günstig, guter Tool-Einsatz |
| `openrouter/qwen/qwen3.8-flash` | günstig, 1M Kontext |
| `openrouter/google/gemini-3.8-flash` | teurer, robust bei langen Abläufen |

Pro Aufruf wählen mit `opencode -m <modell>`, dauerhaft über `"model"` in `opencode.json`.
Preise und Verfügbarkeit ändern sich: `opencode models openrouter`.

## Benutzen

```bash
opencode
```

Beispiele für den Agenten `form-author`:

- „Importiere vg_BloodPressure.v1.1.0 und baue daraus eine Section ‚Blutdruck‘, dann veröffentlichen.“
- „Baue ein Formular ‚Aufnahme Kardiologie‘: Seite ‚Befund‘ mit den Sections Diagnose und Blutdruck,
  Seite ‚Verlauf‘ mit dem Widget Blutdruck-Verlauf und einem Hinweis.“
- „Hänge an den Entwurf ‚Aufnahme Kardiologie‘ eine Seite ‚Abschluss‘ mit einem Hinweistext an.“

Einmalig ohne TUI:

```bash
opencode run "Zeig mir, welche Formulare, Templates und Widgets es gibt"
```

## Was der Agent darf

Profil `author` (`FORMBUILDER_MCP_PROFILE=author`) registriert nur Autoren-Tools:

- Überblick: `author_overview`, `describe_form`
- Sub-Forms und Widgets in einem Schritt: `build_composition`, `add_to_composition`.
  Sie nehmen eine flache Beschreibung (Seiten → Blöcke `form`/`widget`/`text`) und speichern
  **nichts**, wenn eine Id falsch ist; die Fehlermeldung nennt jede falsche Id.
- Templates: `list_templates` (nur Metadaten), `get_template` (ein Template komplett), `get_template_fields`
  (nur bindbare Felder), `list_remote_templates`, `import_remote_template`
- Sections: `generate_form_from_template`, `apply_template_to_form`, `audit_form_bindings`
- Terminologie: `list_terminologies`, `search_terminology`, `bind_terminology_to_field` (nur Textfelder in
  Entwürfen; Felder mit fester Auswahlliste und unveröffentlichte Terminologien werden abgelehnt).
  Braucht den Terminologieserver (Compose-Dienste `terminology`, `terminology-db`) und das Plugin
  `formbuilder-plugin-hapi-terminology`
- Lebenszyklus: `get_form`, `update_form`, `check_form_script`, `publish_form`, `create_form_draft`
- Widgets: `list_aql_functions`, `list_data_widgets`, `create_data_widget`, `update_data_widget`

Keine Patienten-, Runtime-, FHIR- oder Lösch-Tools. Der Agent hat außerdem keine Datei-, Shell- oder
Web-Tools (`.opencode/agent/form-author.md`). Claude Code nutzt weiterhin den vollen Server
(`.mcp.json`, ohne Profil).

## Agent `onehr-designer` und Browser-Test

Neben `form-author` gibt es `onehr-designer` (aus `setup-onehr-opencode.py`, mit Tab wählbar). Er baut
Sections, Formulare und Widgets mit dem Präfix `AI-TEST`, veröffentlicht auf Wunsch seine eigenen
und testet sie über den Playwright-MCP `onehr_browser` in der **Preview des Form Builders**.

- Beim ersten Mal öffnet sich ein eigenes Chrome-Fenster: dort einmal selbst bei onEHR anmelden. Das Profil
  liegt in `~/.cache/onehr-opencode-browser`.
- Eigene Wertelisten legt er nur mit dem Präfix `ai-test-` an (`FORMBUILDER_MCP_TERMINOLOGY_PREFIX`). Voraussetzung: In den
  Plugin-Einstellungen ist „Canonical-Base für eigene Terminologien“ auf eine `https://`-Adresse gesetzt. Veröffentlichte
  Listen sind unveränderlich, Codes lassen sich nicht entfernen; für Änderungen eine neue Liste anlegen.
- Eigene AQL-Abfragen legt er nur im Namensraum `ai-test` an (`FORMBUILDER_MCP_AQL_NAMESPACE`, im MCP-Server geprüft).
  Sie bleiben dauerhaft auf dem EHRbase, das keine Löschfunktion hat, und er kann sie nicht selbst ausführen.
- `scripts/opencode/browser-guard.js` macht diesen Browser schreibgeschützt und hält Patientendaten fern.
  Grund: Im echten Formular schreibt schon das automatische Speichern in das angebundene Repository,
  und Seiteninhalte gehen an das Sprachmodell. Widgets mit echten Daten prüft deshalb ein Mensch.
