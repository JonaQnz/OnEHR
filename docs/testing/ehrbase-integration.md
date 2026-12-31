# Lokale EHRbase-Integrationstests

## Alles auf einmal

```bash
npm ci
npm run build:packages
npm run build --workspace=api
npm run test:cdr                       # EHRbase 2.38.0
npm run test:cdr -- --ehrbase 2.30.0
npm run test:cdr -- --only rm-types    # nur Suiten, deren Dateiname den Text enthält
```

Das Skript startet eine leere EHRbase, HAPI FHIR und PostgreSQL in einem eigenen Compose-Projekt, führt alle Suiten aus und
entfernt die Container samt Daten wieder. Belegt werden nur die Loopback-Ports 15482, 18082 und 18083. Ein Lauf dauert etwa
anderthalb Minuten. Protokolle liegen unter `reports/cdr/`. `--publish` schreibt daraus die Seite
[Testergebnisse](results.md). Derselbe Befehl läuft in der CI für beide Versionen (`.github/workflows/cdr.yml`).

Suiten mit denselben Templates laufen nacheinander, alle anderen nebeneinander: EHRbase antwortet mit 500, wenn dasselbe
Template zweimal im selben Moment ankommt, und mit 409, wenn die ersten Anfragen an eine neue Instanz gleichzeitig eintreffen.
Nicht dabei ist `ehrbase-template-smoke.test.js`, weil er Dateien aus einem fremden Repository lädt.

Der Rest dieser Seite beschreibt die einzelnen Tests und den Betrieb des Teststacks von Hand.

## Teststack von Hand

Der optionale Stack nutzt eine isolierte EHRbase auf Port `8082`, definiert in
`docker-compose.ehrbase-test.yml` (Services `ehrbase-test-db` und `ehrbase-test`,
Volume `ehrbase_test_data`). Er läuft allein, ohne den Dev-Stack und ohne die
Debug-Verbindungen in Forms.

Start:

```bash
docker compose -f docker-compose.ehrbase-test.yml up -d
```

## Zwei Versionen von EHRbase

Die Tests müssen gegen beide Versionen bestehen: **2.30.0** (Vorgabe des Teststacks) und **2.38.0** (TEST-Umgebung in
`compose.yaml`). Die Version wählt `EHRBASE_TEST_VERSION`. Der eigene Projektname gibt ihr ein eigenes Volume, denn eine
Datenbank, die 2.38.0 schon geöffnet hat, gehört nicht wieder an 2.30.0. Beide Stacks nutzen Port 8082, also
nacheinander starten:

```bash
EHRBASE_TEST_VERSION=2.38.0 docker compose -p onehr-ehrbase-238 -f docker-compose.ehrbase-test.yml up -d
EHRBASE_TEST_VERSION=2.38.0 docker compose -p onehr-ehrbase-238 -f docker-compose.ehrbase-test.yml down -v
```

Worin sich die beiden unterscheiden, soweit es onEHR betrifft (gemessen am 28.12.2026):

| Fall | 2.30.0 | 2.38.0 | onEHR |
| --- | --- | --- | --- |
| Neues Dokument unter einer ID, die es schon gibt | 412 | 409 | Beides heißt: schon gespeichert. onEHR vergleicht dann mit dem Dokument im CDR |
| Veraltete Version ändern | 412 | 412 | Versionskonflikt |
| Veraltete Version zurückziehen | 409 | 409 | Versionskonflikt |
| Zeitpunkt ohne Sekunden, `2026-03-01T10:15` | kommt als `…T10:15:00` zurück | bleibt, wie er geschrieben wurde | Beides ist derselbe Zeitpunkt, auch bei reinen Uhrzeiten |

AQL vergleicht Zeitpunkte in beiden Versionen als Text. Mit 2.38.0 findet `= '2026-03-01T10:15:00'` deshalb kein Dokument
mit `2026-03-01T10:15`. Die Reihenfolge bei `ORDER BY` stimmt trotzdem.

## Was die Tests prüfen

`ehrbase-clinical-save.test.js` prüft das Speichern mit `test_Diagnosis.v1.1.1` (OPT aus den
Engine-Fixtures): neu und ändern in einer CONTRIBUTION, Ablehnung bei veralteter Version,
Verlustschutz, unveränderter Zeitpunkt und Ordnerablage. Der Test legt eigene EHRs an und
gehört nur gegen eine Wegwerf-EHRbase. Eine andere Adresse setzt `EHRBASE_TEST_URL`.

**Kein Test liest oder überschreibt die `config.json` des Repositorys**, denn sie führt oft zu einem echten System. In
Dateien, die mit `node --test` laufen, zählt nur der Ordner in `DATA_DIR`, ohne Angabe ein leerer Temp-Ordner. Das gilt
nicht für Prozesse, die ein Test mit eigener Umgebung startet, und nicht für Skripte, die man von Hand aufruft. Diese
brauchen ein `DATA_DIR` mit eigener `config.json`.

