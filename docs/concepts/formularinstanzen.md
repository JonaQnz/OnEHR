# Ausgefüllte Formulare aus EHRbase wiederherstellen: Umsetzungsplan

Stand: 31.12.2026, Fassung 2. **Umgesetzt: Schritt 1 und 2 ganz, dazu 3.1 bis 3.4, 3.6, 4.1, 4.2, 4.4, 5.1, 5.2 und 5.7. Alles andere ist offen.** Grundlage sind die Beta (`39c8771`), ein externes
Review der ersten Fassung und Versuche an lokalen Wegwerf-Instanzen von EHRbase 2.30.0 und 2.38.0.

**Neu in Fassung 2:**

- Eine andere Formularversion öffnet nie von selbst. Pakete nehmen frühere Versionen mit (1.6, 5.4).
- Entwürfe bleiben in onEHR, bevor das Speichern umgebaut wird (3.1).
- Gespeicherte Werte werden unverändert angezeigt, ohne Vorgabewerte und ohne Neuberechnung (5.1).
- Prüfsumme als Pflicht (1.4), fünf Zustände für Dokumente (4.4), neutrale Archetypnamen (2.1), vorhandene Rechte (5.5).

## Ziel

onEHR neu aufsetzen, mit der bestehenden EHRbase verbinden, Formular-Pakete importieren: Danach stehen die
ausgefüllten Formulare jedes Patienten wieder in der Akte und lassen sich mit ihren Daten öffnen.

- **EHRbase führt** für gespeicherte Formulare: welches Formular, welche Version, welche Dokumente gehören zusammen.
- **onEHR führt** für Formulardefinitionen, Darstellung und Bedienung. Definitionen reisen in Paketen.
- Was onEHR lokal über gespeicherte Formulare weiß, ist ein Index. Er lässt sich jederzeit neu aufbauen.

## Lösung in Kürze

Je ausgefülltem Formular liegt ein kleines Dokument „Formularinstanz“ in der EHR des Patienten. Es nennt das Formular
und verweist auf die klinischen Dokumente. Klinische Angaben enthält es nicht. onEHR speichert es in derselben
CONTRIBUTION wie die klinischen Dokumente, also ganz oder gar nicht.

Beispiel „Notaufnahme“ mit drei Teilen:

| Dokument | Inhalt |
|---|---|
| `vg_Anamnese`, `vg_Diagnose`, `vg_Vitals` | klinische Daten, unverändert wie heute |
| `onehr_form_instance.v1` | Formular-ID, Version 2.0.0, Prüfsumme, drei Verweise mit Block-ID |

## Was die Prüfung des Codes ergeben hat

| Befund | Folge für den Plan |
|---|---|
| Jedes ausgefüllte Formular ist ein zusammengesetztes Formular. Ein Formularteil lässt sich für einen Patienten nicht allein starten (`assertFormSectionLaunchAllowed`) | Es gibt nur eine Art von Instanz |
| **Die Anzeige erfindet Angaben.** Fehlt ein Wert im Dokument, zeigte `FormRuntime` den Vorgabewert des Feldes, beim Ansehen und beim Bearbeiten | 5.1, behoben |
| **Skripte ändern die Anzeige.** Ein gespeicherter BMI von 99 erschien beim Ansehen als 25, weil das Skript neu rechnete | 5.1, behoben |
| Autosave schrieb unfertige Eingaben als Dokument nach EHRbase, wo sie als abgeschlossen gelten. Betroffen waren „Als Vorlage verwenden“, noch nicht abgeschlossene Teile im eigenen Fenster und direkte API-Aufrufe. Beim Korrigieren eines fertigen Dokuments blieb der Entwurf schon vorher lokal, eine frühere Fassung dieses Plans sagte das falsch | 3.1, behoben |
| „Bearbeiten“ an einem gespeicherten Teil speicherte über den Einzelweg. Das ursprüngliche Formular zeigte danach weiter auf die alte Dokumentversion | 3.4, behoben |
| Beim Import bekommt jedes Formular eine neue ID. Die Herkunft steht in `onehr.bundleOrigin`, der nächste Export nennt aber wieder die lokale ID | 1.1, 1.2 |
| Beim Import in eine vorhandene Formularlinie vergibt onEHR eine neue Versionsnummer | 1.3 |
| Ein Paket enthielt nur die exportierte Version. Der Import legte nur Entwürfe an, keine archivierten Versionen | 1.6, behoben |
| Block-IDs bleiben beim Import erhalten (`remapDefinition`) | Sie taugen als Zuordnung zum Formularteil |
| Als Autor steht in den Dokumenten die lokale Benutzer-ID, meist eine UUID | 3.6, behoben für das Instanz-Dokument. Die klinischen Dokumente nennen weiter die lokale ID |
| Akte und Sitzungen zeigen nur eigene Formulare (`assertOwner`, Filter auf `userId`) | 5.5 |
| Patienten kommen beim Abgleich aus EHRbase zurück. Ohne Personendokument fehlt der Name | Gehört in die Anleitung (6.3) |
| Alle 33 mitgelieferten Abfragen nennen einen Archetyp oder ein Template | Das neue Dokument taucht in diesen Widgets nicht auf |

