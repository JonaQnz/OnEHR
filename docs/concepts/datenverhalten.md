# Datenverhalten von Formularabschnitten: Bestandsaufnahme und Plan

Stand: 22.12.2026, Entwurf zur Freigabe. Es ist noch nichts davon umgesetzt.

Grundlage sind der Konzeptvorschlag „onEHR-Diagnosen“ (ChatGPT) und eine Prüfung des Codes auf `c6f540b`.
Was der Vorschlag ausdrücklich nicht empfiehlt, ist nicht Teil des Plans (siehe [Nicht geplant](#nicht-geplant)).

## Ziel

Ein Abschnitt legt im Formular fest, was mit seinen Daten passiert: neu erfassen, Bestehendes bearbeiten, als
Vorlage übernehmen oder nur anzeigen. Beim Finalisieren entsteht nur dort eine neue Version, wo sich etwas
geändert hat. Erster Anwendungsfall sind die Basisdiagnosen.

## Was schon besteht

| Baustein | Stand | Stelle |
|---|---|---|
| Mehrere Abschnitte als eine CONTRIBUTION speichern | Vorhanden, standardmäßig atomar | `clinicalTransactionService.ts` |
| Prepare/Commit, Schutz vor Doppelklick, Wiederaufnahme, unklare Antwort | Vorhanden, mit Tests | `clinicalTransactionService.ts` |
| Veraltete Version wird vom CDR abgelehnt (412) | Vorhanden | `ehrbaseDataProvider.ts` (`postContribution`) |
| Entwürfe innerhalb eines zusammengesetzten Formulars bleiben lokal | **Vorhanden** | `LiveForm.tsx` (`stage = inline ‖ …`) |
| Fachlicher Vergleich zweier Stände | Vorhanden, nur für die Historie genutzt | `diff.ts` (`compareRuntimeValues`) |
| Mehrere Einträge desselben Abschnitts (`+`) | Vorhanden | `childSessionGroups`, `manualAdd` |
| Bestimmte Composition gezielt öffnen | Im Server vorhanden (`providerReference`), im zusammengesetzten Formular ungenutzt | `formLaunchService.ts` |
| Konfliktdialog beim Vorbefüllen | Vorhanden | `PrefillConflictDialog.tsx` |
| Export/Import eines Formulars mit Widgets, AQL, Templates, Terminologien | Vorhanden auf diesem Branch | `formBundleService.ts` |

### Abweichungen vom Vorschlag

- **Autosave ist im zusammengesetzten Formular nicht das größte Risiko.** Dort schreibt die Oberfläche Entwürfe nur
  lokal und erst „Alle finalisieren“ ins CDR. Ins CDR schreibt Autosave bei einzeln geöffneten Formularen. Es genügt
  eine Absicherung im Server statt einer eigenen Entwurfsstrategie.
- **Es gibt keine „Problemliste“ als eine Composition.** Das vorhandene Template `vg_Diagnosis` (geprüft an v1.1.1 aus
  den Testdaten, lokal importiert ist v1.2.0) ist ein Ereignis-Dokument mit höchstens einer Haupt- und beliebig vielen
  Nebendiagnosen. Die „Liste v7 → v8“ aus dem Prototyp lässt sich damit nicht abbilden.
- **Widget-Zeilen kennen ihr Dokument bereits.** 29 von 31 Abfragen fragen eine UID mit ab. „Bearbeiten“ kann also genau
  das angezeigte Dokument öffnen, ohne eine Regel zum Finden der richtigen Liste.

## Was fehlt oder fehlerhaft ist

### Fehler, die unabhängig vom Konzept zu beheben sind

1. **Widgets und Abfragen verwenden verschiedene Parameternamen.** onEHR übergibt `ehrId`, 28 von 31 Abfragen erwarten
   `$ehr_id`. An einem Test-EHRbase führte ein fehlender Parameter zu Fehler 500. `hip-ps-mappings_base_diagnosis`
   braucht zusätzlich `$case_id`, das onEHR nirgends liefert.
2. **Gemeinsames Finalisieren überspringt Folgeschritte.** Ordnerablage, FHIR-Prüfung und die Kennzeichnung „Person
   vorhanden“ laufen nur beim Einzelabschluss. Die Diagnose-Abfrage sucht nur in Ordnern. Gemeinsam gespeicherte
   Diagnosen würden dort also fehlen.
3. **„Neueste Composition“ ist unsicher.** Gesucht wird nur nach Template, sortiert nach `context/start_time`. Bei
   dauerhaften Dokumenten (z. B. `vg_Person`) kann diese Angabe fehlen. Entwürfe anderer werden nicht ausgeschlossen.
4. **„Nicht gefunden“ sieht aus wie „keine Daten“.** Ein 404 beim Laden ergibt kommentarlos ein leeres Formular.
5. **Zurückschreiben kann Inhalte verlieren.** Die neue Version entsteht nur aus den Formularfeldern. Was das Formular
   nicht kennt, fehlt in der neuen Version (die alte bleibt in der Historie). Beginn und Verfasser werden neu gesetzt.
   Das betrifft auch heute schon den Modus „Bearbeiten“.

### Lücken für das Konzept

6. **Der Modus gilt für das ganze Formular.** `block.mode` ist im Datenmodell vorgesehen, wird aber nicht ausgewertet.
   Bei einer Neuaufnahme werden Bestandsdaten deshalb immer als neue Composition kopiert, nie bearbeitet.
7. **Nur-Lese-Abschnitte sind in bearbeitbaren Formularen gesperrt** (`attachCompositionChild` lehnt sie ab).
8. **Es gibt kein Überspringen.** Alle Abschnitte müssen geöffnet und gültig sein. Alle werden gespeichert, auch
   unveränderte.
9. **Der geladene Ausgangsstand wird nicht aufbewahrt**, daher ist „geändert“ im Server nicht feststellbar.
10. **Aus einem Versionskonflikt führt kein Weg heraus.** Erneutes Speichern nutzt wieder die veraltete Version.
    Neu laden verwirft die Eingaben.
11. **Widgets sind reine Anzeige**, ohne Aktionen.

Punkte 2 bis 11 sind aus dem Code abgeleitet, nicht in der laufenden Anwendung nachgestellt.

## Plan

Jede Stufe ist einzeln nutzbar und auslieferbar. Aufwand relativ: S, M, L.

### Stufe 0: Grundlage reparieren

| Paket | Inhalt | Aufwand |
|---|---|---|
| 0.1 | `ehr_id` zusätzlich zu `ehrId` übergeben. Fehlende Pflichtparameter beim Anlegen eines Widgets melden | S |
| 0.2 | Folgeschritte nach dem Speichern in eine gemeinsame Funktion legen, die beide Wege nutzen | S |
| 0.3 | Laden: „keine Daten“, „nicht gefunden“ und „Fehler“ trennen, Entwürfe ausschließen, dauerhafte Dokumente eindeutig bestimmen, bei mehreren Treffern nicht raten | M |
| 0.4 | Automatischer Test gegen das isolierte EHRbase: neu + ändern in einer CONTRIBUTION, veraltete Version, Antwortverlust | M |

**Fertig, wenn** das Diagnose-Widget Daten zeigt und eine veraltete Version nachweislich gar nichts speichert.
Bisher nachgewiesen ist nur das gemeinsame *Neuanlegen* von fünf Dokumenten.

### Stufe 1: Speicherplan

| Paket | Inhalt | Aufwand |
|---|---|---|
| 1.1 | Beim Laden Ausgangswerte und Version an der Sitzung speichern (Migration) | S |
| 1.2 | Server berechnet je Abschnitt `create`, `modification`, `amendment`, `skip` oder `blocked` samt Grund, mit `compareRuntimeValues` | M |
| 1.3 | Prepare verwendet genau diesen Plan. Nur `create`/`modification`/`amendment` werden zu Operationen | M |
| 1.4 | Nicht geöffnete optionale Abschnitte blockieren nicht mehr. Pflichtabschnitte werden immer geprüft | S |

Regeln: Verglichen wird nach den Plugin-Hooks, weil diese Werte ändern können. Ein bereits im CDR liegender Entwurf
wird auch ohne inhaltliche Änderung abgeschlossen. Ist alles unverändert, ist das ein Erfolg ohne neue Version.

**Fertig, wenn** Bearbeiten und Zurücksetzen eines Abschnitts keine neue Version erzeugt.

### Stufe 2: Datenverhalten im Designer

| Paket | Inhalt | Aufwand |
|---|---|---|
| 2.1 | Auswahl je Abschnitt: *Neu erfassen*, *Bestehende Daten bearbeiten*, *Als Vorlage übernehmen*, *Nur anzeigen*. Ersetzt „Daten vorausfüllen“ | M |
| 2.2 | Laufzeit und Server werten den Modus je Abschnitt aus, inklusive Nur-Lese-Abschnitten | M |
| 2.3 | Ohne vorhandene Daten: Anlage ausdrücklich anbieten | S |
| 2.4 | Verlustschutz: vor dem Bearbeiten prüfen, ob das Formular alle Inhalte abbildet. Falls nicht, Bearbeiten sperren und den Grund nennen. Beginn und Verfasser fachlich richtig behandeln | L |

Bestehende Formulare behalten ihr Verhalten. Ohne Angabe gilt die heutige Logik.
**2.4 ist Voraussetzung dafür, 2.1 „Bestehende Daten bearbeiten“ freizugeben.**

### Stufe 3: Widget mit Bearbeitungsformular

| Paket | Inhalt | Aufwand |
|---|---|---|
| 3.1 | Widget-Aktionen „Bearbeiten“ und „Ergänzen“: Zielformular und UID-Spalte im Widget-Editor wählen | M |
| 3.2 | Klick öffnet das Dokument der Zeile in der angezeigten Version als Eintrag des Formulars. Nutzt die vorhandenen Mehrfach-Einträge | M |
| 3.3 | Je Dokument nur eine Bearbeitung pro Vorgang. Öffnen allein schreibt nichts ins CDR | S |
| 3.4 | Dezente Kennzeichen: Neu, Geändert, Übernommen, Nur Anzeige, Patientenweit, Fallbezogen | S |

Bewusst einfacher als vorgeschlagen: eine Darstellungsform statt drei, und immer gemeinsames Speichern.

### Stufe 4: Für Aufnahme übernehmen

| Paket | Inhalt | Aufwand |
|---|---|---|
| 4.1 | Aktion „Übernehmen“ mit fester Feldzuordnung vom Widget zum Zielabschnitt. Ohne vollständige Zuordnung gesperrt | M |
| 4.2 | Herkunft (Dokument und Version) mit speichern | M |
| 4.3 | Test: Spätere Änderung der Basisdiagnose verändert die alte Aufnahme nicht | S |

### Stufe 5: Vorschau und Konflikte

| Paket | Inhalt | Aufwand |
|---|---|---|
| 5.1 | Vor dem Finalisieren zeigen, was neu angelegt, geändert oder übersprungen wird. Technische Details (JSON, AQL) nur für Administratoren | M |
| 5.2 | Bei Konflikt: Eingaben behalten, neuen Stand daneben zeigen, pro Feld entscheiden, auf die neue Version aufsetzen. Nutzt Vergleich und Konfliktdialog | L |

### Stufe 6: Paket „Basisdiagnosen“

Formular, Widget, AQL, Terminologie und Beispieldaten als Bundle ausliefern. Dafür den vorhandenen Bundle-Export um das
Datenverhalten und die Widget-Aktionen erweitern (M). Ein Paketmanager ist nicht vorgesehen.

### Reihenfolge

`0 → 1 → 2 → 3 → 4`, danach 5 und 6. **Stufe 0 bis 3 ist die erste sinnvolle Version:** Basisdiagnosen sehen, einzeln
bearbeiten und gemeinsam mit der Aufnahme speichern. Paket 5.2 sollte vor einem Einsatz mit mehreren gleichzeitigen
Benutzern fertig sein.

## Offene Entscheidungen

1. **Wie werden Basisdiagnosen gespeichert?**
   Empfehlung: ein `vg_Diagnosis`-Dokument je Diagnose, die Liste entsteht per Abfrage. Kein neues Template, kein Streit um
   eine gemeinsame Liste, Konflikte nur bei derselben Diagnose. Alternative: eine echte Problemliste nach CKM. Sie bildet
   Reihenfolge und „geprüft am“ ab, braucht aber ein neues Template im CDR und Schutz gegen doppelte Anlage.
2. **Woran erkennt man „patientenweit“?** `vg_Diagnosis` hat ein optionales Fallkennzeichen. Denkbar ist: ohne Fall =
   patientenweit. Das muss fachlich bestätigt werden, auch gegen bereits vorhandene Daten.
3. **Wohin werden Diagnosen übernommen?** Lokal gibt es kein Aufnahme-Template. Empfehlung: als Nebendiagnose in ein
   `vg_Diagnosis`-Dokument der Aufnahme.
4. **Wie wird die Herkunft gespeichert?** Empfehlung: openEHR `LINK` auf die konkrete Version. onEHR schreibt bisher keine
   Links. Ob EHRbase und die Abfragen damit umgehen, ist zuerst zu testen.

## Nicht geplant

- Zweiter Formbuilder
- Eigene Transaktionslogik neben der bestehenden
- Beliebig verschachtelte Compositions
- Visueller Workflow-Editor für Speichervorgänge
- Automatischer Abgleich aller Diagnosen zwischen allen Dokumenten
- Neue Skriptsprache für Datenbindungen