`composition-save-plan.test.js` prüft den ganzen Ablauf eines zusammengesetzten Formulars mit echter
Datenbank: Sitzungen, Speicherplan, Auswahl bei mehreren Dokumenten, Prüfung
fremder Verweise, Konfliktauflösung, Nur-Anzeige-Abschnitte, Widget-Aktionen, Übernehmen mit Herkunft, technische Details,
Folgeschritte und CONTRIBUTION. Nach jedem Speichern vergleicht er die
[Formularinstanz](../concepts/formularinstanzen.md) mit den Dokumenten, die wirklich in EHRbase liegen.

`form-instance.test.js` lässt onEHR das Template der Formularinstanz bereitstellen,
prüft, dass ein vorhandenes bleibt, und speichert, liest und sucht ein Dokument damit. `form-identity.test.js` prüft an der
Datenbank, dass alle Versionen eines Formulars dieselbe Formular-ID tragen, auch nach einem Import, dass jede veröffentlichte
Version eine Prüfsumme hat und dass ältere Zeilen beides beim Start bekommen. Dazu kommen die Versionsnummer beim Import und
die Suche nach der passenden Formularversion.

`packages/formbuilder-plugin-hapi-terminology/tests/import.integration.test.js` lädt mit `HAPI_TEST_URL=http://…/fhir`
(Wegwerf-HAPI-Server) eine Terminologie hoch, nach der vorher schon gesucht wurde, und danach eine neuere Version.