## Entscheidungen

| Nr. | Frage | Entscheidung | Betrifft |
|---|---|---|---|
| 1 | Wer sieht und ändert gespeicherte Formulare? | Lesen mit `composition.read`, ändern mit `composition.write`. Beide Rechte gibt es schon, heute hat sie jeder angemeldete Benutzer. Zurückziehen darf wie bisher nur, wer das Dokument geschrieben hat. Entwürfe bleiben privat | 5.5 |
| 2 | Was, wenn EHRbase das Template nicht hat und onEHR es nicht hochladen darf? | Das Formular startet nicht und nennt den Grund. Ein Admin lädt das Template selbst hoch | 2.3 |
| 3 | Was, wenn die gespeicherte Formularversion lokal fehlt? | Die Daten erscheinen schreibgeschützt und ohne Formularlayout. Eine andere Version öffnet nur, wer sie ausdrücklich wählt, und nur zum Ansehen | 1.6, 5.4 |
| 4 | Was, wenn ein Formular nur Vorhandenes bestätigt und nichts ändert? | Die Instanz trotzdem speichern, mit der Art „unverändert“. Sonst fehlt das Formular nach der Wiederherstellung | 3.3 |

## Regeln

1. **Instanz-ID** ist die ID der `CompositionSession` und zugleich die UID des Instanz-Dokuments. Sie bleibt über alle
   Versionen gleich. Die vollständige Versions-ID (`…::system::2`) steht getrennt davon.
2. **Neu ausfüllen ergibt eine neue Instanz.** Wer ein gespeichertes Formular ändert, erzeugt eine neue Version
   derselben Instanz.
3. **Verweise nennen die genaue Dokumentversion.** Ändert später ein anderes Formular dasselbe Dokument, zeigt die
   Instanz weiter ihren Stand und weist auf die neuere Version hin.
4. **Ein Dokument darf zu mehreren Instanzen gehören.** Das klinische Dokument selbst bekommt keinen Stempel.
5. **Ein Teil ist über Block-ID und Dokument-UID bestimmt,** nie über seine Position. Die laufende Nummer dient nur der
   Reihenfolge.
6. **Entwürfe liegen nur in onEHR.** Dokument und Instanz entstehen zusammen beim endgültigen Speichern.
7. **Gespeicherte Werte gewinnen immer.** Kein Vorgabewert, kein Skript und keine andere Formularversion ändert, was
   die Anzeige als dokumentiert ausweist.
8. **Wiederherstellen schreibt nichts nach EHRbase** und löst keine Folgeschritte aus (Ordnerablage, Plugins, KIS).

## Datenmodell

### Instanz-Dokument in EHRbase

Template `onehr_form_instance.v1`, Kategorie `event`. Die Archetypen tragen neutrale Namen, damit auch andere
Formularsysteme sie nutzen können. Sie sind eigene Entwürfe (`v0`) und kein openEHR-Standard:

- `openEHR-EHR-COMPOSITION.form_instance.v0`
- `openEHR-EHR-ADMIN_ENTRY.form_instance.v0`
- `openEHR-EHR-CLUSTER.form_component_reference.v0`, je Formularteil einmal

| Feld | Typ | Pflicht |
|---|---|---|
| Formular-ID, Formularversion | `DV_TEXT` | ja |
| Formularname beim Speichern | `DV_TEXT` | ja |
| Prüfsumme der Definition, z. B. `v1:sha256:…` | `DV_TEXT` | ja |
| Erstellt mit, z. B. `onEHR 1.0.0` | `DV_TEXT` | nein |
| Zeitpunkt, Autor | `context/start_time`, `composer` mit Name und Kennung | ja |
| **Je Formularteil:** Block-ID | `DV_TEXT` | ja |
| Laufende Nummer | `DV_COUNT` | ja |
| Formular-ID und Version des Teils | `DV_TEXT` | ja |
| Dokument, z. B. `ehr:/<ehr>/compositions/<uid>::<system>::2` | `DV_EHR_URI` | außer bei „ausgelassen“ |
| Art: angelegt, geändert, unverändert, nur angezeigt, ausgelassen | `DV_CODED_TEXT` | ja |

