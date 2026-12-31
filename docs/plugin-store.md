# Plugin-Store

**Administration → Plugins** zeigt die Plugins auf diesem Server und die freigegebenen aus dem Hub. Nötig ist das Recht
`plugin.configure`.

Der Hub läuft lokal auf dem Server, wie bei den Formularen ohne GitHub-Ziel. GitHub ist dafür nicht nötig. Der Weg eines Plugins:
einreichen, prüfen und freigeben, per Klick installieren.

**Ein Plugin ist Servercode.** Es läuft im Server und kann auf alles zugreifen, auch auf Patientendaten. Die Freigabe ist deshalb die
eigentliche Schranke: Installieren lässt sich nur, was hier freigegeben ist, und genau so, wie es freigegeben wurde.

## Details

„Details“ zeigt erste Schritte, Bilder, Abhängigkeiten, Paketinhalt, Rechte und den Quelltext. Bei den Abhängigkeiten steht:

- **andere Plugins:** ob sie laufen, ausgeschaltet sind oder fehlen, und umgekehrt, welche Plugins dieses hier brauchen.
- **eigene Dienste** wie ein HAPI-FHIR-Server: ob sie erreichbar sind. Gefragt wird nur bei eingeschaltetem Plugin und nur, wenn onEHR den
  Dienst prüfen kann, sonst steht dort „Nicht geprüft“.

## Einschalten

„Einschalten prüfen“ zeigt zuerst, was passiert: welche Plugins angehen, welche Rechte sie nutzen und welche Dienste nötig sind. Erst „Rechte
bestätigen und einschalten“ führt Code aus.

- Abhängigkeiten, die auf dem Server vorhanden sind, werden mit eingeschaltet, zuerst sie, dann das Plugin. Beispiel: Der ICD-10-GM-Import
  schaltet das HAPI-Plugin mit ein.
- Eine fehlende Abhängigkeit wird angezeigt, sperrt aber nicht.
- **Dienste startet onEHR nicht.** Den HAPI-Server startet, wer den Server betreibt: `docker compose up -d terminology-db terminology`.
- Die Rechte sind Angaben des Plugins, keine technische Grenze. Verlangt der Code mehr, als in der `package.json` steht, wird er nicht aktiviert.
- Ein- und Ausschalten steht im Audit-Protokoll (`plugin.enabled`, `plugin.disabled`). Lässt sich das Einschalten nicht protokollieren, bleibt das Plugin aus.
- Geänderte Einstellungen stehen dort als `plugin.settings.updated`, nur mit den Namen der geänderten Felder, nie mit Werten.
- Plugins aus `FORM_BUILDER_PLUGINS` sind nach einem Neustart wieder an.
- „Fest eingebaut“ (Klinische Scores) gehört zur Anwendung und hat keinen Schalter.

## Installieren, aktualisieren, entfernen

„Installieren prüfen“ in den Details zeigt, was passiert, „Rechte bestätigen und installieren“ führt es aus. Benötigte Plugins aus dem
lokalen Hub werden mit installiert und eingeschaltet. Ein Neustart ist nicht nötig.

- Der Server nimmt den Quelltext aus dem Hub, vergleicht die Prüfsumme und übersetzt ihn selbst. Er prüft dabei die Syntax, nicht die Typen.
- **Er lädt nichts nach.** Es gibt kein `npm install`. Bibliotheken müssen schon auf dem Server sein und zur verlangten Version passen, sonst
  lehnt er mit Begründung ab. Das gilt auch für Plugins mit eigener Oberfläche (`./frontend`). Beide kommen nur mit dem nächsten Image.
- **Update:** Ein eingeschaltetes Plugin läuft danach mit der neuen Version weiter. Startet sie nicht, bleibt die alte.
- **Entfernen** geht bei ausgeschalteten Plugins aus dem Hub. Was zum Image gehört, bleibt.
- Liegt ein Plugin im Image und im Hub vor, gilt die höhere Version.
- Im Audit-Protokoll stehen `plugin.installed` mit Version und Prüfsumme und `plugin.removed`. Ohne Eintrag wird nichts installiert.

