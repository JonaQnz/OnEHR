# Formular-Pakete ("Komplett-Paket", bundleVersion 2.0)

[Diagnosen und Anamnesepakete](../examples/bundles/README.md) mit Anleitung für Import, Terminologien, optionale Bereiche und Wiederverwendung.

Ein Formular-Paket ist eine einzelne JSON-Datei, mit der ein Formular samt
allem, was es braucht, auf eine andere onEHR-Instanz übertragen wird. Der
Manifest-Teil ist bewusst stabil gehalten, damit ein späterer "App Store für
Formulare" ihn direkt als Store-Eintrag verwenden kann.

Code: `apps/api/src/services/formBundleService.ts`, Tests:
`apps/api/tests/form-bundle.test.js`, UI: `apps/web/src/pages/FormExport.tsx`
(Export), `apps/web/src/pages/Dashboard.tsx` + `components/FormBundleViews.tsx`
(Import mit Vorschau); Styles aus `pages/studio.css`.

## API

| Methode | Pfad | Zweck |
|---|---|---|
| `GET` | `/api/forms/:id/export/bundle` | Paket erzeugen (Berechtigung `form.design`, da Script-Code enthalten ist) |
| `POST` | `/api/forms/import/bundle/plan` | Dry-Run: prüft das Paket, schreibt nichts |
| `POST` | `/api/forms/import/bundle` | Import; `409` mit `plan`, wenn etwas blockiert. Mit `?publish=true` werden die Formulare danach veröffentlicht (Berechtigung `form.publish`), Ergebnis in `publication` |

Der bisherige 1:1-Export (`/export/full`, `exportVersion: '1.0'`) und sein
Import (`/import/full`) bleiben unverändert. Der Import-Button auf der Seite „Formulare“ (`/forms`)
erkennt am Feld `bundleVersion` automatisch, welches Format vorliegt.
Pakete dürfen bis 50 MB groß sein (WebTemplates und OPTs).

## Inhalt

Ausgehend vom gewählten Formular wird rekursiv gesammelt (Besuchsliste gegen
Zyklen, jedes Formular kommt genau einmal vor):

| Typ (`items[].type`) | Woher | Im Paket |
|---|---|---|
| `form`, `composition` | das Formular und jeder Block `{type:'form', formId}`, auch in verschachtelten Kompositionen | vollständige Definition |
| `template` | `sourceTemplates[{id, version}]` | WebTemplate + OPT von EHRbase |
| `stored-query` | `formbuilder.function-imports.aqlFunctionIds`, Widgets, alte Datenblöcke mit `aqlFunctionId` | `namespace::name`, AQL-Text und Version von EHRbase |
| `widget` | Blöcke `{type:'data', widgetId}` | Konfiguration + Verweis auf seine Stored Query. Die Formulare seiner Aktionen (auch das, in das übernommen wird) kommen mit ins Paket und werden vor dem Widget angelegt |
| `code-function` | `formbuilder.function-imports.codePackages` (ganze Pakete) | Quelltext |
| `terminology` | `codeMappings`-Option, deren Binding ein Anbieter mit `manage` selbst verwaltet | alle Konzepte |
| `terminology-reference` | jede andere `codeMappings`-Option mit `providerId` (ICD-10-GM, SNOMED CT, LOINC, ...) | nur System-URL, Value Set, Version |
| `script-connector` | `allowedOperations` des Form Scripts (Plugin-Operationen) | nur Referenz |

Das Form Script und Kompositions-Scripts stecken in der Formulardefinition
selbst und reisen damit automatisch mit.

## Aufbau

```jsonc
{
  "bundleVersion": "2.0",
  "manifest": {
    "format": "onehr.form-bundle",
    "bundleId": "uuid",
    "name": "Aufnahme", "version": "1.0.0", "description": "...",
    "createdAt": "2026-12-21T10:00:00.000Z",
    "source": { "instance": "...", "application": "onEHR", "formId": "...", "lineageId": "..." },
    "root": "form:<id>",
    "items": [{ "key": "form:<id>", "type": "composition", "id": "<id>", "name": "...", "version": "1.0.0", "checksum": "sha256:...", "embedded": true }],
    "dependencies": [{ "from": "form:<id>", "to": "widget:<id>" }],
    "requirements": { "scriptConnectors": [], "terminologyProviders": [], "externalTerminologies": [] }
  },
  "content": { "forms": [], "templates": [], "storedQueries": [], "widgets": [], "codeFunctions": [], "terminologies": [], "terminologyReferences": [], "scriptConnectors": [] },
  "warnings": []
}
```