Bewusst nicht enthalten:

- **Status der Instanz.** Entwürfe haben keine, und zurückziehen lässt sich das Dokument selbst. Ein zweites Feld könnte
  dem widersprechen.
- **Template-ID je Teil.** Sie steht im verwiesenen Dokument.
- **Eigene UUID je Teil.** Die UID des Dokuments erfüllt das (Regel 5).

### Prüfsumme

Sie erkennt, wenn zwei Installationen unter derselben ID und Version verschiedene Inhalte führen.

- **Enthalten:** Layout, Bindungen, Template mit Version, Skript-Quelltext und die Prüfsummen der eingebetteten Teile.
- **Nicht enthalten:** lokale IDs, Name, Versionsnummer, Zeitstempel und das übersetzte Skript. Sonst könnte ein Update von
  onEHR sie ändern. Auch die Version einer Terminologie zählt nicht, weil sie je Installation anders lautet.
- Der Wert beginnt mit der Nummer des Verfahrens, zum Beispiel `v1:sha256:…`. Andere Regeln bekommen eine neue Nummer.
- Sie entsteht beim Veröffentlichen und reist im Paket mit. Ein unverändert importiertes Formular behält die Prüfsumme
  der Quelle.

### Zustände eines verwiesenen Dokuments

| Zustand | Erkannt an | Anzeige |
|---|---|---|
| Verfügbar | Neueste Version ist die verwiesene | Werte |
| Neuere Version vorhanden | Neueste Version ist höher | Werte der verwiesenen Version, dazu ein Hinweis |
| Zurückgezogen | EHRbase antwortet ohne Versionsangabe mit 204 | Hinweis, keine Werte |
| Nicht gefunden | EHRbase antwortet mit 404 | Hinweis mit der Dokument-UID |
| Nicht erreichbar | Anmeldung, Zugriff oder Verbindung scheitert | Fehler mit „Erneut versuchen“ |

Die verwiesene Version allein genügt für die Prüfung nicht: EHRbase liefert sie auch nach dem Zurückziehen noch aus.

### Lokale Datenbank

| Tabelle | Neu | Zweck |
|---|---|---|
| `Form` | `form_uid` (mit Index), Prüfsumme | feste Identität über Installationen hinweg |
| `CompositionSession` | `instance_version_uid` | Basis für die nächste Version der Instanz |
| `FormSession` | `composition_session_id`, `block_id` | Teil kennt sein Formular, auch beim Einzelweg |
| `ClinicalTransaction` | Instanz-Version vorher und nachher | Wiederaufnahme nach Abbruch |
| `FormInstance` | ganze Tabelle | Index: Instanz, Version, Patient, Formular, Autor, Zeitpunkt, Teile. Keine klinischen Werte |

Die Instanz wird **keine** Zeile in `ClinicalTransactionOperation`: Dort erwartet jede Stelle eine Formularsitzung.

## Arbeitspakete

Größe: **S** eine Stelle, **M** mehrere Dateien eines Bereichs, **L** mehrere Bereiche. Jedes Paket bringt seine Tests
mit, `npm test` ist danach grün.

