# Basispakete für Station und Aufnahme

Fünf Pakete für häufige Dokumentation. Im OnEHR Hub öffnen oder unter „Formulare“ → „Import Form“ als Datei wählen,
dann prüfen, bestätigen und veröffentlichen. Jedes Formularteil lässt sich danach einzeln in eigene Formulare einbinden („Ganzes Formular“ hinzufügen).

| Paket | Formularteile | Anzeigen |
|---|---|---|
| [Vitalzeichen](vitalzeichen/vitalzeichen.json) | Vitalzeichen mit NEWS2 · Blutdruck · Puls · Körpertemperatur · Atmung und Sauerstoff · Bewusstsein · Größe und Gewicht | Messungen als Tabelle, acht Verläufe |
| [Schmerzerfassung](schmerz/schmerz.json) | Schmerzen im Detail · Schmerzstärke kurz | Einträge, Verlauf in Ruhe und bei Belastung |
| [Pflege-Assessment](pflegeassessment/pflegeassessment.json) | Barthel-Index · Sturzrisiko · Hilfsmittel | Verlauf, Bereiche im Vergleich, Einträge |
| [Sozialanamnese](sozialanamnese/sozialanamnese.json) | Wohnen und Versorgung · Beruf und Alltag · Tabak und Alkohol | letzter Stand je Bereich |
| [Kurzübersicht](kurzuebersicht/kurzuebersicht.json) | keine, nur Anzeige | Allergien, Diagnosen, Medikation, Eingriffe |

Die Pakete brauchen keine Terminologie, kein Plugin und keine Fallnummer. Die Kurzübersicht liest die Einträge der Pakete
[Allergien, Medikation und Eingriffe](README.md) und Diagnosen aus allen Dokumenten mit dem Archetyp
`openEHR-EHR-EVALUATION.problem_diagnosis.v1`. Ohne solche Einträge lässt sie sich importieren, bleibt aber leer.

**Beispiele, keine klinische Freigabe.** Vor dem Einsatz fachlich prüfen, besonders Punktwerte und Auswahltexte.

## Was gerechnet wird

| Wert | Regel |
|---|---|
| NEWS2 | Punktebereiche des Royal College of Physicians (2017). Bleibt leer, bis alle sieben Angaben da sind, und nennt, was fehlt. Weist auf einzelne Werte mit 3 Punkten hin. Gilt ab 16 Jahren, nicht in der Schwangerschaft. |
| SpO₂-Skala 2 | nur, wenn sie ausdrücklich angehakt ist |
| BMI | Gewicht und Größe aus demselben Dokument |
| Barthel-Index | Summe der zehn Bereiche, erst wenn alle angegeben sind. Einteilung wie ICD-10-GM U50. Die Auswahltexte sind eigene Kurzfassungen, nicht der Wortlaut eines Manuals. |
| Packungsjahre | Zigaretten pro Tag ÷ 20 × Jahre |

Das Sturzrisiko hat bewusst keinen Punktwert. Die Faktoren werden mit Ja oder Nein beantwortet, die Einschätzung trifft die Fachkraft.

## Gut zu wissen

- **Daten aus anderen Systemen:** Blutdruck, Puls, Atmung, Sättigung, Temperatur, Größe, Gewicht und BMI verwenden
  internationale openEHR-Archetypen. Die Verläufe zeigen deshalb auch Werte aus anderen Templates mit denselben Archetypen.
  Die Tabelle „Messungen“ zeigt nur Dokumente dieses Pakets.
- **Eigene Archetypen:** NEWS2, Bewusstsein, Schmerz, Barthel, Sturzrisiko, Hilfsmittel und Sozialanamnese verwenden lokale
  Archetypen (`onehr_…v0`). Andere Systeme verstehen sie nicht ohne Mapping.
- **Eine Zeit für alles:** „Gemessen am“ wird auf jede Messung übertragen, für die ein Wert eingetragen ist.
- **Bereiche im Vergleich:** Die Matrix zeigt je Tag einen Stand. Bei mehreren Barthel-Dokumenten an einem Tag gilt das letzte.
- **Kurzübersicht:** Eine leere Liste heißt „nichts dokumentiert“, nicht „nichts vorhanden“. Je Bereich höchstens 50 Einträge.
- **Hub:** Die Karten (`card.json`) entstehen beim Bauen. Eingetragen sind sie in `apps/web/src/integration/hub.ts`.

## Ändern und neu bauen

Felder, Abfragen und Widgets stehen in [`quellen/modelle.js`](quellen/modelle.js), Skripte in
[`quellen/skripte.js`](quellen/skripte.js). Nach einem API-Build:

```bash
node examples/bundles/quellen
```

Nur wenn sich Felder ändern, vorher Templates neu erzeugen und in eine frische lokale Test-EHRbase laden.
Andere Adressen lehnt das Skript ab:

```bash
node examples/bundles/quellen opt
```

```bash
node examples/bundles/quellen webtemplates http://127.0.0.1:58182/ehrbase/rest/openehr/v1
```

Bei veröffentlichten Paketen die Version in [`quellen/index.js`](quellen/index.js) erhöhen. Ein geändertes Template braucht
zusätzlich einen neuen Namen (`.v2`), weil EHRbase vorhandene Templates nicht überschreibt.

## Prüfen

`tests/deploy/basis-packages.test.js` läuft mit `npm test` und prüft Dateien, Punktwerte und Skripte.
`apps/web/src/components/FormRuntime.basisPakete.test.tsx` füllt drei Formulare in der Weboberfläche aus.

Import, Speichern, Abfragen und Wiederöffnen mit einer lokalen Test-EHRbase und einer leeren, migrierten PostgreSQL:

```bash
BASIS_PACKAGES=1 EHRBASE_TEST_URL=http://127.0.0.1:58182/ehrbase/rest/openehr/v1 FORMS_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:58432/basis_test node --test tests/integration/basis-packages.test.js
```
