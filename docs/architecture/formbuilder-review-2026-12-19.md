# Form Builder, Scripting und Live-Formulare

Review vom 19.12.2026 auf Basis von `150184c` einschließlich der vorhandenen lokalen Änderungen. Untersucht wurden Code, Tests und synthetische Beispiele. Die Projekttests mit `npm ci` und `npm test` liefen erfolgreich. Datenbank und CDR wurden für die Service-Proben simuliert. Die Befunde belegen keine Vorfälle in einem laufenden System.

**Fazit.** Die Aufteilung in Formularmodell, openEHR-Engine, Session-Services und Provider ist sinnvoll. Das größte Risiko sind abweichende Regeln an den Übergängen. Derselbe Inhalt kann je nach Speicherweg anders validiert, anders zugeordnet oder anders geschrieben werden. Zuerst die Datenintegrität absichern. Ein kompletter Neubau ist dafür nicht erforderlich.

## Stand nach der ersten Korrekturrunde

Die folgenden Befunde beschreiben den Ausgangszustand. Für die Punkte 1 bis 5 sind jetzt Korrekturen und Regressionstests im Arbeitsbaum vorhanden. Der FLAT-Codec rekonstruiert Zeilen einschließlich verschachtelter Gruppen. Ein veraltetes zentrales Binding kann den Layoutwert derselben Feld-ID beim Lesen nicht mehr überschreiben. Das Anhängen und Entfernen von Instanzen prüft die Revision auch bei weiteren Versuchen. Die API schützt veröffentlichte Versionen und unterscheidet Kopiervorlagen von Schreibzielen.

Der Gesamtabschluss erfordert eine passende, registrierte EHR-Zuordnung. Die Migration `20261219000000_prepared_session_revisions` hält die geprüften Revisionen und die Reihenfolge der Operationen fest. Vor der Migration vorbereitete, ungesendete Vorgänge müssen erneut vorbereitet werden. Wenn der CDR bereits geschrieben hat und die lokale Revision fehlt oder inzwischen abweicht, bleibt die Contribution zur manuellen Klärung vorgemerkt. Ein solcher Konflikt löst keinen erneuten Versand derselben Transaktion aus.

## Stand nach der zweiten Korrekturrunde

| Befund | Änderung | Regressionstest |
| --- | --- | --- |
| 6. Bindings | Audit, FLAT und kanonisches JSON verwenden dieselbe Auflösung für Layout, Feld-ID und generierten Namen. Ein vorhandener aktueller AQL-Pfad bestimmt den FLAT-Schlüssel. Doppelte Ziele, widersprüchliche Angaben und veraltete Pfade verhindern die Freigabe. | `audit-form-bindings.test.js`, `canonical-composition.test.js` |
| 7. Versionsbindung | Die API prüft beim Veröffentlichen einer gebundenen Section das aktuelle WebTemplate und speichert einen SHA-256-Fingerabdruck des Baums. Einzel- und Gruppenprovider prüfen den Stand erneut. Neue Compositions behalten die freigegebenen Section-IDs auch nach einem Versionswechsel bei. | `template-binding.test.js`, `forms-only-launch.test.js` |
| 8. Abschlusswege | Die drei Wege im Browser verwenden dieselbe Skriptprüfung. Die API prüft nach `afterValidate` und `beforeSubmit` die tatsächlichen Werte. Der Gruppenabschluss speichert Änderungen durch Plugins zusammen mit der vorbereiteten Revision. `afterSubmit` bekommt nach Bestätigung eine Kopie. | `clinical-transaction-atomic.test.js`, `push-drafts-to-provider.test.js`, `LiveForm.test.tsx`, `CompositionRuntime.test.tsx` |
| 9. Sichtbarkeit und Fehler | Ein beendeter Worker blockiert auch den nächsten Abschlussversuch. Die Typen von `forms.field` schließen wiederholte Blöcke aus. Bereits geladene Formularteile bleiben beim Tabwechsel aktiv. Ein Fehler macht den betroffenen Teil zugänglich. | `FormScriptClient.test.ts`, `composition.test.js`, `CompositionRuntime.test.tsx` |
| 10. Zuordnung | Die API prüft beim Anhängen jede Revision und weist unvollständige Revisionslisten vor der Gruppenprüfung zurück. Sie ordnet Änderungen anhand der Composition-UID zu und nutzt für mehrere Neuanlagen eine Kennung pro Operation. | `composition-session.test.js`, `ehrbase-data-provider.test.js`, `clinical-transaction-resume.test.js` |