- `key` verbindet Manifest-Eintrag und Inhalt; Format `<typ>:<id auf der Quelle>`.
- `checksum` ist SHA-256 über den Inhaltseintrag mit sortierten Schlüsseln.
  Der Import prüft jede Prüfsumme; ein verändertes Paket wird abgelehnt.
- `embedded: false` heißt: das Zielsystem muss das bereitstellen (Referenz).
- `warnings` (z. B. "EHRbase nicht erreichbar, AQL aus lokalem Cache") gehört
  nicht zum Manifest.

## Import

1. **Prüfen** (Dry-Run): Für jeden Eintrag wird `create`, `reuse`, `conflict`
   oder `reference` ermittelt. Nur `blocking`-Einträge verhindern den Import:
   fehlender Script-Connector, Template fehlt und kein OPT im Paket, EHRbase
   oder Terminologie-Anbieter nicht erreichbar, ein Widget passt nicht zur
   hier vorhandenen (oder deaktivierten) Stored Query, ungültiges Paket.
2. **Reihenfolge**: Terminologie → Templates → Stored Queries → Widgets →
   Scripts → Unterformulare (Blätter zuerst) → Wurzelformular.
3. **Nie überschreiben**: Gibt es eine Stored Query, Code-Funktion,
   Terminologie oder ein Template gleichen Namens mit anderem Inhalt, wird das
   Vorhandene verwendet und als nicht-blockierender Konflikt gemeldet. Es wird
   keine neue EHRbase-Version einer fremden Stored Query angelegt.
4. **Formulare** werden immer als Entwurf angelegt (`<version>-draft`). Jedes
   importierte Formular trägt `extensions['onehr.bundleOrigin']`
   (Quelle, Quell-ID, Prüfsumme). Daran erkennt ein späterer Import:
   - gleiche Prüfsumme → wird wiederverwendet, die veröffentlichte Version vor
     einem Entwurf; gelöschte und archivierte Versionen zählen nicht,
   - gleiche Quell-ID oder gleiche Formularlinie der Quelle, andere Prüfsumme →
     neuer Entwurf in der bestehenden Formularlinie (neue Version),
     veröffentlichte Zeilen bleiben unberührt. Wurde hier schon eine neuere
     Version importiert, weist die Vorschau darauf hin. Zwei Versionen
     desselben Formulars in einem Paket bekommen getrennte Linien.
5. **Id-Umschreibung**: Alle neuen Formular-IDs werden vorab vergeben, dann
   werden `formId`, `widgetId`, `aqlFunctionId`, `aqlFunctionIds` und die
   Binding-IDs eigener Terminologien (die je Instanz anders lauten) auf das
   Zielsystem umgeschrieben. Dadurch funktionieren auch zyklische
   Kompositionen.
6. Eigene Terminologien werden angelegt, alle Konzepte eingespielt und, falls
   in der Quelle veröffentlicht, veröffentlicht. Dafür braucht der Importeur
   `terminology.manage` und `terminology.publish`.

Danach: Unterformulare veröffentlichen, dann die Komposition (eine
Komposition kann nur veröffentlichte Formulare einbetten). Das erledigt auf
Wunsch der Import („Formulare direkt veröffentlichen“). Er hält beim ersten
Formular an, das sich nicht veröffentlichen lässt oder das hier schon
bearbeitet wurde; der Rest bleibt Entwurf.

Ein Widget gilt als vorhanden, wenn seine Aktionen dieselben Formulare öffnen,
gleich in welcher Version.

## Mitgelieferte Pakete

Siehe [examples/bundles](../examples/bundles/README.md).

## App-Store-Hinweise

`manifest` ist die Store-Listung (Name, Version, Beschreibung, Quelle,
Bestandteile, Abhängigkeiten, Anforderungen). Neue Felder nur ergänzen, nie
umbenennen; eine inkompatible Änderung bekommt eine neue `bundleVersion`.

## Lokale Einreichung und Freigabe

