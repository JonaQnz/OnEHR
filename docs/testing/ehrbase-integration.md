# Lokale EHRbase-Integrationstests

Der optionale Stack nutzt eine isolierte EHRbase auf Port `8082`, definiert in
`docker-compose.ehrbase-test.yml` (Services `ehrbase-test-db` und `ehrbase-test`,
Volume `ehrbase_test_data`). Er läuft allein, ohne den Dev-Stack und ohne die
Debug-Verbindungen in Forms.

Start:

```bash
docker compose -f docker-compose.ehrbase-test.yml up -d
```

`ehrbase-clinical-save.test.js` prüft das Speichern mit `vg_Diagnosis.v1.1.1` (OPT aus den
Engine-Fixtures): neu und ändern in einer CONTRIBUTION, Ablehnung bei veralteter Version,
Verlustschutz, unveränderter Zeitpunkt und Ordnerablage. Der Test legt eigene EHRs an und
gehört nur gegen eine Wegwerf-EHRbase. Eine andere Adresse setzt `EHRBASE_TEST_URL`.

`composition-save-plan.test.js` prüft den ganzen Ablauf eines zusammengesetzten Formulars mit echter
Datenbank: Sitzungen, Speicherplan, Auswahl bei mehreren Dokumenten, Prüfung
fremder Verweise, Konfliktauflösung, Nur-Anzeige-Abschnitte, Widget-Aktionen, Übernehmen mit Herkunft, technische Details,
Folgeschritte und CONTRIBUTION.

`basisdiagnosen-bundle.test.js` importiert und veröffentlicht das mitgelieferte Paket
`examples/bundles/basisdiagnosen.json`, importiert es erneut und speichert damit Diagnosen: neu, geändert und
übernommen in einer CONTRIBUTION.

`test-forms.test.js` füllt die Testformulare aus `tests/fixtures/test-forms` aus (Aufnahme und Diagnose, mit
Scripts, ICD-Codes und eigener Codeliste) und vergleicht die in EHRbase gespeicherte Composition Wert für Wert:
gemeinsam gespeichert, als Entwurf, einzeln, ohne Codes und mit einem aus dem Template erzeugten Formular. Mit
`TERMINOLOGY_TEST_URL=http://…/fhir` (Wegwerf-HAPI-Server) kommen die Codes aus einem echten Terminologieserver.
Dieselben Formulare füllt `apps/web/src/components/FormRuntime.testForms.test.tsx` in der Oberfläche aus, mit dem
echten Script-Worker. Beide Tests teilen sich die erwarteten Werte in `values.json`.

Diese drei brauchen zusätzlich eine leere Wegwerf-Datenbank mit allen Migrationen und werden ohne diese Angabe übersprungen:

```bash
FORMS_TEST_DATABASE_URL=postgresql://… npm run test:integration:ehrbase --workspace=api
```

Ein weiterer Test lädt zwei kleine `vg_`-Artefakte direkt aus dem öffentlichen
Modell-Repository und prüft die Kompatibilitätsgrenze mit der lokalen EHRbase:

```bash
npm run test:integration:ehrbase --workspace=api
```

Verwendete Fixtures:

- `vg_BodyWeight.v1.0.1`
- `vg_HeartRate.v1.0.1`

Die Dateien im angegebenen Ordner sind Template-JSON-Dateien (`*.t.json`) und
keine Compositions. Sie tragen zwar `adlVersion: "1.4"`, sind jedoch nicht das
von EHRbase erwartete ADL-1.4-OPT als XML. Der produktive EHRbase-Endpunkt
verlangt dieses XML-Format. Der Test erwartet deshalb bewusst
`415 Unsupported Media Type` und verhindert, dass diese Einschränkung
unbemerkt bleibt.

Sobald ein gleichwertiges `vg_`-OPT (ADL 1.4/XML) vorliegt, wird derselbe
Test zu einem echten Template/WebTemplate-Integrationstest aktiviert:

```bash
EHRBASE_TEST_VG_OPT_URL=https://.../vg_example.opt \
EHRBASE_TEST_VG_OPT_TEMPLATE_ID=vg_Example.v1 \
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
