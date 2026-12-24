# Plugin-Store

**Administration → Plugins** zeigt die Plugins auf diesem Server und die freigegebenen aus dem Hub. Nötig ist das Recht
`plugin.configure`.

Der Hub läuft lokal auf dem Server, wie bei den Formularen ohne GitHub-Ziel. GitHub ist dafür nicht nötig. Ein Unterschied bleibt: Ein
Formular ist ein Datenpaket und wird im Betrieb importiert. Ein Plugin ist Servercode. **onEHR lädt keinen Plugin-Code aus dem Hub im
laufenden Betrieb.** Neue Plugins kommen über das Quellprojekt in das nächste Image.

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
`openAt` ist die Seite für „Einrichten und benutzen“, falls das Plugin woanders benutzt wird. Einstellungen und eigene Bereiche stehen
ohnehin in den Details.

## Eigene Oberfläche

Ein Plugin mit dem Erweiterungspunkt `ui` bringt mit `registerView` eigene Bereiche mit:

- `slot: 'plugin'`: in den Details des Plugins, direkt über seinen Einstellungen. Nötig ist `plugin.configure`.
- `slot: 'session'`: neben dem geöffneten Formular, nur für Personen, denen die Sitzung gehört.

```ts
context.registerView({
  key: 'labor-status', viewId: 'labor.status', label: 'Laborstatus', slot: 'plugin',
  render: async () => ({ blocks: [
    { type: 'stats', items: [{ label: 'Offen', value: 3, tone: 'warning' }] },
    { type: 'buttons', buttons: [{ actionId: 'labor.sync', label: 'Jetzt abgleichen' }] },
  ] }),
  actions: { 'labor.sync': async () => ({ message: 'Abgeglichen.' }) },
});
```

**Bausteine** (`blocks`) zeichnet onEHR im eigenen Stil: `text`, `stats`, `table`, `form`, `buttons`. Das ist der Normalfall. Nach jedem
Knopf wird die Ansicht neu geladen. Eingaben stehen in `action.input`; sie kommen aus dem Browser und müssen geprüft werden.

**Eigene Seite** (`{ html }`) für alles andere, mit eigenem CSS und Skript. Sie läuft in einem abgeschotteten Rahmen: kein Zugriff auf
onEHR, die Anmeldung oder das Netzwerk, Bilder nur als `data:`. Das Skript erreicht das Plugin mit `await onehr.run('labor.sync', { … })`
und bekommt `{ data, message }` zurück. Das Skript läuft, sobald der Inhalt steht; auf `load` muss es nicht warten. Werte aus Formularen
vor dem Einsetzen in HTML maskieren.

Aufrufbar ist nur, was unter `actions` steht. Mit `{ run, readsOnly: true }` geht eine Aktion auch noch nach dem Absenden des Formulars.
Beide Grenzen prüft der Server. Der Rahmen schützt die Oberfläche, nicht den Server: Dort läuft das Plugin weiter mit allen Rechten.

Einstellungen brauchen keine eigene Oberfläche: onEHR zeichnet sie aus dem `propertySchema`. `group: 'SMTP-Server'` an einem Feld fasst
zusammengehörige Felder unter einer Überschrift zusammen. `format` (`uri`, `email`) und `enum` prüft auch der Server.

Eine Anmeldeart (`registerConnectionAuthProvider`) nennt ihre Angaben zur Verbindung unter `fields`. onEHR speichert sie mit; Felder mit
`type: 'secret'` zeigt es nie wieder an und verlangt sie neu, wenn sich die Adresse ändert.

## Einreichen

- **Plugin auf diesem Server:** in den Details „Für den Hub vorbereiten“ öffnen, Autor, Lizenz und Sprache angeben, „Im lokalen Hub
  einreichen“.
- **Plugin von einem anderen onEHR:** dort „Einreichung herunterladen“, hier unter **Einreichungen** als „Vorbereitete Datei“ auswählen.

Die Einreichung enthält den Quelltext ohne `dist`, `node_modules`, versteckte Dateien und Verknüpfungen. Geprüft werden Aufbau, Angaben,
Dateinamen, Installationsskripte, Herkunft der Abhängigkeiten und einfache Muster für Zugangsdaten. Der Code wird nicht ausgeführt.

## Prüfen

Unter **Einreichungen** „Ansehen“ öffnen, den ganzen Quelltext und die Abhängigkeiten lesen, dann freigeben oder mit Begründung
zurückgeben. Dafür braucht es zusätzlich das Recht `system.configure`. **Ob der Code vertrauenswürdig ist, entscheidet nur die Person, die
ihn liest.**

- Eine Freigabe zeigt das Plugin im Katalog. Sie installiert nichts und schaltet nichts ein.
- Eine Entscheidung ist endgültig. Eine zurückgegebene Version kann neu eingereicht werden, eine freigegebene braucht eine neue Nummer.
- Der Katalog zeigt die höchste freigegebene Version.

Einreichungen und Entscheidungen liegen unter `DATA_DIR/plugin-hub`. Der Ordner gehört in die Datensicherung.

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

## Später: eigenes GitHub-Repository

Optional. Plugins bekommen ein eigenes Repository, getrennt vom Quellprojekt und vom Hub der Formulare. Dafür gibt es die eigene, leere
Einstellung **Einstellungen → Plugin-Hub**. Von Hand einzurichten:

1. Repository mit dem Standardbranch `main` anlegen und den Inhalt von `registry-kit/` samt `.github` übernehmen.
2. **Settings → Pages**: als Quelle „GitHub Actions“ wählen.
3. `main` schützen: Pull Request, Freigabe durch eine zuständige Person und den Check `validate` verlangen.
4. In onEHR unter **Einstellungen → Plugin-Hub** `https://OWNER.github.io/REPO/registry.json` als Quelle und `OWNER/REPO` als GitHub-Ziel
   eintragen.

Danach erscheint beim Einreichen zusätzlich „Datei auf GitHub einreichen“. Der Link öffnet nur den Ordner `submissions/`; onEHR lädt nichts
hoch. In einem öffentlichen Repository ist die Datei sofort sichtbar, schon vor der Freigabe. Mehr dazu in
[registry-kit/README.md](../registry-kit/README.md).

## Grenzen

- Die Prüfsumme belegt, dass die Datei zum Katalog passt, nicht wer sie geschrieben hat. Signaturen gibt es noch nicht.
- Der lokale Hub gehört zu einem Server. Andere onEHR sehen ihn nicht.

Code: `registry-kit/plugin.cjs` (Prüfung), `scripts/add-plugin.mjs`, `apps/api/src/routes/pluginHubRoutes.ts`,
`apps/api/src/services/{hubStore,pluginSourceService}.ts`, `apps/api/src/plugins/pluginRegistry.ts`, `apps/web/src/pages/Plugins.tsx`.
