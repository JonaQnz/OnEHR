# Mapping-Assistent: Bauplan für Prüfen, Suche und Probelauf

Stand: 24.12.2026, Grundlage ist `develop` auf `e89f938`. **Status: umgesetzt am 25.12.2026, Abnahme im Sales-System offen.**

Konzept: [mapping-assistent.md](mapping-assistent.md). Was heute gilt, steht in
[FHIR mappings](../features/fhir-mappings.md). Der Plan unten bleibt als Begründung stehen, wie er freigegeben wurde.

## Was beim Bauen anders wurde

| Geplant | Gebaut | Grund |
|---|---|---|
| Seite mit Suche und Tabelle | Landkarte und Feld-Flow | Wunsch nach der Freigabe: das Mapping soll sichtbar werden |
| Lücke schließen erst später | Ziele planen, Vorschläge, Wunschliste und Tabelle zum Weitergeben | Ebenso |
| 31 Auswahlfelder in höchstens 6 Dokumenten | „Diagnose“ braucht 11 | Die Schätzung war falsch. Mit 6 Mustern lassen sich Felder verwechseln, die gemeinsam auf ein Ziel wirken |
| Höchstens 20 Dokumente je Lauf | 20, und 40 wenn Felder das ganze Dokument aufhalten | Diese Felder zu finden kostet zusätzliche Dokumente |
| Wiederholung je Abschnitt, wenn nichts ankommt | Halbieren, bis die schuldigen Felder feststehen | Genauer, und unabhängig vom Aufbau des Templates |
| Beispieldokument der EHRbase ausfüllen | Dokument aus dem Template selbst bauen | Das Beispiel enthielt nicht jede Variante, zum Beispiel Felder mit mehreren Datentypen |
| Alles im Paket `core` | Bauen und Vergleichen in `openehr-engine`, Ergebnis und FHIR-Elemente in `core` | `core` kennt keine openEHR-Templates |
| Eigene Tabelle je Feld | Ergebnis als JSON am Lauf, dazu eine Tabelle für geplante Ziele | Felder werden immer als Ganzes gelesen |
| Dokumente zurückziehen über den Dataprovider | Löschen über die Kennung des Laufs im Autor | Findet auch Dokumente eines abgestürzten Laufs |
| – | „Alle prüfen“ für alle Templates nacheinander | Hält nach drei Fehlschlägen hintereinander an |
| Prüfung nach dem Absenden bleibt, wie sie war | Sie wartet bis zu 30 Sekunden auf genau diese Fassung und zeigt das Ergebnis im Designer | Bisher fragte sie, bevor die HIP umwandeln konnte, und sagte nicht, was sie fand |

## Was am Ende funktioniert

1. Im Formular-Designer steht an jedem Feld, ob und wo es in FHIR ankommt.
2. Ein Knopf „Probelauf starten“ findet das selbst heraus, mit einem eigenen Testpatienten.
3. Eine Seite „FHIR-Mappings“ durchsucht alle Mappings der HIP.

Nicht enthalten: Nachricht testen, Lücke schließen, Person (`vg_Person`), HL7v2-Prüfung.

## Eine Änderung gegenüber dem Konzept

Das Konzept wollte Zuordnungen auch aus vorhandenen Dokumenten lernen. **Der Bauplan lässt das weg, der Probelauf
übernimmt die Aufgabe allein.** Gründe:

- Es werden keine Dokumente echter Patienten gelesen. Das wäre für Formular-Designer ohne Patientenzugriff ohnehin heikel.
- Dokumente, die als FHIR-Nachricht hereinkamen, führen in die Irre. Bei der Medikation zeigen sie andere Ziele als
  Dokumente, die onEHR schreibt.
- Ein Probelauf prüft alle Felder des Templates, nicht nur die zufällig gefüllten.

Der Preis: Vor dem ersten Probelauf steht überall „Noch nicht geprüft“.

## Was schon geprüft ist