### Schritt 1: Feste Formular-ID und Versionen

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| **1.1 Formular-ID** (umgesetzt) | Spalte `form_uid`. Neue Formulare bekommen eine ID, alle Versionen einer Linie erben sie, ein importiertes Formular übernimmt die ID aus dem Paket. Bestehende Zeilen übernehmen die Herkunft aus `onehr.bundleOrigin`, sonst die eigene Linie. Das geschieht beim Start des Servers, nicht in der Migration: Datenbanken aus `prisma db push` führen keine Migrationen aus. Die Spalte ist deshalb nicht als Pflicht angelegt. `schema.prisma`, `formDraftService.ts`, `formLifecycleService.ts`, `formTransferService.ts` | Entwurf, Veröffentlichung und wiederhergestellte Version tragen dieselbe ID. Eine Kopie bekommt eine neue | M | – |
| **1.2 Pakete** (umgesetzt) | Export schreibt `form_uid` in das vorhandene Feld `lineageId`, Import übernimmt sie. Alte Pakete bleiben lesbar. Kommt ein Formular in seine eigene Installation zurück, landet es in seiner Linie. `formBundleService.ts`, `docs/form-bundles.md` | Eine Kette A → B → C behält die ID. Ein neuer Stand aus A landet in C in der richtigen Linie | M | 1.1 |
| **1.3 Versionsnummer** (umgesetzt) | Import in eine bestehende Linie übernimmt die Quellversion, wenn sie dort höher als alle anderen ist. Sonst wie bisher die nächste freie Nummer. `formLifecycleService.ts` | 1.3.0 aus A heißt nach Import und Veröffentlichung in B 1.3.0 | S | 1.2 |
| **1.4 Prüfsumme** (umgesetzt) | Reine Funktion nach den Regeln oben, Aufruf beim Veröffentlichen, Weitergabe im Paket. Schon veröffentlichte Formulare bekommen sie beim Start des Servers. `formChecksum.ts`, `formLifecycleService.ts` | Gleicher Inhalt in zwei Installationen ergibt denselben Wert, trotz anderer lokaler IDs. Ein geändertes Feld, Skript oder Teil ergibt einen anderen | M | 1.1 |
| **1.5 Auflösen** (umgesetzt) | Formular-ID, Version und Prüfsumme ergeben „genau“, „andere Version“ (mit Liste der vorhandenen) oder „fehlt“. Der Inhalt entscheidet: Gleiche Nummer mit anderer Prüfsumme gilt als andere Version, gleiche Prüfsumme unter anderer Nummer als genau, denn ein Import kann neu nummerieren. Entwürfe zählen nicht. Benutzt wird das ab 5.3. `formIdentity.ts` | Alle Fälle sind getestet | S | 1.4 |
| **1.6 Frühere Versionen** (umgesetzt) | Der Export nimmt auf Wunsch alle veröffentlichten Versionen mit, samt ihrer damaligen Teile (Vorgabe im Export-Dialog: an, an der API: aus). Der Import legt sie archiviert in derselben Linie an, mit Nummer, Datum und Prüfsumme der Quelle. Fehlt hier etwas, das nur eine frühere Version braucht, bleibt nur diese weg, und die Vorschau nennt sie. Einreichungen an den Hub enthalten weiter nur eine Version. Pakete mit früheren Versionen tragen das Format 2.1. Alle anderen bleiben bei 2.0, weil ältere onEHR-Versionen nur dieses annehmen. `formBundleService.ts`, `FormExport.tsx` | Ein Formular mit drei Versionen kommt vollständig an. Nur die neueste lässt sich starten. Zweiter Import ändert nichts | L | 1.3, 1.4 |

### Schritt 2: Instanz-Dokument

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| **2.1 Template** (umgesetzt) | Archetypen und OPT mit allen Feldern oben: `packages/openehr-engine/templates`, erzeugt aus `form-instance.js` mit dem Generator der Basispakete. Die Begriffe sind englisch, damit auch andere Systeme sie nutzen können. Einzelne ADL-Dateien der Archetypen gibt es noch nicht, das OPT enthält sie vollständig | EHRbase 2.30.0 und 2.38.0 nehmen das Template an (im Versuch bestätigt) | S | – |
| **2.2 Schreiben und Lesen** (umgesetzt) | Zwei reine Funktionen in `openehr-engine`: Instanz zu Dokument und zurück (`formInstance.ts`). Unbekannte Felder stören nicht. Fehlt eine Pflichtangabe, meldet das Lesen einen Fehler, statt einen Teil auszulassen | Hin und zurück ergibt dasselbe, auch mit wiederholten und ausgelassenen Teilen | M | 2.1 |
| **2.3 Bereitstellen** (umgesetzt) | Beim Speichern der Verbindung und vor dem Start eines Formulars prüfen, ob das Template da ist, sonst hochladen. Ein vorhandenes wird nie ersetzt. Klappt es nicht: Meldung und OPT zum Herunterladen in den Verbindungseinstellungen. Der Start scheitert nur, wenn EHRbase das Hochladen oder den Zugriff auf Templates ablehnt. Ist EHRbase nicht erreichbar, startet das Formular, und der Entwurf bleibt in onEHR. Begonnene Entwürfe öffnen immer. `formInstanceTemplate.ts` | Fehlendes Recht führt zur Meldung vor dem Ausfüllen, nicht erst beim Speichern | M | 2.1 |