### Betrieb und Grenzen

- Bestehende Freigaben erhalten keinen rückwirkenden Fingerabdruck. Frühere Compositions behalten ihre Auflösung über die Formularfamilie. Für die vollständige Bindung zuerst die Sections prüfen und neu veröffentlichen, dann die Composition mit den konkreten Section-Versionen freigeben. Änderungen am Template-Baum können auch bei gleichbleibender ID eine neue Freigabe erfordern. Fehlende Mengenbeschränkungen bleiben ein Hinweis im Audit.
- Bei mehreren neuen Dokumenten in einer Contribution ergänzt der Provider die Versionsbeschreibung im CDR um `[OnEHR:<Operations-ID>]`. Die Kennung ist dort sichtbar. Für die Zuordnung muss der CDR sie erhalten und die Version samt Contribution-Referenz zurückgeben. Fehlt die eindeutige Bestätigung, bleibt die akzeptierte Contribution zur erneuten Abfrage oder Klärung vorgemerkt. Die Antwortreihenfolge ist keine Zuordnungsgrundlage.
- Skripte laufen im Browser. Verbindliche Regeln für direkte API-Aufrufe gehören in die serverseitige Validierung oder in blockierende Plugin-Hooks. Ausgeblendete reguläre Teile und angelegte Wiederholungen bleiben Bestandteil des Abschlusses.
- Die Tests verwenden lokale Template-Dateien und simulierte Provider und Datenbankzugriffe. Vor dem produktiven Einsatz sind die Migration auf einem Testbestand und der Versionsabruf bei mehreren Neuanlagen am eingesetzten CDR zu prüfen. Bestehende klinische Daten wurden weder untersucht noch rückwirkend korrigiert.

## Wie die Teile zusammenhängen

1. Der WebTemplate-Parser erzeugt Feldregister und Layout. Der Generator speichert in der Form Section sowohl Bindings am Layout als auch eine zentrale Map. Die Feld-ID adressiert den Laufzeitwert, `path` den AQL-Pfad im Template, `flatPath` den Schlüssel für das FLAT-Format. Die Wiederholungsindizes entstehen erst beim Schreiben. Siehe `apps/api/src/parsers/webTemplateParser.ts:128,315,638` und `apps/api/src/services/formGenerator.ts:155–203`.
2. Eine OnEHR-Composition ist eine Formulardefinition mit Seiten und Blöcken unter `watehr.composition`. Eine CompositionSession verbindet Blöcke mit einzelnen FormSessions. Ein wiederholbarer Block erzeugt mehrere Sessions. Eine wiederholbare Feldgruppe innerhalb einer Section enthält dagegen mehrere Zeilen in derselben Session.
3. Eine openEHR-COMPOSITION ist das klinische Dokument. Beim Gesamtabschluss baut die API pro Operation ein solches Dokument und bündelt sie in einer CONTRIBUTION. Einzelabschluss und Provider-Entwurf nutzen überwiegend FLAT. Bei Code-Mappings wechselt der Einzelabschluss zu kanonischem JSON. Siehe `apps/api/src/services/clinicalTransactionService.ts:530–575` und `ehrbaseDataProvider.ts:996–1049`.
4. Die API kompiliert Form- und Composition-Skripte mit generierten Typen. Browser-Worker führen sie aus. Backend-Plugin-Hooks und die Prüfung durch `validateRuntimeValues` sind eigenständige Mechanismen. Positiv sind der gemeinsame Compiler, die Revisionsprüfung beim lokalen Speichern und die getrennten Schritte für das Schreiben und Wiederaufnehmen einer Contribution.

## Höchste Priorität

### 1. Wiederholte Gruppen verlieren ihre Struktur – lokal reproduziert

`packages/openehr-engine/src/flat/flatCodec.ts:523–564,800–825` schreibt Zeilen, liest aber einzelne Feldarrays. Für zwei Zeilen ergab der direkte Codec-Test folgendes Ergebnis.