| Annahme | Ergebnis am 24.12.2026 |
|---|---|
| Von onEHR geschriebene Dokumente erscheinen in FHIR | Ja, die Dokumente aus allen 4 protokollierten Speichervorgängen sind im Sales-System als `Condition` lesbar |
| Die FHIR-ID ist die ID des Dokuments | Ja, bei 22 Templates. Ausnahme: Person |
| Die EHRbase liefert ein ausgefülltes Beispieldokument | Ja (`/example?format=FLAT`). Es enthält alle 55 Felder des Formulars „Diagnose“ |
| Die Beispielwerte sind eindeutig | **Nein**, 35 Textwerte, davon nur 4 verschiedene. Der Probelauf braucht eigene Werte |
| Dokumente lassen sich zurückziehen | Ja, `withdraw()` ist vorhanden. Die EHRbase behält sie in der Historie |

### Fund: Die FHIR-Prüfung fragt heute das falsche System

`fhirCdrService.ts` nimmt die Adresse aus `FHIR_CDR_URL` und sonst einen festen Standard (`plug-n-heal`). Die Variable
ist lokal nicht gesetzt, die Adresse der aktiven Verbindung wird ignoriert. Laut Code fragt der Tab „FHIR Debug“ bei
aktiver Verbindung „Sales“ also `plug-n-heal` und schickt den Sales-Token dorthin. Das behebt Paket 1, unabhängig vom Rest.

## So arbeitet der Probelauf

```
Beispieldokument holen → eindeutige Werte einsetzen → beim Testpatienten speichern
→ als FHIR zurücklesen → vergleichen → Ergebnis speichern → Dokumente zurückziehen
```

**Er läuft je Template, nicht je Formular.** Ein Lauf für `vg_Diagnosis.v1.2.0` gilt für alle Formulare darauf.

### Felder eindeutig wiederfinden

- **Text, Zahl, Datum:** Jedes Feld bekommt einen einmaligen Wert. Taucht er in FHIR auf, ist das Ziel gefunden.
- **Auswahlfelder:** Hier gibt es nur wenige Werte, und die HIP übersetzt sie oft. Deshalb schreibt der Probelauf
  mehrere Dokumente, in denen jedes Auswahlfeld nach einem eigenen Muster wechselt, zum Beispiel A‑B‑A‑A‑B. Wechselt ein
  FHIR-Feld im selben Muster, gehört es dazu. So ist keine Übersetzungstabelle nötig. Für die 31 Auswahlfelder von
  „Diagnose“ reichen rechnerisch 5 Dokumente.

### Ergebnis je Feld

| Ergebnis | Bedeutung |
|---|---|
| Kommt an | Wert oder Muster eindeutig gefunden, mit FHIR-Pfad |
| Kommt nicht an | Das Feld war gefüllt, in FHIR ändert sich nichts |
| Nicht eindeutig | Mehrere Felder beeinflussen dasselbe Ziel, oder das Feld lässt nur einen Wert zu |
| Noch nicht geprüft | Kein Probelauf für diesen Stand von Template und Mapping |

Der Lauf schreibt zuerst nur ein Dokument. Erst wenn es in FHIR erscheint, folgen die übrigen. Erscheint es nicht,
wiederholt er die Prüfung je Abschnitt (zum Beispiel nur Hauptdiagnose). So bleibt die offene Frage nach den
Nebendiagnosen nicht hängen.

### Schutzregeln

1. **Nur Testsysteme.** Jede Verbindung bekommt „Art des Systems“: nicht angegeben, Testsystem, Produktivsystem. Nur bei
   „Testsystem“ läuft der Probelauf. Der Server prüft das vor jedem Schreiben, nicht nur die Oberfläche. Ändert sich die
   Adresse der Verbindung, muss die Angabe neu bestätigt werden.
2. **Nur der Testpatient.** Je Verbindung gibt es genau einen, Name „Mapping-Test, onEHR“. Seine EHR-ID steht in einer
   eigenen Tabelle. Die Schnittstelle nimmt keine Patienten- oder EHR-ID entgegen.