### Schritt 3: Speichern

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| **3.1 Entwürfe bleiben lokal** (umgesetzt) | Autosave schreibt nie mehr nach EHRbase, unabhängig von der bisherigen Einstellung. Diese gilt nur noch für Plugins, die Entwürfe annehmen, und heißt auch so. Schon übertragene Entwürfe werden beim Abschluss wie bisher fortgeschrieben. `formSessionCdrWriter.ts`, `ehrbaseDataProvider.ts`, `Config.tsx`, `FormBuilder.tsx` | Während des Bearbeitens entsteht in EHRbase keine Version. Nach dem Neuladen der Seite ist der Entwurf noch da | M | – |
| **3.2 Datenbank** (umgesetzt) | Neue Spalten in `CompositionSession`, `FormSession`, `ClinicalTransaction`. Beim Start eines Teils wird sein Formular mitgeschrieben. Die Versionen der Instanz füllt erst 3.3 | Migration läuft auf leerer und gefüllter Datenbank | S | 1.1 |
| **3.3 Gemeinsames Speichern** (umgesetzt) | Instanz als letztes Dokument der CONTRIBUTION, in Speichern **und** Wiederaufnahme. Die Versionen der Teile stehen vorher fest (`nextVersionUid`). Der nicht-atomare Weg (`commitSequentialFallback`) bleibt für EHRbase gesperrt, auch wenn das Formular ihn erlaubt. Keine Instanz entsteht, wenn jemand nur etwas ansieht, ein Dokument aus einem Widget unverändert lässt oder nichts einträgt. `formInstanceService.ts`, `clinicalTransactionService.ts` | Verlorene Antwort, Abbruch vor dem Rücklesen und Doppelklick ergeben genau eine Instanz. Weist EHRbase die Instanz ab, ist auch kein klinisches Dokument gespeichert. Ein Test belegt die Sperre | L | 1.4, 2.2, 2.3, 3.1, 3.2 |
| **3.4 Teil später ändern** (umgesetzt) | Endgültiges Speichern über den Einzelweg nutzt ebenfalls eine CONTRIBUTION aus Dokument und neuer Instanz-Version. Geht nur mit genau der gespeicherten Formularversion, auch wenn sie inzwischen archiviert ist. Das gilt ebenso für einen Teil, der vor den übrigen abgeschlossen wird. Dokumente ohne Formular speichert onEHR wie bisher. `sectionSaveService.ts`, `clinicalTransactionService.ts` | Nach dem Ändern der Diagnose zeigt „Notaufnahme“ die neue Version, Anamnese und Vitalwerte bleiben unverändert | L | 3.3 |
| 3.5 Gleichzeitig ändern | Ändern zwei Personen verschiedene Teile, ist die Instanz veraltet (412). onEHR liest sie neu, übernimmt nur den eigenen Teil und versucht es einmal erneut | Beide Änderungen sind da. Ändern beide denselben Teil, erscheint der vorhandene Konfliktdialog | M | 3.4 |
| **3.6 Autor** (umgesetzt) | `composer` der Instanz mit Anzeigename, Aussteller und Anmeldekennung statt lokaler Benutzer-ID. Bei lokalen Konten ist die Kennung der Benutzername und der Aussteller überall `forms:local`. `userService.ts` | Der Autor ist in einer leeren Installation lesbar und wird nach erneuter Anmeldung wiedererkannt | S | 3.3 |

### Schritt 4: Index aus EHRbase aufbauen

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| **4.1 Je Patient** (umgesetzt) | Tabelle `FormInstance`. Beim Öffnen der Akte Instanzen per AQL lesen und den Index angleichen, gelesen werden nur neue Versionen. Ohne Verbindung liefert `GET /api/patients/:id/form-instances` den letzten Stand mit `current: false`, unlesbare Instanzen zählt `unreadable`. `formInstanceIndexService.ts` | Leerer Index füllt sich beim Öffnen. Zweiter Lauf ändert nichts | M | 2.2 |
| **4.2 Alle Patienten** (umgesetzt) | Lauf in Blöcken für Übersichten, dazu „Verzeichnis ausgefüllter Formulare“ → „Neu aufbauen“ unter „Einstellungen“ → „Verbindungen“, mit Fortschritt. Die Akte bleibt währenddessen benutzbar. Bricht die Verbindung ab, bleibt stehen, was schon da ist. `formInstanceIndexService.ts`, `FormIndex.tsx` | Index löschen und neu aufbauen ergibt denselben Inhalt | M | 4.1 |
| 4.3 Übersichten | „Live-Formulare“ und die Plugin-Schnittstelle `records` (Auswertung) nutzen den Index. Werte kommen aus den Dokumenten. `liveFormOverviewService.ts`, `pluginHostServices.ts` | Zahlen und Auswertung stimmen nach der Wiederherstellung mit vorher überein | L | 4.2 |
| **4.4 Zustände** (umgesetzt) | Die fünf Zustände oben bestimmen: neueste Versionen aller Dokumente mit einer Abfrage, einzeln nachgefragt wird nur, was darin fehlt. `GET /api/patients/:id/form-instances/:formInstanceId/documents`. `documentStateService.ts`, `ehrbaseDataProvider.ts` | Jeder Zustand ist an einer echten EHRbase geprüft. Ein Verbindungsfehler erscheint nie als „zurückgezogen“ | M | 4.1 |