| Schritt | Ergebnis |
| --- | --- |
| Eingabe | `{rows:[{a:"X"},{a:"Y",b:"Z"}]}` |
| FLAT | `root/rows:0/a=X`, `root/rows:1/a=Y`, `root/rows:1/b=Z` |
| Gelesen | `a=["X","Y"]`, `b=[<Lücke>,"Z"]`, kein `rows` |
| Erneut geschrieben | `root/rows/a:0=X`, `root/rows/a:1=Y`, `root/rows/b:1=Z` |

Bei `rows:[{a:"X",inner:[{b:"Y"}]}]` fehlte der innere Wert schon beim ersten FLAT-Schreiben. Core bildet verschachtelte Zeilen rekursiv ab (`packages/core/src/form-runtime/index.ts:246–293`). Der bestehende Roundtrip-Test prüft den zurückgelesenen Gruppeninhalt gar nicht (`packages/openehr-engine/tests/repeatable-group-flat.test.js:85–96`).

**Korrektur und Test.** Beide Richtungen rekursiv über dieselbe Gruppenstruktur führen. Vollständige Werte und Pfade nach Schreiben, Lesen und erneutem Schreiben vergleichen, inklusive optionaler Lücken und verschachtelter Gruppen.

### 2. Der Gesamtabschluss kann ungeprüfte Änderungen übernehmen – im Service reproduziert

`apps/api/src/services/clinicalTransactionService.ts:186–240,449–490,530–545,635–652` speichert bei der Vorbereitung nur die externe Basisversion als Konfliktmerkmal. Ein lokaler PATCH ändert die Session-Revision, ohne diese Referenz zu ändern. Im Test wurde nach erfolgreichem Prepare der Wert geändert und der Status auf `in_progress` gesetzt. Commit übergab den geänderten Wert an das simulierte Repository. Auch nach unterbrochenem Readback kommen die lokalen Werte erneut aus der aktuellen Session. Der abschließende Update prüft nur die ID (`formSessionService.ts:731–748`).

**Korrektur und Test.** Validierte Revision, Blockzuordnung, Definitionsversion und Nutzdaten festhalten. Änderungen vor dem Versand mit Konflikt beantworten. Während des Versands parallele Änderungen abfangen. Nach einem bestätigten Versand ausschließlich den tatsächlich gesendeten Stand abgleichen. PATCH, Entfernen einer Instanz und Wiederaufnahme nach einem Timeout separat testen.

### 3. Kopiervorlage kann zum Schreibziel werden – im Service reproduziert

Bei `prefill` mit expliziter Quellreferenz und ohne eigenen Provider-Entwurf bleibt die Referenz in der Session erhalten, auch wenn der Provider sie beim Laden bewusst weglässt (`formSessionService.ts:380–395,610–623`, `ehrbaseDataProvider.ts:483–488`). Der Gesamtabschluss verwendet sie als `baseVersionUid` und macht daraus eine Änderung am Original (`clinicalTransactionService.ts:117–119,213–215,558–566`). Im Test erhielt das simulierte Repository `modification` mit der Quell-UID. Das betrifft nicht jeden Prefill, sondern den Fall mit gespeicherter Quelle.

**Korrektur und Test.** Quellreferenz und Schreibziel getrennt modellieren. Nur ein eigener Entwurf oder ein ausdrücklich gewähltes Bearbeitungsziel darf Vorgängerversion sein. Dieselbe Entscheidung bei Einzel- und Gesamtabschluss testen.

### 4. Patientenbezug und Lesemodus werden unterschiedlich geprüft – Codebefund, Modus im Service bestätigt

Das Patientenmodell erlaubt dieselbe ID in mehreren Namespaces (`apps/api/prisma/schema.prisma:371`). Der Start prüft den Kontext, das spätere Anhängen vergleicht nur Formularfamilie und Patienten-ID (`formSessionService.ts:271–285`, `compositionSessionService.ts:208–219`). Für den Gesamtabschluss zählt die EHR des Elternvorgangs. Damit besteht bei gleichen IDs in verschiedenen Namespaces ein Risiko der Fehlzuordnung.