3. **Immer aufräumen.** Alle Dokumente werden zurückgezogen, auch nach einem Fehler. Klappt das nicht, bleibt der Lauf
   sichtbar auf „Aufräumen offen“ mit einem Knopf zum Wiederholen.
4. **Ein Lauf zur Zeit** je Verbindung, höchstens 20 Dokumente je Lauf, jeder Lauf im Audit-Protokoll.

## Arbeitspakete

| # | Paket | Rolle | Braucht |
|---|---|---|---|
| 1 | FHIR-Adresse aus der aktiven Verbindung | backend | – |
| 2 | Kern: Testwerte erzeugen und vergleichen | backend | – |
| 3 | Verbindungsfelder: Mapping-URL und Art des Systems | backend | – |
| 4 | Mapping-Katalog aus der HIP | backend | 3 |
| 5 | Tabellen und Testpatient | backend | 3 |
| 6 | Probelauf | backend | 1, 2, 4, 5 |
| 7 | Seite „FHIR-Mappings“ | frontend | 4 |
| 8 | Tab „FHIR“ und Feldmarkierung im Designer | frontend | 6 |
| 9 | Durchgehender Test und Doku | qa | 7, 8 |

**Reihenfolge:** 1, 2 und 3 gleichzeitig, dann 4 und 5, dann 6 und 7, dann 8, zuletzt 9. Gleichzeitige Pakete ändern
keine gemeinsamen Dateien.

### Paket 1: FHIR-Adresse aus der aktiven Verbindung

- **Dateien:** `apps/api/src/services/fhirCdrService.ts`, neuer Test `apps/api/tests/fhir-cdr-service.test.js`
- **Änderung:** Reihenfolge `connection.fhirBaseUrl`, dann `FHIR_CDR_URL`, sonst eine verständliche Fehlermeldung. Der
  feste Standard entfällt. Adresse und Token stammen immer aus derselben Verbindung.
- **Fertig, wenn:** Tests belegen, dass bei zwei Verbindungen nur die aktive angesprochen wird und ohne Adresse kein Aufruf
  hinausgeht.

### Paket 2: Kern, Testwerte erzeugen und vergleichen

- **Dateien:** neu `packages/core/src/fhir-mapping/probe.ts`, Export in `packages/core/src/fhir-mapping/index.ts`, neuer
  Test `packages/core/tests/fhir-probe.test.js` mit Beispieldaten
- **Inhalt:** drei reine Funktionen ohne Netzwerk:
  - `buildProbeDocuments(example, fields)` erzeugt Dokumente und merkt sich Wert oder Muster je Feld.
  - `flattenResource(resource)` macht aus einer FHIR-Ressource eine Liste von Pfaden und Werten. Erweiterungen und
    Codesysteme stehen im Pfad, zum Beispiel `code.coding(icd-10-gm).code`.
  - `matchProbe(documents, resources)` liefert das Ergebnis je Feld.
- **Regeln:** Werte halten Grenzen des Templates ein (Bereich, Einheit, Länge, Auswahl). Datumswerte vergleicht der Code
  unabhängig von der Zeitzone. Technische Felder wie Sprache und Ersteller zählen nicht mit.
- **Fertig, wenn:** Tests decken ab: Text, Zahl mit Einheit, Datum, übersetzter Code, verlorenes Feld, zwei Felder auf
  demselben Ziel, Auswahl mit nur einem Wert, wiederholbare Gruppe, 31 Auswahlfelder in höchstens 6 Dokumenten.

### Paket 3: Verbindungsfelder

- **Dateien:** `packages/formbuilder-plugin-hip/src/index.ts`, `apps/api/src/services/configService.ts`,
  `settingsValidation.ts`, `settingsChecks.ts`, `apps/web/src/pages/settings/SettingsTools.tsx`, `apps/api/.env.example`,
  Tests `settings.test.js`, `config-service.test.js`, `config-examples.test.js`
- **Änderung:** Feld `mappingBaseUrl` im HIP-Plugin, Feld `systemPurpose` für jede Verbindung. Verbindungswerte dürfen heute
  nur Text sein, daher `test`, `production` oder leer. Die Verbindungsprüfung testet auch die Mapping-URL. Das ungenutzte
  `mappingServiceApi` entfällt.