### Schritt 5: Patientenakte und Öffnen

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| **5.1 Gespeicherte Werte unverändert** (umgesetzt) | **Ansehen:** keine Vorgabewerte. Skripte dürfen Bereiche ein- und ausblenden und berechnete Felder füllen, die nicht im Dokument stehen (`persist: false` oder ohne openEHR-Bindung). Sie ändern keine gespeicherten Werte und rufen keine Schnittstellen auf. **Bearbeiten:** keine Vorgabewerte in bestehenden Dokumenten, Skripte rechnen wie bisher. Gilt auch für die Versionshistorie, den Konfliktdialog und die Prüfung, ob sich etwas geändert hat. Wer ein Dokument öffnet, setzt an `FormRuntime` die Eigenschaft `stored`. `FormRuntime.tsx`, `formScript.worker.ts`, `savePlan.ts` | Leeres Feld mit Vorgabe bleibt leer. Ein gespeicherter BMI von 99 bleibt 99. Neue Formulare zeigen ihre Vorgaben weiter | M | – |
| **5.2 Liste** (umgesetzt) | Die Akte zeigt gespeicherte Formulare aus dem Index und eigene Entwürfe aus der lokalen Datenbank. Ohne Verbindung und bei unlesbaren Instanzen steht dort ein Hinweis (Angaben aus 4.1). Ein Formular ohne lokale Sitzung nennt Autor, Zeitpunkt, Teile und deren Zustand. Öffnen lässt es sich erst mit 5.3, das steht dabei. Das Instanz-Dokument selbst erscheint nicht in der Dokumentliste (schon mit 3.3 umgesetzt). `PatientDetail.tsx` | Kein Formular doppelt, auch direkt nach dem Speichern | M | 4.1 |
| 5.3 Öffnen | Fehlen lokale Sitzungen, legt onEHR sie aus Instanz und Dokumenten an: abgeschlossen, mit festen IDs aus Instanz, Block und Dokument. Nichts davon läuft über den Speicherweg | Ein wiederhergestelltes Formular zeigt dieselben Werte wie vorher, auch mit wiederholten Teilen und Dokumenten aus Widgets. EHRbase erhält dabei nur lesende Anfragen, Folgeschritte und Plugins laufen nicht | L | 1.5, 4.4, 5.1, 5.2 |
| 5.4 Ansicht ohne Formular | Fehlt die Version, zeigt onEHR alle Angaben des Dokuments als Liste, mit den Bezeichnungen aus dem Template in EHRbase. Darüber: „Mit Version 1.4.0 ansehen“, falls vorhanden. Diese Ansicht nennt Angaben, die dort keinen Platz haben | Jede Angabe des Dokuments ist sichtbar. Ohne Klick öffnet keine andere Version. Bearbeiten wird nicht angeboten | L | 5.3 |
| 5.5 Rechte | Nach Entscheidung 1. Der Autor wird an der Anmeldekennung erkannt. Vorher klären: Ein lokales Konto gleichen Namens in einer anderen Installation gilt als dieselbe Person. Öffnen fremder Formulare steht im Audit-Log | Entwürfe anderer bleiben gesperrt. Jede Route ist mit fremdem Benutzer und ohne Recht getestet | M | 3.6, 5.2 |
| 5.6 Hinweise | Texte für Zustände und fehlende Versionen, Deutsch und Englisch | Kein Fall endet in einer leeren Seite oder einem stillen Auslassen | S | 5.4 |
| **5.7 Felder ohne openEHR-Bindung** (umgesetzt) | Hinweis beim Veröffentlichen: Diese Angaben stehen nur in onEHR und kommen nicht zurück. Berechnete Felder sind ausgenommen, onEHR rechnet sie beim Ansehen neu (5.1) | Die betroffenen Felder sind namentlich genannt | S | – |