`test-forms.test.js` füllt die Testformulare aus `tests/fixtures/test-forms` aus (Aufnahme und Diagnose, mit
Scripts, ICD-Codes und eigener Codeliste) und vergleicht die in EHRbase gespeicherte Composition Wert für Wert:
gemeinsam gespeichert, als Entwurf, einzeln, ohne Codes und mit einem aus dem Template erzeugten Formular. Mit
`test_messreihe.v1` (aus den Engine-Fixtures) kommen mehrere Messungen, Laborbefunde und Verordnungen in einem Formular
dazu, die gespeichert, wieder geöffnet, geändert, ergänzt und entfernt werden. Die Codes prüft ein Ersatz im Test. Mit
`TERMINOLOGY_TEST_URL=http://…/fhir` (Wegwerf-HAPI-Server) kommen sie im letzten Test aus einem echten
Terminologieserver.
Mit gestörter Verbindung prüft er außerdem, dass eine verlorene Antwort, ein Abbruch oder ein Doppelklick genau ein
ausgefülltes Formular ergibt und dass eine abgelehnte Formularinstanz auch kein klinisches Dokument hinterlässt. Die Akte
findet die ausgefüllten Formulare danach allein aus EHRbase wieder, auch mit geleerter Tabelle und nach „Neu aufbauen“.
Er ändert einen Teil nachträglich, bestimmt den Zustand jedes verwiesenen Dokuments (auch bei verweigertem Zugriff und
abgebrochener Verbindung) und spielt eine Neuinstallation durch: Formulare löschen, Paket mit früheren Versionen importieren,
und jedes gespeicherte Formular findet genau die Version, mit der es ausgefüllt wurde.
Ein weiterer Test legt lückenhafte Dokumente an, wie sie vor Dezember 2026 entstanden, und lässt das Kommando zur
[Prüfung älterer Dokumente](../concepts/datenverhalten.md#ältere-dokumente-prüfen-befund-13) laufen. Datenbank und
EHRbase müssen danach unverändert sein.
Dieselben Formulare füllt `apps/web/src/components/FormRuntime.testForms.test.tsx` in der Oberfläche aus, mit dem
echten Script-Worker. Beide Tests teilen sich die erwarteten Werte in `values.json`.

Diese drei brauchen zusätzlich eine leere Wegwerf-Datenbank mit allen Migrationen und werden ohne diese Angabe übersprungen:

```bash
FORMS_TEST_DATABASE_URL=postgresql://… npm run test:integration:ehrbase --workspace=api
```

`ehrbase-template-smoke.test.js` lädt das Template des Pakets „Vitalzeichen“ (`onehr_vitalzeichen.v1`, ADL-1.4-OPT als
XML) hoch und liest sein WebTemplate zurück. Dieselbe Adresse lehnt JSON mit `415 Unsupported Media Type` ab. Auch das
prüft der Test, damit eine Änderung in EHRbase auffällt:

```bash
npm run test:integration:ehrbase --workspace=api
```

Aufräumen inklusive der Testdaten:

```bash
docker compose -f docker-compose.ehrbase-test.yml down -v
```

> **Achtung:** Das Volume `ehrbase_test_data` ist mit der lokalen Debug-EHRbase
> geteilt (`./scripts/debug-ehrbase.sh on`). `down -v` löscht daher auch die
> Debug-Daten, und `./scripts/debug-ehrbase.sh reset` löscht die Daten dieses
> Integrationstests. Nur aufräumen, wenn beide Seiten ihre Daten nicht mehr
> brauchen.

## Mobilitätsverlauf im Hub

Der separate Test verwendet nur die beiden fest eingetragenen Loopback-Ports 15482 (PostgreSQL)
und 18082 (EHRbase). Ausschließlich auf einem isolierten Entwicklungsrechner betreiben.
Die Wegwerf-Datenbanken sind für diesen Test ohne lokale Anmeldung erreichbar.
Das Projekt darf keine anderen Daten enthalten. Vorab die API einschließlich ihrer Pakete bauen.

```bash
docker compose -p onehr-hub-check -f docker-compose.ehrbase-test.yml -f tests/fixtures/hub-stack.yml up -d
DATABASE_URL=postgresql://postgres@127.0.0.1:15482/hub_test node_modules/.bin/prisma migrate deploy --schema apps/api/prisma/schema.prisma
# Nach Bereitschaft der EHRbase
HUB_TEST=1 HUB_FRESH=1 HUB_TRANSFER=write node --test apps/api/tests/integration/mobilitaet-bundle.test.js
```

Der Test importiert das mitgelieferte Paket, veröffentlicht die beiden Formulare, importiert erneut
und exportiert die installierte Fassung nach `node_modules/.cache/mobility-transfer.json`. Zwei
synthetische Einheiten werden gespeichert, per Widget abgerufen und die neueste als Formular geladen.
Ein anderes EHR muss für beide Abfragen leer bleiben.

Für den Transfer auf eine leere Zielinstanz ausschließlich das temporäre Testprojekt nach diesem Lauf
mit `docker compose -p onehr-hub-check -f docker-compose.ehrbase-test.yml -f tests/fixtures/hub-stack.yml down -v`
entfernen. Start und Migration wiederholen und beim zweiten Testlauf `HUB_TRANSFER=read` setzen.
Dadurch wird der erste Export durch den Registry-Prüfer geschickt und als Eingabe für den zweiten
Durchlauf verwendet. Anschließend den Teststack wieder entfernen.

## Trink- und Schlafprotokoll mit HAPI FHIR

Für diese beiden Pakete den oben beschriebenen leeren Hub-Teststack mit zusätzlichem
`--profile terminology` vor `up -d` starten. Dieselbe Migration ausführen. Sobald EHRbase und
`http://127.0.0.1:18083/fhir/metadata` antworten, im Projektstamm
`HUB_DIARIES=1 node --test apps/api/tests/integration/diary-bundles.test.js` ausführen.
Der Test legt eigene CodeSystems und ValueSets an, prüft Wiedereinfuhr, Skriptquelltext,
HTTP-Einreichung und Freigabe, speichert je einen synthetischen Datensatz und vergleicht
Einheiten, TERM_MAPPING und die vier AQL-Resultate mit den erwarteten Werten. Die Berechnung
selbst wird separat mit dem echten Skript-Worker in den Webtests geprüft.
Beim Entfernen dieses Teststacks ebenfalls `--profile terminology` vor `down -v` angeben.

## Gleichzeitige Formularbearbeitung

Der Test startet die HTTP-API mit zwei simulierten Benutzerkonten. Er legt synthetische
Formulare und Sitzungen an und entfernt sie nach dem Lauf. Er benötigt nur den isolierten
PostgreSQL-Dienst des Hub-Teststacks. Port 15482 muss frei sein. Nach dem Paketbuild
und mit installiertem Prisma-Client im Projektverzeichnis ausführen.

```bash
docker compose -p onehr-concurrency-check -f docker-compose.ehrbase-test.yml -f tests/fixtures/hub-stack.yml up -d --wait hub-db
DATABASE_URL=postgresql://postgres@127.0.0.1:15482/hub_test node_modules/.bin/prisma migrate deploy --schema apps/api/prisma/schema.prisma
npm run build --workspace=api
FORM_CONCURRENCY_TEST=1 node --test apps/api/tests/integration/form-concurrency.test.js
docker compose -p onehr-concurrency-check -f docker-compose.ehrbase-test.yml -f tests/fixtures/hub-stack.yml down -v
```

Geprüft werden konkurrierende Änderungen, Versionsvergabe bei Paketupdates und
Wiederherstellung, Veröffentlichung, veraltete Aktionen, Wiederaufnahme und
Zugriffstrennung. Die Datenbanktests laufen separat von den regulären Unit-Tests.

## Anamnesepakete

In der isolierten Testumgebung mit PostgreSQL, EHRbase und dem Profil `terminology` die Variablen
`FORMS_TEST_DATABASE_URL`, `EHRBASE_TEST_URL` und `TERMINOLOGY_TEST_URL` wie oben setzen.
Nur eine wegwerfbare Testdatenbank verwenden.

```sh
HUB_BASICS=1 node --test --test-concurrency=1 apps/api/tests/integration/basis-bundles.test.js
```

Der Anamnesetest prüft pro Paket Import, Veröffentlichung, erneuten Import, Export, Code und
Namensraum des gespeicherten TERM_MAPPING, Detailangaben und die Dokumentreferenz aus der AQL-Abfrage.
Die Webtests prüfen die abschaltbaren Gruppen und die Zeitvalidierung im Skript-Worker.