- **Fertig, wenn:** Eine vorhandene `config.json` mit `mappingServiceApi` lädt weiterhin fehlerfrei. Eine geänderte Adresse
  setzt `systemPurpose` zurück. Unbekannte Werte werden abgelehnt.
- **Außerdem:** In `.env.example` entfällt `MAPPING_SERVICE_API`. Bei `FHIR_CDR_URL` steht künftig, dass die Adresse der
  Verbindung Vorrang hat (siehe Paket 1).

### Paket 4: Mapping-Katalog

- **Dateien:** `packages/plugin-api/src/contracts.ts`, `packages/formbuilder-plugin-hip/src/index.ts` und neu
  `src/mappings.ts`, neu `apps/api/src/services/mappingCatalogService.ts` und `apps/api/src/routes/mappingRoutes.ts`,
  `apps/api/src/app.ts`, Tests in Plugin und API
- **Änderung:** Neue optionale Fähigkeit `listMappings(connection)` im Verbindungs-Plugin. Der Kern bleibt frei von
  HIP-Wissen. `GET /api/mappings` (Recht `form.design`) liefert Quelle, Ziel, Template, Version und Erkennungscodes.
- **Fertig, wenn:** Alle Seiten der Liste werden geladen, das Ergebnis wird 10 Minuten behalten. Ohne Mapping-URL, bei 401
  und bei Zeitüberschreitung kommt jeweils eine eigene verständliche Meldung. Der Token erreicht nie den Browser.

### Paket 5: Tabellen und Testpatient

- **Dateien:** `apps/api/prisma/schema.prisma`, neue Migration, neu `apps/api/src/services/mappingTestPatientService.ts`, Test
- **Tabellen:** `MappingTestPatient` (je Verbindung einer), `MappingProbeRun` (Template, Mapping-Version, Zustand, Dokument-IDs,
  Aufräumen offen), `MappingProbeField` (Pfad, Ergebnis, FHIR-Ziel, Muster oder Wertart).
- **Testpatient:** wird über die vorhandene Patientenanlage erzeugt, mit den Feldern aus `fhirPatientMapping`. Gibt es ihn
  schon, wird er wiederverwendet.
- **Fertig, wenn:** Doppeltes Anlegen ergibt einen Patienten. Fehlt eine Pflichtangabe in den Einstellungen, nennt die Meldung
  sie. Ohne `systemPurpose = test` wird nichts angelegt.

### Paket 6: Probelauf

- **Dateien:** neu `apps/api/src/services/mappingProbeService.ts`, `apps/api/src/routes/mappingRoutes.ts`, zwei kleine Methoden in
  `ehrbaseDataProvider.ts` (Beispiel holen, Template-Dokument speichern), Tests
- **Schnittstelle:** `POST /api/mappings/probes` mit nur `templateId`, `GET /api/mappings/probes/:id` für den Fortschritt,
  `POST /api/mappings/probes/:id/cleanup`, `GET /api/mappings/coverage?templateId=`. Alle mit Recht `form.design`.
- **Ablauf:** im Hintergrund. FHIR wird bis zu 30 Sekunden lang erneut abgefragt, falls die Umwandlung dauert. Der
  Ressourcentyp kommt aus dem Mapping-Katalog. Templates ohne Mapping brechen vor dem Schreiben ab.
- **Fertig, wenn:** Tests belegen jede Schutzregel, auch: Fehler mitten im Lauf räumt auf, zweiter Start während eines Laufs
  wird abgelehnt, Umstellen auf „Produktivsystem“ während des Laufs stoppt weiteres Schreiben, Neustart des Servers
  hinterlässt keinen hängenden Lauf.

### Paket 7: Seite „FHIR-Mappings“

- **Dateien:** neu `apps/web/src/pages/Mappings.tsx` mit Test, `apps/web/src/App.tsx`
- **Inhalt:** Suche und Tabelle wie im Entwurf, unter „Ressourcen“. Deutsche Begriffe wie „Blutdruck“ finden auch englische
  Template-Namen. Templates ohne Mapping stehen in einem eigenen Abschnitt.
