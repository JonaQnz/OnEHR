# OnEHR vor einem Release prüfen

Die Tests schreiben Formulare, Sitzungen, Testpatienten, Terminologien und klinische Dokumente. Dafür eine **isolierte Wegwerfumgebung** verwenden. Für die Beispiele unten muss der [Hub-Teststack](ehrbase-integration.md) mit dem Profil `terminology` laufen. Die OnEHR-Datenbank muss migriert sein. Die Tests setzen JavaScript-Builds der Pakete und der API voraus.

## 1. Installation und Datenbank

Im Projektstamm ausführen. Die PostgreSQL-URL verweist auf die separate Testinstanz. Der Benutzer muss temporäre Datenbanken anlegen dürfen. Die Anwendung selbst braucht diese Berechtigung für den normalen Betrieb nicht.

```bash
export ONEHR_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:15482/postgres
export ONEHR_TEST_REQUIRE_POSTGRES=1
export HAPI_TEST_URL=http://127.0.0.1:18083/fhir
npm ci --no-audit --no-fund --loglevel=error && npm test
npm run build --workspace=web
```

Ohne Testserver überspringt der reguläre Lauf die elf PostgreSQL-Fälle, sofern auch keine lokalen Server-Binärdateien verfügbar sind. Der Pflichtmodus beendet den Lauf in diesem Fall mit einem Fehler. Die Tests prüfen unter anderem Neuinstallation, Übernahme bestehender Schemata, Wiederholung, abweichende Historien und Schemaänderungen. Die HAPI-Importtests benötigen zusätzlich `HAPI_TEST_URL`. Für die optionalen Browserprüfungen mit installiertem Chrome vor dem Lauf `LAYOUT_BROWSER_TEST=chrome` setzen.

## 2. Klinische Abläufe

Am einfachsten mit `npm run test:cdr` und `npm run test:cdr -- --ehrbase 2.30.0`: Beide Läufe starten ihre Umgebung selbst, siehe
[Alles auf einmal](ehrbase-integration.md#alles-auf-einmal). Vor einem Release danach `npm run test:cdr -- --publish` ausführen und
die Ergebnisseite mit einchecken. Von Hand geht es so:

Die folgenden Variablen gelten für die Dienste aus der Testkonfiguration. Bei abweichenden Ports die URLs auf die eigene Wegwerfumgebung setzen. Die URL der Anwendungsdatenbank unterscheidet sich von der Admin-URL im ersten Schritt.

```bash
export FORMS_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:15482/hub_test
export EHRBASE_TEST_URL=http://127.0.0.1:18082/ehrbase/rest/openehr/v1
export TERMINOLOGY_TEST_URL=http://127.0.0.1:18083/fhir
export FORM_CONCURRENCY_TEST=1 HUB_TEST=1 HUB_DIARIES=1
node --test --test-concurrency=1 apps/api/tests/integration/{form-concurrency,mobilitaet-bundle,diary-bundles}.test.js
node --test --test-concurrency=1 apps/api/tests/integration/{ehrbase-clinical-save,composition-save-plan,test-forms}.test.js
```

Die Befehle verwenden die Klammererweiterung von Bash oder Zsh. Bei mehreren Durchläufen die Hinweise zur [Wiederholung und Bereinigung](ehrbase-integration.md) beachten. Der separate Kompatibilitätstest für extern geladene Modellartefakte ist dort ebenfalls beschrieben.

| Prüfung | Erwartetes Ergebnis |
| --- | --- |
| Zwei Designer ändern denselben Stand | Eine veraltete Revision erzeugt einen Konflikt. Fremde Änderungen bleiben erhalten. |
| Die Antwort geht nach einem Schreibvorgang verloren | Vor der Wiederholung wird der gespeicherte Stand geprüft. Es entsteht kein zweites Dokument. |
| Formulare werden als Paket übertragen | Import, Veröffentlichung, erneuter Import, AQL und gespeicherte Werte stimmen überein. |
| Codes werden gesucht und validiert | Die externe Terminologie und die eigene Codeliste liefern die erwarteten Codes in der Composition. |

Eine Antwort auf `/fhir/metadata` bestätigt nur die Erreichbarkeit. Für gefilterte Suchanfragen über `ValueSet/$expand` muss auch der Hibernate-Search-Index funktionieren. Der HAPI-Testdienst nutzt dafür Lucene. Nach Änderungen an der Konfiguration den Testdienst neu erstellen.

## 3. Fehler eingrenzen

In den Netzwerkdetails der fehlgeschlagenen Anfrage den Antwortheader `X-Request-Id` kopieren. Die API erzeugt die ID selbst. Die Zeilen mit `[API]` und `[HTTP ERROR]` lassen sich darüber zusammenführen. Die Abschlussmeldung enthält Bereich, Methode, HTTP-Status und Dauer in Millisekunden. Für einen Fehlerbericht reichen ID, Zeitpunkt, Aktion und Fehlerkategorie. Keine Patientendaten, vollständigen URLs, Zugangsdaten oder Anfragetexte in Tickets kopieren.

| Signal | Bedeutung und nächster Schritt |
| --- | --- |
| 400 / INVALID_JSON | JSON-Syntax der Anfrage prüfen. |
| 413 / PAYLOAD_TOO_LARGE | Dateigröße und Importweg prüfen. Für Komplettpakete die Paketimportfunktion verwenden. |
| 409 | Aktuellen Stand laden und mit den lokalen Änderungen vergleichen. |
| connection_closed / Status 0 | Die Verbindung brach vor Abschluss der Antwort ab. Status 0 ist ein interner Logwert. Der Schreibvorgang kann bereits abgeschlossen sein. Vor erneutem Absenden den Serverstand prüfen. |
| 500 | Über die Anfrage-ID den Fehler im Dienst eingrenzen. Interne Fehlermeldungen bleiben bei unerwarteten Ausnahmen aus der Antwort heraus. |

Vor der Freigabe Ergebnisse und übersprungene Tests dokumentieren. Die Plattform führt den separaten Integrationsnachweis auf dem Integrationsstand aus. Klinische Inhalte und Terminologien benötigen zusätzlich eine fachliche Prüfung.
