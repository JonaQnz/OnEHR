# Datenverhalten von Formularabschnitten: Bestandsaufnahme und Plan

Stand: 22.12.2026, Fassung 2 nach dem Review. **Alle Stufen (0 bis 6) sind umgesetzt.**

Grundlage sind der Konzeptvorschlag „onEHR-Diagnosen“ (ChatGPT), eine Prüfung des Codes auf `c6f540b` und das Review
der ersten Fassung. Was der Vorschlag ausdrücklich nicht empfiehlt, ist nicht Teil des Plans (siehe
[Nicht geplant](#nicht-geplant)).

## Ziel

Ein Abschnitt legt im Formular fest, was mit seinen Daten passiert: neu erfassen, Bestehendes bearbeiten, als
Vorlage übernehmen oder nur anzeigen. Beim Finalisieren entsteht nur dort eine neue Version, wo sich etwas
geändert hat. Erster Anwendungsfall sind die Basisdiagnosen.

## Was schon besteht

| Baustein | Stand | Stelle |
|---|---|---|
| Mehrere Abschnitte als eine CONTRIBUTION speichern | Vorhanden, standardmäßig atomar | `clinicalTransactionService.ts` |
| Prepare/Commit, Schutz vor Doppelklick, Wiederaufnahme, unklare Antwort | Vorhanden, mit Tests | `clinicalTransactionService.ts` |
| Kein doppeltes Dokument nach verlorener Antwort | Vorhanden, mit Tests. Neue Dokumente tragen die ID ihrer Formularsitzung, eine Contribution die ID ihres Vorgangs. EHRbase nimmt jede ID nur einmal an (geprüft mit 2.30.0, das mit 412 ablehnt, und 2.38.0, das mit 409 ablehnt) | `ehrbaseDataProvider.ts` (`commitComposition`), `clinicalTransactionService.ts` (`finishOpenTransactions`) |
| Veraltete Version wird vom CDR abgelehnt (412) | Vorhanden | `ehrbaseDataProvider.ts` (`postContribution`) |
| Entwürfe bleiben lokal | **Vorhanden**, seit 31.12.2026 auch bei einzeln geöffneten Formularen | `formSessionCdrWriter.ts` (`pushDraftToProvider`) |
| Fachlicher Vergleich zweier Stände | Vorhanden, nur für die Historie genutzt | `diff.ts` (`compareRuntimeValues`) |
| Mehrere Einträge desselben Abschnitts (`+`) | Vorhanden | `childSessionGroups`, `manualAdd` |
| Bestimmte Composition gezielt öffnen | Im Server vorhanden (`providerReference`), im zusammengesetzten Formular ungenutzt | `formLaunchService.ts` |
| Konfliktdialog beim Vorbefüllen | Vorhanden | `PrefillConflictDialog.tsx` |
| Export/Import eines Formulars mit Widgets, AQL, Templates, Terminologien | Vorhanden auf diesem Branch | `formBundleService.ts` |

### Abweichungen vom Vorschlag

- **Autosave ist im zusammengesetzten Formular nicht das größte Risiko.** Dort schreibt die Oberfläche Entwürfe nur
  lokal und erst „Alle finalisieren“ ins CDR. Bei einzeln geöffneten Formularen schrieb Autosave damals ins CDR. Seit
  dem 31.12.2026 verhindert der Server das.
- **Es gibt keine „Problemliste“ als eine Composition.** Das geprüfte Template `Diagnosis` (v1.1.1 liegt als
  `test_Diagnosis.v1.1.1` in den Testdaten, lokal importiert war v1.2.0) ist ein Ereignis-Dokument mit höchstens einer Haupt- und beliebig vielen
  Nebendiagnosen. Die „Liste v7 → v8“ aus dem Prototyp lässt sich damit nicht abbilden.
- **Widget-Zeilen kennen ihr Dokument bereits.** 29 von 31 Abfragen fragen eine UID mit ab. „Bearbeiten“ kann also genau
  das angezeigte Dokument öffnen, ohne eine Regel zum Finden der richtigen Liste.

## Befunde

„Behoben“ heißt: auf diesem Branch umgesetzt und getestet.

| # | Befund | Stand |
|---|---|---|
| 1 | Abfragen erwarten `$ehr_id` und `$case_id`, onEHR übergab `ehrId` und keinen Fall | Behoben |
| 2 | Gemeinsames Finalisieren übersprang Ordnerablage, FHIR-Prüfung und Personenstatus | Behoben |
| 3 | „Neueste Composition“ war bei dauerhaften Dokumenten Zufall | Behoben: bei mehreren Treffern Auswahl statt Raten |
| 4 | „Nicht gefunden“ sah aus wie „keine Daten“ | Behoben |
| 5 | Zurückschreiben konnte Inhalte verlieren und setzte den Zeitpunkt neu | Behoben: Änderungen werden in das Original eingearbeitet |
| 6 | Der Modus gilt für das ganze Formular, `block.mode` wird nicht ausgewertet | Behoben |
| 7 | Nur-Lese-Abschnitte sind in bearbeitbaren Formularen gesperrt | Behoben |
| 8 | Kein Überspringen: Alle Abschnitte müssen geöffnet und gültig sein, alle werden gespeichert | Behoben, für neue Abschnitte über die Option „Optional“ |
| 9 | Der geladene Ausgangsstand wird nicht aufbewahrt | Behoben |
| 10 | Aus einem Versionskonflikt führt kein Weg heraus | Behoben |
| 11 | Widgets sind reine Anzeige | Behoben (Stufe 3) |
| 12 | Der Template-Import lässt den gesamten Dokumentkontext weg, auch die Fallkennung. Formulare können sie deshalb weder zeigen noch setzen | Behoben für neu importierte Templates |
| 13 | Beim gemeinsamen Speichern fehlten wiederholte Messungen und Anordnungen im Dokument, z. B. Blutdruck, Labor und Medikation, dazu Angaben wie die Körperlage und Mittelwerte. Gemeldet wurde trotzdem Erfolg | Behoben: jede Zeile wird ein eigener Eintrag, eine Angabe ohne Platz im Dokument wird abgelehnt statt weggelassen. Ältere Dokumente [lassen sich prüfen](#ältere-dokumente-prüfen-befund-13) |

Weitere offene Punkte:

- Entwürfe, die onEHR bis zum 31.12.2026 ins CDR geschrieben hat, werden bei der Suche nach dem neuesten Dokument nicht
  ausgeschlossen. Neue kommen nicht hinzu. Dieses CDR kennzeichnet Entwürfe nicht als solche (siehe Kommentare in `ehrbaseDataProvider.ts`), eine Abfrage kann sie also nicht erkennen.

### Ältere Dokumente prüfen (Befund 13)

Angaben fehlen können in Dokumenten, die ab dem 26.08.2026 und vor dem Einspielen der Reparatur vom 25.12.2026
gespeichert wurden. Die Eingaben stehen noch in der Datenbank von onEHR. Ein Kommando vergleicht sie mit den Dokumenten
in EHRbase und nennt die Felder, die dort fehlen.

In einer Installation, deren Image das Kommando schon enthält:

```bash
docker compose -p onehr-prod exec app node apps/api/scripts/check-stored-documents.js
```

Im Entwicklungsstack, nach einem neuen Build der API:

```bash
docker compose -f docker-compose.yml exec api node apps/api/scripts/check-stored-documents.js
```

Ohne Container im Repository. Dann müssen `DATABASE_URL` und `DATA_DIR` gesetzt sein, in der Umgebung oder in
`apps/api/.env`. `DATA_DIR` ist der vollständige Pfad des Ordners mit der `config.json`:

```bash
npm run build --workspace=api && npm run check:stored-documents --workspace=api
```

Die Ausgabe nennt nur, was Aufmerksamkeit braucht, und am Ende die Summen. Sie erscheint in der Sprache der Installation,
ohne Einstellung also auf Englisch. Mit `APP_LANGUAGE=de`:

```text
Verbindung: Klinik

LÜCKENHAFT: Vitalzeichen 1.2.0, Patient P-1001 (default), gespeichert 2026-10-14 09:12 UTC
  Dokument: 6f1c0a52-3d1e-4a55-9a44-1f0f5a8f7c10::cdr.example.org::1
  Neuere Version: nein
  Es fehlen: Systolisch (2 von 3), Beurteilung (1 von 1)

NICHT GEPRÜFT: Medikation 1.0.0, Patient P-1002 (default), gespeichert 2026-11-02 14:40 UTC
  Dokument: 0b7e6a1d-58c2-4c0b-8a3f-7d2f9f1e2b34::cdr.example.org::1
  Grund: EHRbase kennt das Dokument nicht

Dokumente: 128. Vollständig: 126, lückenhaft: 1, nicht geprüft: 1.
Nicht betroffen, weil anders gespeichert: 54.
```

- **Das Kommando liest nur.** EHRbase bekommt ausschließlich Leseanfragen, und Postgres lehnt auf dieser Verbindung jede
  Änderung ab.
- **Geprüft wird die aktive Verbindung.** Sie steht in der ersten Zeile der Ausgabe. Liegt in `DATA_DIR` keine
  `config.json` und fände onEHR eine an anderer Stelle, bricht das Kommando ab, statt ein anderes System zu lesen.
- **Geprüft wird jedes Dokument, das den betroffenen Weg genommen haben kann:** gemeinsam gespeicherte Formularteile sowie
  einzeln gesendete Formulare mit zugeordneten Codes, mit übernommenen Werten oder nach „Bearbeiten“. Alle übrigen zählt
  nur die letzte Zeile.
- **Verglichen wird, wie viele Angaben je Feld im Dokument stehen**, nicht ob jeder Wert stimmt. Nur wo onEHR selbst etwas
  einträgt, z. B. eine Zeit, zählt der Wert.
- **Die Ausgabe enthält Patientennummern**, aber keine eingegebenen Werte und keine Zugangsdaten.
- **Rückgabewert:** 0, wenn alle Dokumente vollständig sind. 2, wenn eines lückenhaft oder nicht geprüft ist. 1, wenn die
  Prüfung abgebrochen ist.

„Nicht geprüft“ heißt nicht „in Ordnung“. Die Gründe, die sich nicht selbst erklären:

| Grund | Was dahintersteckt |
|---|---|
| EHRbase kennt das Dokument nicht | Es liegt in einem anderen System als dem der aktiven Verbindung oder wurde dort endgültig gelöscht |
| Die Eingaben wurden nach dem Speichern geändert | Das Formular wurde weiter ausgefüllt, die Eingaben von damals gibt es nicht mehr. Wurde es erneut gespeichert, ist die neuere Version eigens geprüft |
| Es ist nicht bekannt, ob und wo das Dokument gespeichert wurde | Die Antwort von EHRbase ging verloren. onEHR klärt das, sobald jemand das Formular noch einmal speichert |
| Es scheinen Angaben zu fehlen, aber das Template wurde seit dem Speichern geändert | Vielleicht steht die Angabe nur an einer anderen Stelle. Von Hand vergleichen |

**Wiederherstellen gibt es noch nicht.** Möglich wäre es über den vorhandenen Weg zum Bearbeiten, je Dokument und erst nach
Freigabe:

1. Prüfen, ob die lückenhafte Version noch die neueste ist. Sonst hat schon jemand weitergearbeitet, und ein Mensch muss
   beide Stände vergleichen.
2. Das Dokument zum Bearbeiten öffnen und die damaligen Eingaben aus `form_sessions.values` einsetzen.
3. Als Korrektur (`amendment`) mit Begründung speichern. EHRbase lehnt ab, wenn inzwischen doch eine neuere Version
   entstanden ist. Der Zeitpunkt des Originals bleibt, auch für die nachgetragenen Zeilen ohne eigene Zeit, und die alte
   Version bleibt lesbar.
4. Die neue Version mit demselben Vergleich prüfen.

## Prüfung von `Diagnosis.v1.2.0`

Geprüft an der lokal importierten Fassung (59 Felder) im Vergleich zur OPT von v1.1.1.

| Eigenschaft | Ergebnis |
|---|---|
| Klinischer Status, aktiv/inaktiv, Verlauf, Remission | Vorhanden (`problem_diagnosis_qualifier`) |
| Diagnosesicherheit | Vorhanden, zweifach: allgemein und ICD-10-GM (A, G, V, Z) |
| Beginn, Feststellung, Ende | Vorhanden |
| Seitenlokalisation ICD-10-GM | Neu gegenüber v1.1.1 |
| Fallbezug | In v1.1.1 im Kontext vorhanden. Für v1.2.0 nicht prüfbar, weil der Import den Kontext weglässt (Befund 12). Die vorhandene AQL liest ihn dort |
| Geltungsbereich „patientenweit“ | **Kein Feld gefunden** |
| Identität einer einzelnen Diagnose | Nur über das Dokument. Bei mehreren Diagnosen je Dokument nicht eindeutig |
| Herkunft | Kein Feld. Möglich über `LINK` |
| Korrektur | Über Versionen und `amendment`, bereits vorhanden |

**Folgerung:** Eine Composition je eigenständig gepflegter Diagnose passt. Bearbeitet wird dann nur die Hauptdiagnose des
Dokuments. Dokumente mit Nebendiagnosen brauchen eine eigene Regel oder bleiben vorerst nur lesbar.

## Leitregeln

1. **Drei getrennte Ebenen.** Was der Abschnitt tun soll (`create`, `edit`, `view`), in welchem Zustand er ist
   (`empty`, `unchanged`, `dirty`, `conflict`, `invalid`) und was gespeichert wird (`creation`, `modification`,
   `amendment`, `skip`, `blocked`).
2. **„Als Vorlage“ ist kein eigener Modus**, sondern „Neu erfassen“ mit einer Datenquelle. Technisch gibt es beides schon
   (`block.mode`, `block.load`).
3. **Fehlender Fallbezug heißt `unknown`**, nie patientenweit. Eine Fall-Abfrage ohne Fall wird abgelehnt und nicht auf den
   ganzen Patienten erweitert. Der Designer legt fest, was ein Abschnitt erwartet, nicht was Bestandsdaten bedeuten.
4. **`modification` oder `amendment` entscheidet die Person**, nicht ein Feldvergleich. Die Auswahl gibt es bereits.
5. **Eine UID aus einem Widget ist ein Verweis, keine Berechtigung.** Der Server prüft Patient, Verbindung, Template, Recht
   und Version vor dem Öffnen und vor dem Speichern.
6. **Ein erfolgreicher Commit wird nie wiederholt**, nur der fehlgeschlagene Folgeschritt.
7. **Bestehende Formulare und Bundles verhalten sich unverändert**, solange sie nichts Neues konfigurieren. Ausnahmen:
   der Verlustschutz, und unveränderte bestehende Dokumente erhalten keine neue Version mehr.

## Plan

Jede Stufe ist einzeln auslieferbar. Aufwand relativ: S, M, L. Das Basisdiagnosen-Szenario ist ab Stufe 0 der
durchgehende Integrationstest (`apps/api/tests/integration/ehrbase-clinical-save.test.js`).

### Stufe 0: Grundlage (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 0.1 Abfragen | Patient und Fall unter beiden Schreibweisen. Der Fall kommt aus dem Aufruf (`encounterId`). Fehlende Angaben werden benannt |
| 0.2 Folgeschritte | Neue Tabelle `post_commit_steps`: Ordnerablage mit Status und Wiederholung, auch nach Neustart. Alle Speicherwege nutzen sie |
| 0.3 Laden | „Keine Daten“, „nicht gefunden“ und „mehrdeutig“ sind getrennt |
| 0.4 Verlustschutz | Vor dem Bearbeiten wird verglichen, was das Formular zurückschreiben würde. Fehlt etwas, ist Bearbeiten gesperrt, Ansehen bleibt möglich. Der Server prüft beim Laden und beim Speichern |
| 0.5 Zeitpunkt | Eine Änderung behält den dokumentierten Zeitpunkt des Originals |
| 0.6 Integrationstest | Neu und ändern in einer CONTRIBUTION, veraltete Version, Verlustschutz, Ordnerablage gegen EHRbase 2.30.0 |

Hinweise für den Betrieb:

- Abfragen über Ordner (25 von 31) brauchen in EHRbase die experimentelle Option
  `EHRBASE_AQL_EXPERIMENTAL_AQLONFOLDER_ENABLED=true`. Sie ist standardmäßig aus.
- Die Sperre aus 0.4 ist mit 2.4 weitgehend entfallen, siehe Stufe 2.
- Nach zehn Fehlversuchen bleibt ein Folgeschritt als `failed` stehen. Angezeigt und neu gestartet wird er seit Stufe 5.

### Stufe 1: Speicherplan (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 1.1 Ausgangsstand | `base_values` an der Sitzung, gesetzt beim Laden bzw. beim Start. Die Version steht schon in `provider_reference` |
| 1.2 Speicherplan | `savePlan.ts` berechnet je Abschnitt Zustand und Vorgang |
| 1.3 Ein Plan für alles | „Alle prüfen“, „Alle finalisieren“ und `GET /composition-sessions/:id/save-plan` verwenden dieselbe Berechnung |
| 1.4 Optionale Abschnitte | Neue Option im Designer: „Optional: nur speichern, wenn etwas eingetragen wurde“ |

| Situation | Ergebnis |
|---|---|
| Optionaler Abschnitt ist leer oder ungeöffnet | `skip` |
| Optionaler Abschnitt enthält nur Vorbelegungen | `skip`, je Abschnitt einstellbar (`saveDefaults`) |
| Bestehende Daten unverändert oder Änderung zurückgenommen | `skip`. Ein eingetragener Änderungsgrund zählt als Eingabe |
| Eigener Entwurf liegt bereits im CDR | Abschließen, auch ohne inhaltliche Änderung |
| Bestehender Eintrag wurde vollständig geleert | `blocked`: Angaben wiederherstellen oder Dokument zurückziehen |
| Zwei Abschnitte haben dasselbe Dokument geändert | `blocked`. Ist nur einer geändert, wird dieser gespeichert |
| Nicht optionaler Abschnitt ungeöffnet oder ungültig | `blocked` |
| Ausgangsversion inzwischen geändert | `conflict`, mit Angabe des Abschnitts. Verbindlich bleibt die Prüfung durch das CDR |
| Alles unverändert | Erfolg ohne CONTRIBUTION |

Entscheidungen bei der Umsetzung:

- **Eigener Vergleich statt `compareRuntimeValues`.** Der vorhandene Vergleich übergeht eine geänderte Reihenfolge und
  Werte, die das Formular nicht kennt. Für eine Anzeige ist das richtig, für die Entscheidung „nicht speichern“ nicht. Im
  Zweifel entsteht eine neue Version.
- **Plugins:** Abschnitte ohne Eingabe werden weder geprüft noch an Plugins übergeben. Bei allen anderen wird nach den
  Prüf-Hooks erneut verglichen.
- **Ausgelassene Abschnitte gelten als erledigt**, bis dort wieder etwas eingegeben wird. Danach ist das Formular
  wieder offen und nur dieser Abschnitt wird gespeichert.
- **Angezeigte Vorbelegungen werden jetzt gespeichert.** Bisher gingen sie in zusammengesetzten Formularen verloren,
  wenn in dem Abschnitt niemand etwas eingab.

Noch offen:

- Ein **leerer, nicht optionaler** Abschnitt ohne Pflichtfelder erzeugt wie bisher ein leeres Dokument (an EHRbase 2.30.0
  geprüft). Ihn zu sperren, würde bestehende Formulare blockieren. Abhilfe ist die Option „Optional“.
- Einzeln geöffnete Formulare speichern weiterhin auch ohne Änderung.
- Werte, die ein Skript oder eine Abfrage erst im Browser vorbelegt, zählen als Eingabe, sobald im Abschnitt irgendetwas
  geändert wurde.

### Stufe 2: Datenverhalten und sicheres Bearbeiten (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 2.1 Designer | „Was ermöglicht dieser Formularteil?“ mit Startwerten, Verhalten ohne Dokument und bei mehreren. Nur gültige Kombinationen wählbar, `core` prüft sie zusätzlich |
| 2.2 Modus je Abschnitt | Laufzeit und Server verwenden dieselbe Regel (`sectionBehavior`). Der Server prüft beim Start, beim Zuordnen und beim Speichern |
| 2.3 Dokument laden | Eine UID wird vor dem Öffnen und vor dem Speichern gegen Patient, Template und Version geprüft. Auswahl bei mehreren Treffern |
| 2.4 Verlustfreies Bearbeiten | Änderungen werden in das vollständige kanonische Original eingearbeitet (`canonicalMerge.ts`) |
| 2.5 Konfliktdialog | Zeigt je Feld die eigene Eingabe und den aktuellen Stand |
| 2.6 Kontextfelder | Felder aus `other_context`, z. B. die Fallkennung, stehen im Designer unter „Dokumentkontext“ |

| Abschnitt | Verhalten |
|---|---|
| Nicht eingestellt | Wie bisher: folgt dem Modus des ganzen Formulars |
| Neu erfassen | Immer ein neues Dokument, wahlweise mit Startwerten aus einem vorhandenen |
| Bestehendes bearbeiten | Neue Version des gewählten Dokuments. Mehrere Treffer: nachfragen, einstellbar auf „das neueste“. Kein Treffer: neu beginnen oder leer lassen |
| Nur anzeigen | Lädt bei jedem Öffnen den aktuellen Stand. Wird nie gespeichert und zählt nicht zum Fortschritt |
| Ganzes Formular nur zur Ansicht | Alle Abschnitte sind nur lesbar, unabhängig von ihrer Einstellung |

Entscheidungen bei der Umsetzung:

- **Bearbeiten beginnt immer mit der aktuellen Version**, auch wenn eine ältere aufgerufen wurde. Ansehen zeigt genau
  die aufgerufene.
- **Der Konfliktdialog schlägt nur vor, was eindeutig ist.** Hat nur eine Seite ein Feld geändert, ist diese vorgewählt.
  Haben beide es geändert, muss jemand entscheiden. Ursprünglicher Wert und einzelne Einträge kamen mit Stufe 5 dazu.
- **Nach der Entscheidung wird noch nicht gespeichert.** Ändert sich das Dokument währenddessen erneut, erscheint der
  Dialog mit dem neuen Stand.
- **Derselbe Dialog** erscheint, wenn der Entwurf in einem anderen Fenster geändert wurde.

Hinweise für den Betrieb:

- Bereits importierte Templates müssen **neu importiert** werden, damit ihre Kontextfelder erscheinen. Bestehende
  Formulare und automatisch erzeugte Formulare ändern sich dadurch nicht.
- Eine Änderung wird beim Speichern abgelehnt, wenn sie Inhalte träfe, die das Formular nicht zeigt, z. B. einen Code
  oder gelöschte und umsortierte Einträge einer Wiederholung mit unbekannten Angaben. Das Dokument bleibt unverändert.
- Gespeichert wird nur, wenn jede ausgefüllte Angabe im Dokument steht. Hat eine dort keinen Platz, nennt die Meldung
  das Feld, z. B. eine zweite Zeile an einer Stelle, die das Template nur einmal erlaubt.
- Jede Zeile einer wiederholten Messung wird im Dokument eine eigene Messung. Ohne eigenes Zeitfeld trägt sie die Zeit
  des Dokuments.
- Ein Pflichtfeld des Templates ist im Formular nur dann Pflicht, wenn der Teil ausgefüllt wird, zu dem es gehört: Ohne
  24-Stunden-Mittel fragt niemand nach dessen Dauer. Ist der Teil angefangen, nennt die Meldung das fehlende Feld. Immer
  Pflicht ist, was jedes Dokument braucht oder im Designer als Pflichtfeld angekreuzt ist. Die Regel gilt für Formulare
  und Felder, die nach einem neuen Import des Templates entstehen. Bestehende Formulare ändern sich nicht.
- Ein Ordner der Template-Palette ist wiederholbar, wenn das Template genau diese Stelle mehrfach erlaubt. Messungen und
  Anordnungen haben dafür einen eigenen Ordner, z. B. „Blutdruck · Messung“ neben „Blutdruck“. Auch das gilt erst nach
  einem neuen Import des Templates und nicht für Gruppen, die schon in einem Formular stehen.
- Die Auswahl zeigt höchstens 20 Dokumente, die neuesten zuerst.
- Bei einem Nur-Anzeige-Abschnitt entsteht je Öffnen eine Sitzung in der Datenbank. Aufgeräumt werden sie noch nicht.

### Stufe 3: Widget-Aktionen (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 3.1 Aktionen | Schritt „Aktionen“ im Widget-Editor: Neu, Öffnen, Bearbeiten, dazu Zielformular und UID-Spalte. Die UID-Spalte wird vorgeschlagen, wenn die Abfrage `c/uid/value` liefert |
| 3.2 Öffnen | Zeigt genau die Version der Zeile. Das Dokument gehört nicht zum Formular und wird nie gespeichert |
| 3.3 Eine Bearbeitung | Ist das Dokument schon offen, springt die Seite dorthin. Der Server lehnt eine zweite Bearbeitung mit `DOCUMENT_ALREADY_OPEN` ab |
| 3.4 Übersicht | Vor dem Speichern: Neu, Geändert, Korrigiert, darunter Unverändert, Nicht ausgefüllt, Nur Anzeige |

| Aktion | Verhalten |
|---|---|
| Neu | Leeres Dokument unter dem Widget. Bleibt es leer, wird nichts gespeichert |
| Öffnen | Nur lesbar, auch in Formularen, die selbst nur zur Ansicht geöffnet sind |
| Bearbeiten | Öffnet den aktuellen Stand. War die Liste veraltet, steht ein Hinweis dabei |
| Zeile ohne UID, z. B. eine Summe | Keine Aktionen |

Entscheidungen bei der Umsetzung:

- **Die Einstellung liegt am Widget**, nicht am Formular. Sie gilt überall, wo das Widget verwendet wird, und wirkt
  sofort. Der Server liest sie bei jeder Aktion neu und verlässt sich nicht auf die Angaben des Browsers.
- **Neue und bearbeitete Dokumente sind weitere Abschnitte des Formulars.** Speicherplan, Prüfung, Konfliktdialog und
  gemeinsames Speichern gelten unverändert. Es gibt keinen zweiten Speicherweg.
- **Das Zielformular folgt der veröffentlichten Version.** Ist keine veröffentlicht, sind die Aktionen mit Hinweis gesperrt.
- **Die Übersicht erscheint nur, wenn Dokumente aus Widgets offen sind.** Alle anderen Formulare speichern wie bisher
  mit einem Klick. Verhindert etwas das Speichern, erscheint statt der Übersicht direkt die Meldung.
- **Formular-Pakete** nehmen das Zielformular mit. Nach dem Import ist es ein Entwurf, die Aktionen sind also bis zu
  seiner Veröffentlichung gesperrt.

Noch offen:

- Je Öffnen entsteht eine Sitzung in der Datenbank, wie bei Nur-Anzeige-Abschnitten. Aufgeräumt werden sie noch nicht.

### Stufe 4: Für Aufnahme übernehmen (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 4.1 Übernehmen | Vierte Widget-Aktion. Im Widget-Editor wird festgelegt, in welchen Formularteil übernommen wird und woher jedes Feld seinen Wert bekommt |
| 4.2 Herkunft | Das neue Dokument trägt einen `LINK` auf die genaue Quellversion. Er bleibt bei späteren Änderungen erhalten |
| 4.3 Unabhängigkeit | Am echten EHRbase geprüft: Eine spätere Änderung der Basisdiagnose verändert das übernommene Dokument nicht |

Ein Feld des neuen Dokuments bekommt seinen Wert aus genau einer Quelle:

| Quelle | Beispiel |
|---|---|
| Feld des Dokuments | Diagnose → Diagnose. Angeboten wird nur, was ohne Umwandlung passt (Feldtyp, Auswahl, Einheiten) |
| Fester Wert | Diagnosekategorie = Hauptdiagnose, Aufnahmediagnose = Ja |
| Aktueller Fall | Fallnummer. Ohne ausgewählten Fall ist die Aktion gesperrt |

Übernehmen ist mit Begründung gesperrt, solange die Zuordnung unvollständig ist: ein Pflichtfeld ohne Wert, ein Feld, das
es nicht mehr gibt, oder ein Feld, das nicht passt. Geprüft wird bei jeder Abfrage gegen die veröffentlichten Formulare,
nicht nur beim Einrichten. Die übrigen Aktionen des Widgets bleiben nutzbar.

Entscheidungen bei der Umsetzung:

- **Der Server liest das Dokument selbst** und wendet die Zuordnung an. Der Browser schickt nur den Verweis der Zeile.
- **Übernommen wird, was die Liste zeigt.** Gibt es schon eine neuere Version, wird abgelehnt und die Liste aktualisiert.
- **Übernehmen gilt als Eingabe.** Das neue Dokument wird gespeichert, auch wenn niemand etwas daran ändert. Die Werte
  lassen sich vorher ändern oder der Eintrag schließen. In der Übersicht steht „Übernommen“.
- **Einmal je Formular.** Dasselbe Dokument lässt sich in einem Vorgang nicht zweimal übernehmen.
- **Format der Herkunft:** `ehr:/<EHR-ID>/compositions/<Versions-UID>`, Typ `taken over from`. Zeitpunkt und Person stehen
  im Versionsprotokoll.

Grenzen:

- Übernommen werden nur gespeicherte Dokumente. Bei einem, das im selben Vorgang entsteht, steht die Versions-UID vor dem
  Speichern noch nicht fest.
- Felder in Wiederholungen lassen sich nicht zuordnen. Pflichtfelder darin füllt die Person nach dem Übernehmen aus.
- Ein in EHRbase zwischengespeicherter Entwurf hat noch keinen `LINK`. Er kommt beim Finalisieren dazu.
- Ob die Diagnose in einem früheren Vorgang desselben Falls schon übernommen wurde, wird nicht geprüft.
- Die Abfrage des Widgets sollte übernommene Diagnosen ausschließen. Sonst erscheinen sie selbst in der Liste.

### Stufe 5: Konfliktdialog und technische Details (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 5.1 Konfliktdialog | Zeigt zu jedem Unterschied den ursprünglichen Wert. Wiederholungen werden Eintrag für Eintrag verglichen: geändert, entfernt, neu |
| 5.2 Technische Details | Bereich am Ende eines zusammengesetzten Formulars, nur für Administratoren im Debug-Modus: Versionen und JSON der Formularteile, AQL der Widgets mit Parametern, Speichervorgänge, Folgeschritte |

Einträge einer Wiederholung haben keine eigene Kennung. Sie werden deshalb nach Inhalt und Reihenfolge zugeordnet:

| Situation | Verhalten |
|---|---|
| Nur eine Seite hat den Eintrag geändert, entfernt oder ergänzt | Diese Seite ist vorgewählt |
| Beide haben denselben Eintrag geändert | Keine Vorauswahl. Der Eintrag gilt als Ganzes, Felder beider Seiten werden nicht gemischt |
| Beide haben einen ähnlichen Eintrag ergänzt, z. B. dasselbe Medikament in zwei Dosierungen | Keine Vorauswahl, damit kein doppelter Eintrag entsteht |
| Zuordnung nicht eindeutig oder Ausgangsstand unbekannt | Vergleich der ganzen Liste wie bisher |

Entscheidungen bei der Umsetzung:

- **Das JSON zeigt, was gespeichert würde.** Vorschau und gemeinsames Speichern bauen das Dokument mit demselben Code.
  Grundlage ist der zuletzt gesicherte Entwurf. Fehler darin stehen in der Anzeige und verhindern sie nicht.
- **Es lädt nichts, bevor der Bereich geöffnet wird.** Das JSON wird je Formularteil einzeln geholt.
- **Kein zusätzlicher Zugriff auf fremde Vorgänge.** Auch Administratoren sehen hier nur den Vorgang, den sie selbst
  geöffnet haben.
- **Folgeschritte** stehen zusätzlich im Debug-Reiter des Patienten und, soweit offen oder fehlgeschlagen, in den
  Einstellungen. „Jetzt ausführen“ wiederholt nur den Schritt, nie das Speichern, und wird protokolliert.

### Stufe 6: Paket „Basisdiagnosen“ (umgesetzt)

| Paket | Ergebnis |
|---|---|
| 6.1 Export | Nimmt Datenverhalten, Widget-Aktionen, Feldzuordnung und deren Formulare mit |
| 6.2 Import | Kann die Formulare gleich in der richtigen Reihenfolge veröffentlichen. Ein zweiter Import legt nichts doppelt an |
| 6.3 Paket | Widget, zwei Formularteile, fertiges Formular, Abfrage und Template. Gehört seit Dezember 2026 nicht mehr zu diesem Repository |

Entscheidungen bei der Umsetzung:

- **Direkt veröffentlichen ist eine Auswahl beim Import**, keine Voreinstellung. Scheitert ein Formular, bleibt es
  Entwurf, und der Grund wird genannt. Hier bearbeitete Entwürfe werden nie automatisch veröffentlicht.
- **Übernommen wird als „Aufnahmediagnose: Ja“ mit Fallnummer.** Ohne Fall bleibt „Übernehmen“ gesperrt. Beides ist im
  Widget änderbar.
- **Das Paket entsteht mit dem normalen Export** aus einer Definition im Code. Ein Test prüft, dass die Datei dazu
  passt, ein zweiter den Weg vom Import bis zum gespeicherten Dokument am echten EHRbase.

Grenzen stehen im [README der Pakete](../../examples/bundles/README.md).

## Entscheidungen

| Frage | Entscheidung aus dem Review | Noch offen |
|---|---|---|
| Speicherung | Eine Composition je eigenständiger Diagnose | Umgang mit Dokumenten, die Nebendiagnosen enthalten |
| Patientenweit | Ausdrückliche Kennzeichnung, fehlender Fall ist `unknown` | **Wo wird sie gespeichert?** `Diagnosis` hat dafür kein Feld |
| Ziel der Übernahme | Fallbezogene Diagnose-Composition mit fachlicher Rolle | Welche Rolle fachlich gilt. Einstellbar als fester Wert, mit `diagnostic_category` und `admission_diagnosis` geprüft |
| Herkunft | `LINK` auf die Version plus übernommene Werte | Erledigt, mit EHRbase 2.30 geprüft |
| Ordner | Folgeschritt bleibt vorerst getrennt | Ob EHRbase `FOLDER` in derselben CONTRIBUTION annimmt |

## Nicht geplant

- Zweiter Formbuilder
- Eigene Transaktionslogik neben der bestehenden
- Beliebig verschachtelte Compositions
- Visueller Workflow-Editor für Speichervorgänge
- Automatischer Abgleich aller Diagnosen zwischen allen Dokumenten
- Neue Skriptsprache für Datenbindungen