- **Fertig, wenn:** „8480-6“ findet FHIR- und HL7-Mapping für Blutdruck. Ladezustand, leeres Ergebnis und Fehler sind gestaltet.
  Bedienbar mit Tastatur und bei 375 px Breite.

### Paket 8: Tab „FHIR“ und Feldmarkierung

- **Dateien:** neu `apps/web/src/components/mapping/MappingCoverage.tsx` und `ProbeRunPanel.tsx` mit Tests,
  `apps/web/src/pages/FormBuilder.tsx` nur zum Einbinden
- **Inhalt:** Der Tab „FHIR Debug“ heißt „FHIR“ und zeigt Balken, Filter, Feldliste und FHIR-Ansicht wie im Entwurf. In den
  Feldeinstellungen des Designers steht zusätzlich eine Zeile mit dem Ziel. Den Ressourcentyp trägt onEHR aus dem Katalog ein;
  das Freitextfeld bleibt nur für Verbindungen ohne Katalog. Ordner-Pfad und „Jetzt prüfen“ bleiben erhalten.
- **Vor dem Start** zeigt der Probelauf an: Zielsystem, Testpatient, Anzahl der Dokumente und dass sie in der Historie bleiben.
- **Fertig, wenn:** Alle vier Ergebnisse sind auch ohne Farbe erkennbar. Der Knopf ist bei gesperrten Verbindungen
  ausgegraut und nennt den Grund. Ein veralteter Lauf (neue Mapping-Version) ist als solcher gekennzeichnet.

### Paket 9: Durchgehender Test und Doku

- **Dateien:** neu `apps/api/tests/http/mapping-probe.test.js` mit nachgebautem HIP-Server, `docs/features/fhir-debug.md`,
  `docs/deployment.md`, `README.md`
- **Fertig, wenn:** Der Test durchläuft Katalog, Testpatient, Probelauf, Ergebnis und Aufräumen gegen den nachgebauten Server,
  auch mit verzögerter und mit ausbleibender FHIR-Antwort.

## Abnahme im Sales-System

Nach Paket 9, einmal von Hand. Die Sollwerte sind bereits gemessen:

| Template | Muss herauskommen |
|---|---|
| `vg_Diagnosis.v1.2.0` | Name, Beginn, „klinisch erkannt“, Diagnosesicherheit (ICD-10-GM), Kommentar, Aktiv/inaktiv, Körperstelle und Seite kommen an |
| `vg_MedicationStatement.v1.1.0` | Dosis und Zeitraum kommen an, Beschreibung und Kommentar **nicht** |
| `vg_BodyWeight.v1.1.0` | Gewicht, Zeitpunkt und Kommentar kommen an |

Danach sind alle Testdokumente zurückgezogen. Weicht etwas ab, ist zuerst der Vergleich in Paket 2 zu prüfen, nicht die HIP.

## Offene Risiken

| Risiko | Umgang |
|---|---|
| Unbekannt, ob ein zurückgezogenes Dokument auch in FHIR verschwindet | Beim ersten Lauf prüfen. Wenn nicht, bleibt es beim Testpatienten sichtbar, das steht dann im Hinweis vor dem Start |
| Ein voll ausgefülltes Dokument lässt sich eventuell nicht umwandeln | Wiederholung je Abschnitt |
| Das Dienstkonto darf eventuell nicht löschen | Zustand „Aufräumen offen“, sichtbar statt still |
| Der Testpatient erscheint in den Patientenlisten des Demosystems | Eindeutiger Name, keine echten Angaben |

## Mit der Freigabe entschieden

1. Der Probelauf darf im Sales-Demosystem den Testpatienten „Mapping-Test, onEHR“ und Testdokumente anlegen.
2. Das Lernen aus vorhandenen Dokumenten entfällt.
3. „Sales“ wird in den Einstellungen als Testsystem gekennzeichnet.