Unter **OnEHR Hub → Formular einreichen** eine konkrete Version auswählen. Alternativ im Export
„Für den Hub vorbereiten“ öffnen. Paket-ID, Autor, Kategorie, Sprache, Lizenz und Beschreibung angeben,
optional ein anonymisiertes PNG bis 2 MiB anhängen und die Prüfung auf vertrauliche Inhalte bestätigen.
Die Einreichung lädt keine Daten zu GitHub hoch.

- `form.design` erlaubt das Einreichen und die Einsicht in eigene sowie freigegebene Pakete.
  Zur Auswahl aus der Formularliste wird wie im Studio zusätzlich `form.execute` verwendet.
- `system.configure` zusätzlich zu `form.design` berechtigt zur Prüfung aller Einreichungen.
  Im Reiter „Einreichungen“ die Paketdaten einschließlich der Skripte und Abfragen prüfen.
  Bei einer Rückgabe ist eine Begründung erforderlich. Die korrigierte Version kann erneut eingereicht werden.
  Administratoren können auch eigene Pakete freigeben. Es gibt keine erzwungene Vier-Augen-Prüfung.
- Die Freigabe macht die höchste freigegebene Version im lokalen Katalog sichtbar. Der Import bleibt ein
  separater bestätigungspflichtiger Schritt. Erst nach fachlicher Prüfung Formularteile und Formular publizieren.
- Die API exportiert die ausgewählte Version selbst erneut und vergleicht die Bestandteile mit der Vorschau.
  Änderungen erfordern eine neue Vorschau. Die Paket-ID ist an die Formularlinie gebunden.
  Entscheidungen werden einmalig gespeichert. Für eine neue Ausgabe eine neue Formularversion verwenden.

Die Einreichungen liegen unter `DATA_DIR/hub` im persistenten Anwendungsverzeichnis. Dieses Verzeichnis
mit sichern und vor öffentlichem Dateizugriff schützen. Die lokale Ablage benötigt ein Dateisystem mit
atomarem Umbenennen und Hardlinks. Getrennte Instanzen teilen keine Warteschlange. Die technische
Prüfung ersetzt weder die fachliche Freigabe noch die manuelle Kontrolle von Skripten, Screenshots,
Daten und Weitergaberechten.

## Terminologien nachreichen

Eine externe Terminologie (`terminology-reference`) ist **optional**, wenn alle Felder, die sie verwenden, die
Server-Validierung „Optional“ (`validationPolicy: 'best-effort'`) oder „Keine“ haben. Das Paket trägt dann `optional: true`:

- Der Import läuft auch, wenn der Terminologie-Anbieter oder die Terminologie fehlt, und nennt beides als Hinweis.
- Im Formular wird der Code von Hand eingegeben und mit Hinweis ungeprüft gespeichert.
- Sobald die Terminologie da ist, sucht und prüft dasselbe Feld. Ein ungültiger Code blockiert dann.

Steht ein Feld auf „Erforderlich“, bleibt das Speichern mit Code gesperrt, bis die Terminologie da ist. Ohne installierten
Anbieter ist der Import dann ein Konflikt.

**Hochladen:** „Terminologien“ → „Externe Terminologien“ listet alle Terminologien, auf die Formulare verweisen, und ob sie
vorhanden sind (`GET /api/terminology/references`). Gelesen werden ein FHIR-CodeSystem als JSON, eine Tabelle mit den
Spalten „code“ und „text“ und die Codetabelle des BfArM (`…_kodes.txt`). Gespeichert wird unter der Adresse, die die
Formulare verwenden (`POST /api/terminology/import`, Rechte `terminology.manage` und `terminology.publish`, höchstens
200.000 Codes). Eine vorhandene Version wird nie ersetzt. Felder ohne feste Version verwenden die neueste.

**Abhängigkeiten im Hub:** Die Paketdetails zeigen alles, was ein Paket außer seinem Inhalt braucht (EHRbase,
Terminologie-Anbieter, externe Terminologien, Script-Connectoren), ob es erforderlich oder optional ist und ob es hier
schon vorhanden ist. Die Angaben kommen aus dem Paket selbst.

**Plugin oder Terminologie?** Das Plugin ist die Verbindung zum Terminologieserver. ICD-10-GM, OPS usw. sind Inhalte auf
diesem Server. Sie bekommen kein eigenes Plugin, so bleiben neue Jahrgänge ein reiner Upload.
