# Plugin-Store

**Administration → Plugins** zeigt die Plugins auf diesem Server und die aus den eingetragenen Hub-Katalogen. Nötig ist das Recht
`plugin.configure`.

Der Hub ist derselbe wie für Formulare: ein GitHub-Repository mit einem statischen Katalog. Ein Unterschied bleibt: Ein Formular ist
ein Datenpaket und wird im Betrieb importiert. Ein Plugin ist Servercode. **onEHR lädt keinen Plugin-Code im laufenden Betrieb nach.**
Neue Plugins kommen über das Quellprojekt in das nächste Image.

## Einschalten

„Einschalten …“ öffnet die Details mit Rechten und Abhängigkeiten. Erst „Rechte bestätigen und einschalten“ führt den Code aus.

- Eine fehlende Abhängigkeit wird angezeigt, sperrt aber nicht. Eigene Dienste wie ein HAPI-FHIR-Server werden nur genannt, nicht geprüft.
- Die Rechte sind Angaben des Plugins, keine technische Grenze. Verlangt der Code mehr, als in der `package.json` steht, wird er nicht aktiviert.
- Ein- und Ausschalten steht im Audit-Protokoll (`plugin.enabled`, `plugin.disabled`). Lässt sich das Einschalten nicht protokollieren, bleibt das Plugin aus.
- Plugins aus `FORM_BUILDER_PLUGINS` sind nach einem Neustart wieder an.
- „Fest eingebaut“ (Klinische Scores) gehört zur Anwendung und hat keinen Schalter.

## Angaben in der package.json

Sie stehen dort und nicht nur im Manifest, damit der Store sie zeigen kann, ohne das Plugin auszuführen.

```json
{
  "displayName": "ICD-10-GM-Import (BfArM)",
  "description": "Lädt die ICD-10-GM vom BfArM …",
  "onehr": {
    "category": "Terminologie",
    "permissions": ["network:request"],
    "requires": [{ "type": "terminologyProvider", "capability": "import", "plugin": "formbuilder-plugin-hapi-terminology" }],
    "services": [],
    "openAt": "/terminology"
  }
}
```

`permissions` muss dem Manifest entsprechen. `requires` nennt eine Fähigkeit, `plugin` ist nur ein Vorschlag, wer sie liefert.
`openAt` ist die Seite für „Einrichten und benutzen“.

## GitHub-Hub einrichten (einmalig, von Hand)

Gibt es schon einen Hub für Formulare, dessen `build.mjs` ersetzen und `plugin.mjs` ergänzen. Sonst:

1. Auf GitHub ein eigenes Repository mit dem Standardbranch `main` anlegen und den Inhalt von `registry-kit/` samt `.github` übernehmen.
2. **Settings → Pages**: als Quelle „GitHub Actions“ wählen.
3. `main` schützen: Pull Request, Freigabe durch eine zuständige Person und den Check `validate` verlangen.
4. In onEHR unter **Einstellungen** beim Hub die Katalog-URL `https://OWNER.github.io/REPO/registry.json` als Quelle und `OWNER/REPO` als
   GitHub-Ziel für Einreichungen eintragen. „Katalog prüfen“ nennt die Zahl der Pakete und Plugins.

Mehr dazu in [registry-kit/README.md](../registry-kit/README.md).

## Ein Plugin einreichen

1. In den Plugin-Details „Für den Hub vorbereiten“ öffnen, Autor, Lizenz und Sprache angeben, „Einreichung herunterladen“. Die Datei
   enthält den Quelltext ohne `dist`, `node_modules`, versteckte Dateien und Verknüpfungen. onEHR lädt nichts hoch.
2. „Datei auf GitHub einreichen“ öffnet den Ordner `submissions/`. Datei hochladen und Pull Request anlegen. In einem öffentlichen
   Repository ist sie sofort sichtbar, also vorher prüfen.
3. GitHub prüft Aufbau, Angaben, Dateinamen, Installationsskripte, Herkunft der Abhängigkeiten und einfache Muster für Zugangsdaten. Es führt den Code nicht aus.
   **Ob der Code vertrauenswürdig ist, entscheidet nur die Person, die ihn liest und freigibt.**
4. Nach dem Merge steht die höchste Version im Katalog. Jede Version hat eine eigene Nummer.

## Ein Plugin aus dem Hub aufnehmen

Im Quellprojekt, nicht auf dem Server. Datei und Befehl stehen in den Plugin-Details:

```bash
node scripts/add-plugin.mjs formbuilder-plugin-name-1.0.0.json --sha256 PRUEFSUMME
```

Das Skript vergleicht die Prüfsumme und schreibt den Quelltext nach `packages/`. Für ein Update `--replace` anhängen; der vorhandene
Ordner wird dabei ersetzt. Danach:

1. Den Quelltext lesen, auch die neuen Abhängigkeiten. `npm install` und der Build führen fremden Code aus.
2. In der `package.json` des Projekts das Paket in `build:packages` ergänzen (`--workspace=formbuilder-plugin-name`).
3. `npm install` ausführen, damit `package-lock.json` das Paket kennt.
4. Für das Entwicklungs-Image in `Dockerfile.api` die beiden `COPY`-Zeilen wie bei den anderen Plugins ergänzen. `Dockerfile` für TEST und
   Produktion übernimmt neue Pakete von selbst.
5. Bringt das Plugin eigene Oberfläche mit (`./frontend`), es in `apps/web/src/plugins/frontendPluginCatalog.ts` eintragen.
6. Tests ausführen und den üblichen Weg über Pull Request und Freigabe gehen. Nach dem Ausrollen ist das Plugin da und ausgeschaltet.

## Grenzen

- Die Prüfsumme belegt, dass die Datei zum Katalog passt, nicht wer sie geschrieben hat. Signaturen gibt es noch nicht.
- Der lokale Hub (Einreichung ohne GitHub) gilt nur für Formulare.

Code: `registry-kit/plugin.mjs` (Prüfung), `scripts/add-plugin.mjs`, `apps/api/src/plugins/pluginRegistry.ts`,
`apps/api/src/services/pluginSourceService.ts`, `apps/web/src/pages/Plugins.tsx`.
