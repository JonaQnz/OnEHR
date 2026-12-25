# Fragebogen-Serien: Konzept und Stufen

Stand: 24.12.2026. **Status: Entwurf zur Entscheidung, es ist noch nichts gebaut.**

Grundlage ist der Code auf `f91198d`. Offene Entscheidungen stehen unter [Entscheidungen](#entscheidungen).

## Ziel

Ein Patient bekommt nach einem Ereignis, zum Beispiel einer Operation, zu festen Zeitpunkten einen Fragebogen. onEHR
weiß, welcher Bogen wann fällig ist, holt die Antworten per Link ein, erinnert bei Bedarf und legt sie nach der
Prüfung durch das Team in der Akte ab. So entsteht ein Verlauf, ohne dass jemand eine Liste führen muss.

### Beispiel: Knie-Operation am 10. März

| Termin | Tag | Offen von | Offen bis | Fragebogen |
|---|---|---|---|---|
| Ausgangswert | 14 Tage vorher | 24. Februar | 9. März | Schmerz und Beweglichkeit |
| Erste Woche | Tag 7 | 17. März | 24. März | Wundheilung und Schmerz |
| Ein Monat | Tag 30 | 9. April | 23. April | Schmerz und Beweglichkeit |
| Drei Monate | Tag 90 | 8. Juni | 6. Juli | Schmerz und Beweglichkeit |

Der Ausgangswert ist wichtig: Ohne ihn lässt sich später nicht sagen, ob es dem Patienten besser geht als vorher.

## Ablauf

1. **Vorlage anlegen (einmalig, Administrator):** Name, Bezeichnung des Stichtags („OP-Datum“), Termine mit Tag,
   Formular und Antwortfrist.
2. **Serie starten (Team, in der Patientenakte):** Vorlage wählen, Stichtag eintragen. onEHR zeigt die berechneten
   Termine vor dem Start an.
3. **Termin wird fällig:** Der Link geht an den Patienten, in Stufe 1 von Hand, ab Stufe 2 per E-Mail.
4. **Patient füllt aus:** auf der vorhandenen Seite ohne Konto, mit Zwischenspeichern.
5. **Team prüft:** Die Arbeitsliste zeigt neue Antworten. Erst nach dem Absenden durch das Team liegt der Bogen in der
   Akte, wie heute beim Patientenlink.
6. **Ende:** nach dem letzten Termin von selbst oder vorzeitig mit Grund.

### Zustände

| Was | Zustände |
|---|---|
| Serie | aktiv, pausiert, abgeschlossen, beendet (mit Grund: Wunsch des Patienten, verstorben, Behandlung beendet, Irrtum) |
| Termin | geplant, offen, ausgefüllt, geprüft, verpasst, entfallen |

### Regeln

- **Der Stichtag darf sich verschieben.** Dann wandern nur Termine mit, die noch nicht offen sind.
- **Beginnt eine Serie später,** entfallen Termine, deren Frist schon vorbei ist. Sie werden nicht nachgeholt.
- **Alle Termine einer Serie nutzen die Formularversion vom Start.** Sonst wären die Werte nicht vergleichbar.
- **Jeder Termin bekommt eine eigene Sitzung,** auch wenn der vorige Bogen noch offen ist. Sie entsteht erst, wenn der
  Termin offen ist. Es liegen also keine leeren Entwürfe herum.
- **Ein Fragebogen besteht in Stufe 1 aus genau einem Abschnitt.** Die Vorlage bietet nur solche Formulare an.
- **Pausieren** hält neue Termine und Nachrichten an, offene Links gelten weiter. Beim Fortsetzen entfallen Termine,
  deren Frist inzwischen vorbei ist.
- **Beenden wirkt sofort:** offene Links werden ungültig, geplante Termine entfallen, es geht keine Nachricht mehr raus.
  Schon ausgefüllte Bögen bleiben zur Prüfung stehen.
- **Tage sind Kalendertage** in der Zeitzone der Einrichtung, damit die Zeitumstellung nichts verschiebt.

## Was schon besteht

| Baustein | Stand | Stelle |
|---|---|---|
| Formular ohne Konto ausfüllen, zwischenspeichern, absenden | Vorhanden | `guestRoutes.ts`, `PatientLink.tsx` |
| Link nur als Prüfsumme gespeichert, mit Ablauf und Widerruf | Vorhanden | `formbuilder-plugin-patientenlink` |
| Link als QR-Code zeigen | Vorhanden | `SharedLinkField.tsx` |
| Mehrere Plugins können Links ausgeben | Vorhanden. Das Plugin erfährt auch, wann der Patient abgesendet hat | `GuestAccessProvider` (`resolve`, `complete`) |
| E-Mail-Versand mit Wiederholung | Vorhanden, aber nur an feste Empfänger und nur innerhalb des Plugins | `formbuilder-plugin-outbox` |
| Aufgaben in der Datenbank, die einen Neustart überstehen | Vorhanden als Muster | `postCommitSteps.ts` |
| Verlauf als Linie, Fläche oder Balken aus der Akte | Vorhanden als Widget | `display: 'trend'` in `composition/index.ts` |
| Bereiche mit Tabelle, Kennzahlen, Formular und Knöpfen | Vorhanden auf der Plugin-Seite und neben einem Formular | `PluginViews.tsx` |

### Was fehlt

| Lücke | Folge für die Serien | Stufe |
|---|---|---|
| Kein Platz für Plugins in der Patientenakte und keine eigene Seite für das Team | Serie lässt sich nicht beim Patienten starten, Arbeitsliste hat keinen Ort | 1 |
| Ein Plugin kann keine Formularsitzung anlegen oder schließen | Kein Bogen pro Termin, kein sauberes Beenden | 1 |
| Plugins speichern nur in Dateien, die bei jeder Änderung ganz neu geschrieben werden | Zu schwach für viele Patienten mit je mehreren Terminen | 1 |
| Ein Link öffnet genau einen Abschnitt eines Formulars | Bögen aus mehreren Abschnitten gehen noch nicht | 5 |
| Eine neue Veröffentlichung archiviert die alte Version, und ein archiviertes Formular lässt sich nicht mehr starten | Laufende Serien könnten ihre Version nicht behalten | 1 |
| Eine Sitzung kann nur öffnen, wer sie angelegt hat | Bei Urlaub oder Weggang bleiben Antworten liegen | 1 |
| Im Dokument steht nur, wer es abgesendet hat | Später ist nicht erkennbar, dass die Angaben vom Patienten stammen | 1 |
| Keine Zeitsteuerung für Plugins | Kein Versand am Fälligkeitstag | 2 |
| Keine Kontaktdaten und keine Einwilligung am Patienten | Kein automatischer Versand | 2 |
| Formular-Skripte und Scores rechnet nur der Browser | Der Server kann einen Score weder prüfen noch darauf reagieren | 3 und 4 |

## Aufbau

Die Serien werden ein eigenes Plugin (`formbuilder-plugin-fragebogen-serien`). Was fehlt, kommt als allgemeine
Erweiterung in die Plugin-Schnittstelle, damit andere Plugins es ebenfalls nutzen können.

**Warum nicht fest in onEHR einbauen?** Das wäre etwas weniger Arbeit. Aber nicht jede Einrichtung braucht Serien, und
Aufnahme, Wundverlauf oder Fallakte stoßen später auf dieselben Lücken.

### Erweiterungen der Schnittstelle

| Erweiterung | Was sie kann | Was der Server prüft |
|---|---|---|
| Bereich `patient` | Plugin zeigt einen Abschnitt in der Patientenakte | Recht `patient.read`. Der Patient kommt vom Server, nicht aus dem Browser |
| Bereich `page` | Plugin bekommt eine Seite im Menü | Recht aus der Angabe des Plugins |
| Sitzungen | Vorgang mit Abschnitt für Patient und Formular neu anlegen, schließen, übergeben. Auch mit einer archivierten Version, wenn die Serie damit begonnen hat | `patient:read` und `form:write` im Plugin, dazu die Rechte des Nutzers, der klickt |
| Datensätze | Einträge in der Datenbank mit Patient, Fälligkeit und Änderungsschutz | Ein Plugin sieht nur seine eigenen Einträge |
| Zeitsteuerung (Stufe 2) | onEHR ruft das Plugin auf, wenn ein Eintrag fällig ist | Nur eigene Einträge, Zeitlimit pro Aufruf |
| Nachrichten (Stufe 2) | E-Mail an eine Adresse, mit Wiederholung | Neues Recht `message:send`, Obergrenze pro Tag |

Bei diesen neuen Diensten prüft der Server das angegebene Recht bei jedem Aufruf. Das ersetzt keine Abschottung: Ein
Plugin läuft weiterhin im selben Prozess, deshalb bleibt die Prüfung vor der Aufnahme in den Store nötig.

### Daten

| Datensatz | Inhalt |
|---|---|
| Vorlage | Name, Bezeichnung des Stichtags, Termine (Name, Tag, Formular, Frist, Erinnerungen), aktiv oder archiviert |
| Serie | Patient mit Nummernkreis, Kopie der Vorlage vom Start, Stichtag, verantwortliche Person, Zustand, Grund |
| Termin | Offen von und bis, Formularversion, Sitzung, Zustand, Zahl der Erinnerungen |
| Link | Prüfsumme, Termin, Ablauf, Zustand |
| Kontakt (Stufe 2) | E-Mail-Adresse, Einwilligung mit Datum und erfassender Person, Widerruf |

Antworten stehen nie in diesen Datensätzen. Sie liegen in der Formularsitzung und nach der Prüfung in der Akte. Start,
Übergabe, Versand und Ende kommen ins Audit-Protokoll, ohne Inhalte.

### Zeitsteuerung und Neustart

- Fälligkeiten stehen in der Datenbank. Ein Durchlauf pro Minute holt, was fällig ist, wie bei `postCommitSteps.ts`.
- Jeder Schritt wird vor dem Versand als „in Arbeit“ markiert. Bricht der Server dabei ab, ist unklar, ob die E-Mail
  schon draußen war. Dann wird erneut gesendet: Eine doppelte Nachricht ist besser als eine fehlende.
- Stand der Server länger still, gilt: Ist die Frist noch offen, geht **eine** Nachricht raus. Ist sie vorbei, wird der
  Termin „verpasst“. Ein Patient bekommt nie mehrere Nachrichten auf einmal.
- Versand nur zu üblichen Zeiten, voreingestellt 9 bis 18 Uhr.

### Links und Erinnerungen

onEHR kennt vom Link nur die Prüfsumme und kann ihn deshalb nicht noch einmal verschicken. Eine Erinnerung enthält
immer einen **neuen** Link, der alte wird dabei ungültig. Zwischengespeicherte Antworten bleiben erhalten, weil sie an
der Sitzung hängen.

## Datenschutz

- **Neutrale Nachrichten.** Betreff und Text nennen weder Fragebogen noch Anlass, nur die Einrichtung und den Link.
  Auch der Absendername kann etwas verraten („Klinik für Onkologie“) und ist deshalb frei einstellbar.
- **Zweite Abfrage beim Öffnen.** Ab dem Versand per E-Mail fragt die Seite vor dem Formular nach dem Geburtsdatum, mit
  begrenzter Zahl an Versuchen. Fehlt es in onEHR, wird der Link nur von Hand übergeben.
- **Einwilligung vor dem ersten Versand,** getrennt von der Behandlung. Jede E-Mail erklärt, wie man sie zurücknimmt.
- **Aufbewahrung.** Kontaktdaten werden 30 Tage nach Ende der Serie gelöscht. Termine und Zustände bleiben, solange die
  Einrichtung es einstellt.
- **Außerhalb der Software:** Datenschutz-Folgenabschätzung und Vertrag mit dem Anbieter des Mailservers. Das liegt bei
  der Einrichtung.

## Sicherheit für den Patienten

**Niemand liest die Antworten sofort.** Ein Patient könnte nachts starke Beschwerden eintragen und auf Hilfe warten.
Deshalb steht ab Stufe 1 über jedem Bogen, wann das Team die Antworten liest und dass im Notfall die 112 gilt. Dieser
Hinweis lässt sich im Wortlaut ändern, aber nicht leeren.

**Medizinprodukt.** Verschicken, Speichern und unverändertes Anzeigen sehe ich nicht als Medizinprodukt. Sobald die
Software Antworten bewertet und das Team warnt (Stufe 4), kann sie unter die Medizinprodukteverordnung (MDR) fallen.
Ein berechneter Score mit Deutung (Stufe 3) ist ein Grenzfall. Das ist eine Einschätzung und keine Rechtsauskunft.
Jemand mit Zulassungserfahrung muss sie vor Stufe 3 bestätigen.

**Rechte an Fragebögen.** Viele bekannte Bögen sind geschützt. Nach meinem Kenntnisstand, vor dem Einsatz beim
Rechteinhaber zu prüfen:

| Bogen | Nutzung |
|---|---|
| Schmerzskala 0 bis 10 (NRS), eigene Fragen | Frei |
| PHQ-9, GAD-7 | Frei. PHQ-9 fragt nach Suizidgedanken und eignet sich deshalb erst, wenn jemand Antworten zeitnah liest |
| KOOS (Knie) | Frei nutzbar, Bedingungen der Herausgeber beachten |
| EQ-5D, Oxford Knee Score, WOMAC | Lizenz oder Registrierung nötig |

Das Plugin liefert deshalb keine geschützten Bögen mit.

## Stufen

Jede Stufe ist für sich nutzbar. Danach wird entschieden, ob und wie es weitergeht.

### Stufe 1: Serie von Hand

Das Team startet Serien, sieht fällige Termine und gibt den Link selbst weiter: als QR-Code zum Scannen oder
Ausdrucken, oder kopiert in eine eigene Nachricht. onEHR speichert noch keine Kontaktdaten und verschickt nichts.

- Vorlagen anlegen, ändern, archivieren
- Abschnitt „Fragebögen“ in der Patientenakte: starten, Stichtag ändern, pausieren, beenden
- Arbeitsliste für das Team: heute fällig, wartet auf Patient, zu prüfen, verpasst
- Link pro Termin erstellen und widerrufen, mit QR-Code
- Serie übernehmen: Verantwortung, offene Vorgänge und ihre Abschnitte gehen gemeinsam über, mit Eintrag im
  Protokoll
- Dokument hält fest, dass die Angaben vom Patienten stammen
- Schnittstelle: Bereiche `patient` und `page`, Sitzungen, Datensätze

**Fertig, wenn** die Serie aus dem Beispiel von Start bis Ende durchläuft, ein verschobener Stichtag nur geplante
Termine verschiebt, eine neue Formularversion laufende Serien nicht verändert, ein Beenden den Link sofort sperrt und
eine andere Person aus dem Team nach der Übernahme prüfen und absenden kann.

Aufwand: mittel bis groß, davon etwa die Hälfte für die Schnittstelle.

### Stufe 2: Automatischer Versand

- Kontaktdaten und Einwilligung beim Start der Serie
- Versand am Fälligkeitstag, bis zu zwei Erinnerungen, danach „verpasst“
- Abfrage des Geburtsdatums vor dem Öffnen
- Unzustellbare Adressen erscheinen in der Arbeitsliste, soweit der Mailserver sie direkt ablehnt
- Einmal täglich eine Nachricht an das Team, wenn etwas zu prüfen ist, ohne Namen
- E-Mail-Einstellungen gelten einmal für ganz onEHR, das Plugin „Webhook und E-Mail“ nutzt sie mit
- Schnittstelle: Zeitsteuerung, Nachrichten

**Fertig, wenn** eine Serie ohne Zutun des Teams bis zur Prüfung läuft, ein Neustart mitten im Versand keinen Termin
verliert, nach einem Widerruf nichts mehr rausgeht und die Seite auf einem Telefon gut bedienbar ist.

Aufwand: groß.

### Stufe 3: Verlauf

- Verlauf in der Patientenakte mit dem vorhandenen Trend-Widget, mit Ausgangswert und Stichtag
- Summenwerte rechnet der Server aus den Antworten nach, statt das Ergebnis des Browsers zu übernehmen
- Rücklaufquote pro Vorlage: wie viele Bögen ausgefüllt, verpasst, abgebrochen

**Fertig, wenn** der Verlauf dieselben Werte zeigt wie die Dokumente in der Akte und fehlende Termine als Lücke
erscheinen statt als Null.

Aufwand: klein bis mittel. Vorher: Einschätzung zum Medizinprodukt.

### Stufe 4: Auffällige Antworten

- Einfache Regeln pro Termin: Antwort oder Summe über einem Grenzwert, deutliche Verschlechterung zum letzten Mal
- Auffällige Bögen stehen oben in der Arbeitsliste, die verantwortliche Person bekommt eine Nachricht
- Jede Meldung muss bestätigt werden. Ohne Bestätigung geht sie an eine Vertretung

**Fertig, wenn** jede Meldung nachweisbar jemanden erreicht hat oder als offen sichtbar bleibt.

Aufwand: mittel für die Software, dazu Zulassungsfragen. Diese Stufe beginnt erst nach deren Klärung.

### Stufe 5: Ausbau nach Bedarf

Unabhängig voneinander, jeweils mit eigener Entscheidung:

- Serie startet von selbst, wenn ein bestimmtes Formular abgesendet wird, zum Beispiel „Eingriffe“
- SMS über einen Anbieter, fertiger Brief mit QR-Code über das PDF-Plugin
- Kontaktdaten und Sterbefälle aus dem Krankenhaussystem (FHIR/ISiK)
- Auswertung über viele Patienten und Export
- Fragebögen aus mehreren Abschnitten

## Nicht geplant

- **Konto oder App für Patienten.** Der Link reicht, ein Konto wäre eine eigene Baustelle.
- **Ablage in der Akte ohne Prüfung.** Die Angaben kommen von außen, ein Mensch soll sie einmal sehen.
- **Chat oder Rückfragen über die Seite.** Das würde eine schnelle Antwort versprechen.
- **Versand über die Protokollzeile der Plattform (`AID_MAIL`).** Adresse und Link stünden dann im Protokoll.
- **Mehrere Server gleichzeitig.** onEHR läuft heute mit einer Instanz. Die Datensätze stehen dem später nicht im Weg.

## Risiken

| Risiko | Gegenmittel |
|---|---|
| Antworten bleiben ungelesen | Arbeitsliste, tägliche Nachricht ab Stufe 2, Übernahme durch Kollegen |
| Prüfen kostet bei vielen Patienten zu viel Zeit | Nach Stufe 1 messen. Bei Bedarf mehrere unauffällige Bögen nacheinander prüfen, ohne zurück zur Liste |
| Nachricht an einen verstorbenen Patienten | onEHR erfährt davon nicht von selbst. Das Team beendet die Serie in der Akte, bis das Krankenhaussystem es meldet (Stufe 5) |
| E-Mails landen im Spam | Eigene Absenderadresse der Einrichtung, wenig Text, ein Link |
| Falscher Empfänger durch Tippfehler | Adresse beim Start zweimal eingeben, Geburtsdatum vor dem Öffnen |
| Schnittstelle wird zu groß geplant | Nur bauen, was die laufende Stufe braucht |

## Entscheidungen

| # | Frage | Empfehlung |
|---|---|---|
| 1 | Womit fangen wir an? | Knie-Operation mit Schmerzskala und eigenen Fragen. Braucht keine Lizenz und zeigt alle Regeln |
| 2 | Wer darf eine Serie übernehmen? | Jeder, der den Patienten öffnen darf, mit Eintrag im Protokoll |
| 3 | Wer legt Vorlagen an? | Vorerst nur Administratoren, da es heute keine weitere Rolle gibt |
| 4 | Plugin oder fester Teil von onEHR? | Plugin mit erweiterter Schnittstelle |
| 5 | Wer klärt die Frage zum Medizinprodukt? | Eine benannte Person, angestoßen während Stufe 1 |

Für den Start von Stufe 1 müssen nur die Fragen 1 bis 4 entschieden sein.