Installierte Plugins liegen unter `DATA_DIR/plugin-packages`, überstehen also ein neues Image. Verhindert eines den Start des Servers: seinen Ordner
dort löschen und neu starten.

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
    "services": [{ "name": "Downloadseite des BfArM (Internet)", "text": "Ohne Internetzugang die ZIP-Datei selbst herunterladen …" }],
    "provides": ["Abschnitt „Kataloge“ unter Terminologien"],
    "steps": ["Unter Terminologien bei „Kataloge“ auf „Einspielen“ klicken."],
    "openAt": "/terminology"
  }
}
```

`permissions` muss dem Manifest entsprechen. `requires` nennt eine Fähigkeit, `plugin` ist nur ein Vorschlag, wer sie liefert.
`provides` ist der Paketinhalt, `steps` sind die ersten Schritte. `openAt` ist die Seite für „Einrichten und benutzen“, falls das Plugin
woanders benutzt wird; Einstellungen und eigene Bereiche stehen ohnehin in den Details. Autor und Lizenz kommen aus `author` und `license`.
`connectionAuth` nennt die Anmeldearten für Systemverbindungen, die das Plugin mitbringt, z. B. `["meine-plattform"]`. Nutzt eine gespeicherte
Verbindung eine davon, startet onEHR das Plugin von selbst, und es lässt sich nicht ausschalten.
Übersetzungen dieser Angaben und aller übrigen Texte des Plugins stehen in `locales/<Sprache>.json` neben der `package.json`, siehe [languages.md](languages.md).
Ein Dienst kann `"check": "terminology"` oder `"check": "ehrbase"` angeben, dann zeigt der Store, ob er erreichbar ist.

**Bilder** liegen als PNG im Ordner `screenshots/` des Plugins, höchstens vier mit je 2 MB, in der Reihenfolge der Dateinamen. Sie sind Teil
der Plugin-Datei, die Prüfsumme gilt also auch für sie. Dateinamen, die mit `screenshot` beginnen, vermeiden: `.dockerignore` lässt sie weg.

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
vor dem Einsetzen in HTML maskieren. Neu gezeichnet wird eine eigene Seite erst, wenn das Formular abgesendet oder zurückgezogen ist; das
erste Speichern lässt sie stehen.

Bei `slot: 'session'` nennt `action.metadata` den Stand des Formulars: `status` und `mode`. Bei `mode: 'view'` ist es nur zum Ansehen offen.

Aufrufbar ist nur, was unter `actions` steht. Mit `{ run, readsOnly: true }` geht eine Aktion auch noch nach dem Absenden des Formulars.
Beide Grenzen prüft der Server. Der Rahmen schützt die Oberfläche, nicht den Server: Dort läuft das Plugin weiter mit allen Rechten.

Einstellungen brauchen keine eigene Oberfläche: onEHR zeichnet sie aus dem `propertySchema`. `group: 'SMTP-Server'` an einem Feld fasst
zusammengehörige Felder unter einer Überschrift zusammen. `format` (`uri`, `email`) und `enum` prüft auch der Server.

**Werte ins offene Formular:** Eine Aktion einer `session`-Ansicht kann `formValues` zurückgeben, `{ feldId: wert }`. Die Werte erscheinen im
Formular; prüfen und speichern muss sie der Mensch davor. In ein abgeschlossenes Formular schreibt onEHR nichts.

**Mehr Zeit:** Aktionen und Ansichten dürfen zehn Sekunden brauchen. Mit `timeoutMs` geht mehr, höchstens zwei Minuten.

## Daten von onEHR

Neben Einstellungen und Ablage (`context.storage`) bekommt ein Plugin je nach Recht:

| Aufruf | Recht | |
| --- | --- | --- |
| `context.patients.find(nummer)` | `patient:read` | Patient aus der Liste |
| `context.patients.save({ … })` | `patient:write` | anlegen (mit Akte in EHRbase) oder Stammdaten aktualisieren |
| `context.records.forms()`, `.definition(id)`, `.list({ … }, { userId, purpose })` | `records:read` | abgesendete Dokumente über alle Patienten; je Dokument die letzte Version, ohne zurückgezogene |

Änderungen und jedes Lesen über `records` stehen im Protokoll. `records:read` ist weitreichend: Solche Daten nur in Ansichten mit
`slot: 'plugin'` zeigen, die Administratoren vorbehalten sind.

Eine Anmeldeart (`registerConnectionAuthProvider`) nennt ihre Angaben zur Verbindung unter `fields`. onEHR speichert sie mit; Felder mit
`type: 'secret'` zeigt es nie wieder an und verlangt sie neu, wenn sich die Adresse ändert.

Plugins mit `registerView` lassen sich per Klick aus dem Hub installieren. Nur ein Modul für die Web-App (`exports["./frontend"]`, z. B. ein
eigenes Formularfeld) braucht das nächste Image.

## Einreichen

- **Plugin auf diesem Server:** in den Details „Für den Hub vorbereiten“ öffnen, Autor, Lizenz und Sprache angeben, „Im lokalen Hub
  einreichen“. Eigene Screenshots sind möglich und ersetzen die mitgelieferten. Bitte keine Patientendaten zeigen.
- **Plugin von einem anderen onEHR:** dort „Einreichung herunterladen“, hier unter **Einreichungen** als „Vorbereitete Datei“ auswählen.

Die Einreichung enthält Bilder und Quelltext ohne `dist`, `node_modules`, versteckte Dateien und Verknüpfungen. Geprüft werden Aufbau, Angaben,
Dateinamen, Installationsskripte, Herkunft der Abhängigkeiten und einfache Muster für Zugangsdaten. Der Code wird nicht ausgeführt.

## Prüfen

Unter **Einreichungen** „Ansehen“ öffnen, den ganzen Quelltext und die Abhängigkeiten lesen, dann freigeben oder mit Begründung
zurückgeben. Dafür braucht es zusätzlich das Recht `system.configure`. **Ob der Code vertrauenswürdig ist, entscheidet nur die Person, die
ihn liest.**

- Eine Freigabe zeigt das Plugin im Katalog. Ab dann kann es jede Person mit `plugin.configure` installieren.
- Eine Entscheidung ist endgültig. Eine zurückgegebene Version kann neu eingereicht werden, eine freigegebene braucht eine neue Nummer.
- Der Katalog zeigt die höchste freigegebene Version.

Einreichungen und Entscheidungen liegen unter `DATA_DIR/plugin-hub`. Dieser Ordner, `DATA_DIR/plugin-packages` (installierte Plugins) und
`DATA_DIR/plugins` (Daten der Plugins) gehören in die Datensicherung.

## Mit dem Image ausliefern

Der Weg für Plugins mit eigener Oberfläche oder neuen Bibliotheken, und für alle, die im Betrieb nichts installieren wollen. Im
Quellprojekt, nicht auf dem Server. Datei und Befehl stehen in den Plugin-Details. Braucht das Plugin weitere aus dem Hub, die hier
fehlen, sind deren Dateien und Befehle mit dabei:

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
hoch. Plugins aus diesem Katalog lassen sich nicht direkt installieren: „Zur Prüfung übernehmen“ legt sie unter **Einreichungen** ab, und
erst nach der Freigabe hier geht es weiter. In einem öffentlichen Repository ist die Datei sofort sichtbar, schon vor der Freigabe. Mehr dazu in
[registry-kit/README.md](../registry-kit/README.md).

## Grenzen

- Die Prüfsumme belegt, dass die Datei zum Katalog passt, nicht wer sie geschrieben hat. Signaturen gibt es noch nicht.
- Der lokale Hub gehört zu einem Server. Andere onEHR sehen ihn nicht.
- Laufen mehrere API-Prozesse mit demselben `DATA_DIR`, sehen die anderen ein neues Plugin erst nach einem Neustart eingeschaltet.

Code: `registry-kit/plugin.cjs` (Prüfung), `scripts/add-plugin.mjs`, `apps/api/src/routes/pluginHubRoutes.ts`,
`apps/api/src/services/{hubStore,pluginSourceService}.ts`, `apps/api/src/plugins/{pluginRegistry,pluginInstaller}.ts`, `apps/web/src/pages/Plugins.tsx`,
`apps/web/src/components/PluginDetails.tsx`.