### Schritt 6: Nachweis

| Paket | Inhalt | Fertig, wenn | Größe | Braucht |
|---|---|---|---|---|
| 6.1 Wiederherstellungstest | Mit echter Datenbank und echter EHRbase: ausfüllen, Datenbank leeren, Pakete importieren, vergleichen. Aufbau wie `composition-save-plan.test.js` | Alle Fälle unten stimmen mit dem Stand vorher überein, auf 2.30.0 und 2.38.0 | L | 1.6, 3.5, 5.4 |
| 6.2 Oberfläche | Derselbe Ablauf einmal im Browser mit den mitgelieferten Basispaketen | Akte vorher und nachher sind gleich, ohne Konsolenfehler | S | 5.6, 6.1 |
| 6.3 Anleitung | „onEHR neu aufsetzen“ in `docs/deployment.md`: Reihenfolge, was zurückkommt, was nicht, und dass nach jeder Veröffentlichung ein neues Paket gesichert werden muss | Wer nur der Anleitung folgt, kommt ans Ziel | S | 6.1 |

Fälle für 6.1:

- „Notaufnahme“ mit drei Templates, zweimal ausgefüllt
- zweites Formular mit denselben Templates
- wiederholter Teil, ausgelassener Teil, nur angezeigter Teil, Dokument aus einem Widget
- leeres Feld mit Vorgabewert, vom Skript berechnetes Feld
- Teil später geändert, Dokument durch ein anderes Formular geändert, Dokument zurückgezogen
- Formular in früherer Version gespeichert: einmal mit, einmal ohne diese Version im Paket
- Paket fehlt ganz
- Vergleich aller Dokumentversionen in EHRbase vor und nach der Wiederherstellung: keine Änderung

## Reihenfolge

Pakete einer Zeile hängen nicht voneinander ab. Zwei Pakete an denselben Dateien laufen trotzdem nacheinander.

| Runde | Pakete |
|---|---|
| 1 | 1.1, 2.1, 5.7 (umgesetzt, ebenso 3.1 und 5.1) |
| 2 | 1.2, 1.4, 2.2, 2.3, 3.2 (umgesetzt) |
| 3 | 1.3, 1.5, 3.3, 4.1 (umgesetzt) |
| 4 | 1.6, 3.4, 3.6, 4.2, 4.4, 5.2 (umgesetzt) |
| 5 | 3.5, 4.3, 5.3, 5.5 |
| 6 | 5.4 |
| 7 | 5.6, 6.1 |
| 8 | 6.2, 6.3 |

- **3.1, 5.1 und 5.7 können sofort veröffentlicht werden.** Sie nützen auch ohne den Rest dieses Plans.
- **Erst zusammen veröffentlichen:** die übrigen Pakete der Schritte 1 bis 3. Formulare, die davor gespeichert werden, haben keine Instanz und
  kommen nicht zurück, solange niemand einen ihrer Teile ändert.
- Der Test aus 6.1 wächst ab 3.3 mit.

## Risiken

| Risiko | Umgang |
|---|---|
| 3.3 und 3.4 ändern den Weg, über den klinische Daten gespeichert werden | Vorhandene Tests zu Abbruch, Wiederaufnahme und Konflikt gelten unverändert. Neue Fälle kommen dazu, bevor der Code sich ändert |
| Das gesicherte Paket ist älter als das zuletzt gespeicherte Formular | Die Daten erscheinen ohne Formularlayout (5.4). Die Anleitung nennt das Sichern nach jeder Veröffentlichung |
| Entwürfe liegen nur noch in onEHR | Gewollt. Wer die Datenbank verliert, verliert offene Entwürfe |
| Skripte, die beim Ansehen bewusst Werte setzen, wirken nicht mehr | Mitgelieferte Formulare sind geprüft: Keines setzt beim Ansehen Werte, NEWS2, BMI und Barthel-Index bleiben wie gespeichert. Für eigene Formulare steht der Ausweg in `scripting-integration.md` |
| Die EHRbase bekommt kein neues Template (z. B. streng verwaltet) | Entscheidung 2. Vor dem Einsatz mit den Betreibern klären |
| Die neutralen Archetypen sind Entwürfe, ihre Namen könnten später anders belegt sein | `v0` zeigt das an. Vor einer Vorstellung in der openEHR-Community Namen abstimmen |
| Selbst geschriebene Abfragen ohne Archetyp oder Template zählen das neue Dokument mit | Hinweis in der Anleitung |