Der Einzelabschluss prüft `view`. PATCH und Validierung prüfen nur Status und Lebenszyklus. Der Gesamtabschluss setzt den Provider-Kontext auf `edit` (`formSessionService.ts:474–490,518–529,775–778`, `clinicalTransactionService.ts:337,494–502`). Im isolierten Test mit gültig gemeldetem View-Vorgang erreichte ein Schreibauftrag das simulierte Repository. Die UI blendet die Aktion aus.

**Korrektur und Test.** Beim Anhängen und vor jedem Schreibvorgang die aufgelöste Patientenidentität, EHR, Blockinstanz und den Modus prüfen. Zwei gleichlautende Patienten-IDs in verschiedenen Namespaces sowie schreibgeschützte Eltern und Kinder testen. Kein Provider-Aufruf bei Konflikten.

### 5. Veröffentlichte Formulare bleiben veränderbar – im Service reproduziert

`apps/api/src/services/formDraftService.ts:39–56,67–89` prüft den gespeicherten Status nicht. Der normale Save übernimmt den Status aus dem Payload. Mit simulierter Persistenz konnte `saveDraft` eine veröffentlichte Definition überschreiben und einen Entwurf als veröffentlicht speichern. Der separate Publish-Schritt prüft Abhängigkeiten, der normale Save lässt diese Prüfung aus. Auch „Template anwenden“ schreibt direkt anhand der ID. Laufende Sessions lesen die Definition über dieselbe ID erneut (`formSessionService.ts:167–171,544–559`).

**Korrektur und Test.** Änderungen nur an Entwürfen zulassen. Status und Version serverseitig verwalten. Revisions- und Statusbedingung in denselben Datenbankzugriff aufnehmen. Save, Template-Wechsel und paralleles Publish gegen veröffentlichte und archivierte Versionen testen.

## Weitere wichtige Befunde

### 6. Mehrere Bindings können unterschiedliche Werte liefern – lokal reproduziert

In `flatCodec.ts:440–442,811–824` hat ein gespeicherter FLAT-Pfad Vorrang. Bei unverändertem AQL-Pfad und geändertem FLAT-Pfad ergab das Audit keine Meldung und der Writer schrieb noch nach `root/old`. Bei einem Layout-Binding auf `root/new` und einem alten zentralen Binding derselben Feld-ID auf `root/old` lieferte der Reader bei Vorliegen beider Werte den alten Wert. Der zweite Durchlauf prüft nur den Pfad. Der kanonische Writer löst dagegen über AQL auf (`canonicalComposition.ts:423–449`).

**Empfehlung.** Beim Laden eine eindeutige Bindung pro Feld herstellen. Widersprüche, doppelte Ziele und veraltete FLAT-Pfade vor der Freigabe prüfen. Die beiden Beispiele als Regressionstests aufnehmen.

### 7. Versionsbindung ist uneinheitlich – Codebefund

Der Import überschreibt anhand der Template-ID. Der Einzelprovider hält den Baum nach ID im Prozesscache. Der Gruppenabschluss lädt ihn pro Transaktion neu. Beide verwenden nur `sourceTemplates[0]`. Der manuelle Audit ist kein Bestandteil des Publish. Zusätzlich prüft Publish die konkrete Section-ID, während ein neuer Launch bei einer archivierten Section einen aktuellen Nachfolger auswählt. Eine bereits freigegebene Composition kann deshalb neue Felder oder Skripte bekommen.

Fundstellen in `apps/api/src` sind `routes/templateRoutes.ts:38–48`, `routes/formRoutes.ts:193–205`, `services/ehrbaseDataProvider.ts:144–163,289–305`, `services/clinicalTransactionService.ts:537–545`, `services/formLifecycleService.ts:52–70`, `services/formDefinitionPreparation.ts:111–125` und `services/formLaunchService.ts:44–63`.

**Empfehlung.** Pro freigegebener Section genau ein Zieltemplate mit Version und Inhaltsfingerabdruck festhalten. Cache nach Verbindung und Template-Stand trennen. Bei neuen Section-Versionen entweder fest an eine Version binden oder Kompatibilität der referenzierten Felder und Skripte prüfen. Reimport bei warmem Cache und erneute Section-Freigabe testen.

### 8. Skriptregeln hängen vom Abschlussweg ab – Codebefund

Der reguläre Formular-Submit ruft Script-Validatoren, `onValidation` und `beforeSubmit` auf. „Alle finalisieren“ führt bei eingebundenen Sections nur `flush` aus. Der externe Submit ruft direkt `handleSubmit` auf. Beiden fehlt die Prüfung aus dem regulären Formular-Submit. Der Gruppenabschluss ruft auch die serverseitigen Submit-Hooks des Einzelabschlusses nicht auf. Beim Einzelabschluss können `afterValidate` und `beforeSubmit` die bereits geprüften Daten ändern.

Fundstellen sind `apps/web/src/components/FormRuntime.tsx:1584–1613`, `apps/web/src/pages/LiveForm.tsx:510–545,601–637,668`, `CompositionRuntime.tsx:503–518,552–566`, `apps/api/src/services/formSessionService.ts:525–535,790–828` und `clinicalTransactionService.ts:530–575`.

**Empfehlung.** Verbindliche Regeln serverseitig für alle Abschlusswege auf dem finalen Inhalt prüfen. UI-Skripte können weiterhin im Worker laufen. Dieselbe blockierende Regel für Einzel-, externen und Gruppenabschluss einschließlich eines nicht geöffneten Tabs testen.

### 9. Skriptfehler und unsichtbare Teile – Codebefund

- Nach einem Lifecycle-Timeout beendet `FormScriptClient.ts:279–303` den Worker. Weitere Aufrufe melden keine Fehler und keinen Abbruch. Ein zweiter Versuch kann ohne Skriptprüfung fortfahren. Fehlerzustand bis zur erfolgreichen Neuinitialisierung beibehalten und den zweiten Versuch testen.
- `CompositionRuntime.tsx:460,481–483,615–621,647–649` adressiert Skriptzugriffe nur per Block-ID. Wiederholte Instanzen sind unter Block-ID plus Session-ID registriert. Fehlt der Schlüssel, verpufft der Aufruf ohne Rückmeldung. Für wiederholte Blöcke eine Instanz verlangen oder das Ziel beim Kompilieren ausschließen.
- Die UI blendet Blöcke aus. Die API erwartet weiterhin jeden regulären Formularblock (`compositionSessionService.ts:48–52,103–117,292–302`). Verbindlich festlegen, wann ein ausgeblendeter Teil relevant bleibt. Unsichtbare Pflichtfehler müssen erreichbar sein.

### 10. Parallele Starts und Wiederaufnahme – Codebefund

`CompositionRuntime.tsx:350–395` startet Blöcke parallel. Beim Anhängen und Entfernen prüft nur der erste Schreibversuch die Revision, der zweite schreibt wieder allein per ID (`compositionSessionService.ts:237–251,280–286`). Mehrere gleichzeitige Wiederholungen können sich überschreiben. Jede Wiederholung bedingt schreiben und mit mindestens drei parallelen Anhängeoperationen testen.

Beim Wiederaufnehmen werden Operationsindizes aus der Reihenfolge nach `createdAt` neu abgeleitet. Zeitgleiche Einträge haben keine garantierte Reihenfolge. Neue Dokumente werden nach Restreihenfolge zugeordnet. Auch eine nicht gefundene Änderung gerät in diese Restmenge (`clinicalTransactionService.ts:109,230–240,595–600`, `ehrbaseDataProvider.ts:263–280`). Operationsindex dauerhaft speichern, unbekannte Änderungsziele zurückweisen und bei mehrdeutiger Zuordnung keine Version automatisch verknüpfen. Test mit identischen Zeitstempeln und vertauschter Antwort.

## Reihenfolge der Umsetzung

1. Patienten- und Schreibkontext, unveränderliche Freigaben und validierten Stand absichern. Parallel den FLAT-Roundtrip für Gruppen korrigieren.
2. Gemeinsame Prüfung und Zielauswahl für alle Abschlusswege einführen. Die bestehenden Provider und den Mechanismus zur Wiederaufnahme weiterverwenden.
3. Einen verbindlichen Satz aufgelöster Bindings für Audit, FLAT und kanonisches JSON erzeugen. Danach die UI-Zuständigkeiten für Session, Skripte und Darstellung trennen.