## Offen, nicht Teil dieses Plans

**Zugriff je Patient.** onEHR kennt keine Regel, welcher Benutzer welchen Patienten sehen darf, und meldet sich bei
EHRbase mit einem technischen Konto an. Mit 5.5 sieht deshalb jeder angemeldete Benutzer alle gespeicherten Formulare.
Das muss vor dem produktiven Einsatz geklärt sein.

## Geprüft und nicht geprüft

**An EHRbase 2.30.0 und 2.38.0, mit gleichem Ergebnis:**

- Das Template mit allen Feldern und neutralen Archetypnamen. Autor, Prüfsumme und Teile sind per AQL lesbar.
- Eine CONTRIBUTION aus klinischen Dokumenten und Instanz. Fehlt die Prüfsumme oder ist die Instanz veraltet, wird
  auch kein klinisches Dokument gespeichert.
- Neue Version nach einer Änderung. Frühere Instanzversionen zeigen weiter auf die früheren Dokumentversionen.
- Speichern aus onEHR heraus: Verlorene Antwort, Abbruch, Doppelklick und eine spät ankommende Anfrage ergeben genau eine
  Instanz. Sie nennt die Versionen, die wirklich gespeichert sind.
- Der Index füllt sich aus EHRbase und kommt nach dem Leeren gleich zurück, je Patient und für alle auf einmal.
- Ein Teil später geändert: Das Formular nennt die neue Version, die übrigen Teile bleiben. Alle fünf Zustände eines
  Dokuments, auch bei verweigertem Zugriff und abgebrochener Verbindung.
- Ein Formular mit drei Versionen: Nach dem Löschen in onEHR bringt das Paket alle zurück. Jede gespeicherte Instanz
  findet genau ihre Version, nur die neueste lässt sich starten.
- Zwei Teile desselben Formulars, im selben Moment geändert: Wer zu spät kommt, wird um erneutes Speichern gebeten, danach
  sind beide Änderungen da. Automatisch wiederholt wird erst mit 3.5.
- Ein mit der Beta gespeichertes Formular ohne Instanz: Wer einen Teil ändert, legt die Instanz mit allen Teilen an.

**Mit zwei Installationen an derselben EHRbase:** Alle 13 mitgelieferten Pakete, je drei Versionen, kommen samt früheren
Versionen in der zweiten Installation an und unverändert zurück. Der Index mit 3009 Formularen ist in rund 5 Sekunden neu
aufgebaut (lokal gemessen) und hat danach denselben Inhalt. Bricht die Verbindung ab, bleibt der bekannte Stand.

**An EHRbase 2.30.0 und 2.38.0 im Versuch gemessen:**

- Zurückgezogen (204) und nie vorhanden (404) sind unterscheidbar. Eine zurückgezogene Instanz lässt die klinischen
  Dokumente bestehen.
- 1200 Instanzen von 300 Patienten: alle Köpfe in unter 100 ms, alle 6000 Teile in unter 150 ms, lokal gemessen.

**In der echten Anzeigekomponente nachgestellt und behoben:** Vorgabewert statt leerem Feld, neu berechneter BMI
(`FormRuntime.stored.test.tsx`).

**Noch nicht geprüft:**

- Verweigerter Zugriff durch EHRbase selbst: Die Test-EHRbase nahm auch falsche Zugangsdaten an. Geprüft ist die
  Antwort 403 über einen vorgeschalteten Proxy.
- Laufzeit mit Datenmengen eines echten Betriebs.

## Nicht geplant

- Definitionen aus Dokumenten erzeugen oder in EHRbase speichern, eine technische EHR.
- Migration bereits gespeicherter Formulare.
- Entwürfe wiederherstellen.
- Der damalige Stand von Widgets. Sie zeigen aktuelle Daten.
- Lokale Werte abgeschlossener Formulare löschen. Felder ohne openEHR-Bindung gingen sonst sofort verloren.
- Neue Rollen oder feinere Rechte. Mit den heutigen zwei Rollen bekäme sie jeder Benutzer.
- Andere Ziele als EHRbase, z. B. Speichern über ein Workflow-Plugin.
