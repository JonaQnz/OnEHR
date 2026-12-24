# Mitgelieferte Formular-Pakete

Importieren: „Formulare“ → „Import Form“ → Datei wählen. Vor dem Import zeigt onEHR, was neu angelegt und was
wiederverwendet wird. Format und Regeln stehen in [docs/form-bundles.md](../../docs/form-bundles.md).

## Mobilitätsverlauf · Starter für den OnEHR Hub

[Komplett-Paket](mobilitaet/mobilitaet.json) · [OPT](mobilitaet/onehr_mobilitaet.v1.opt.xml) · [WebTemplate](mobilitaet/onehr_mobilitaet.v1.webtemplate.json)

Eigenes deutschsprachiges Demo-Template `onehr_mobilitaet.v1` mit dem lokalen Archetyp
`openEHR-EHR-EVALUATION.onehr_mobility.v0` in einer Encounter-Composition. Kein externes Modellpaket,
keine mitgelieferten Patienten, keine klinische Validierung. Die Einheit ist Meter. Die drei lokalen
Codes stehen für selbstständiges Gehen, Begleitung und körperliche Hilfe.

1. Im Hub die Details öffnen, Import prüfen und bestätigen. Der Import braucht eine verbundene EHRbase
   mit Schreibrechten für das OPT und die beiden Stored Queries. Dabei werden auch zwei Widgets angelegt.
2. Erst den Formularteil „Mobilisation“, dann „Mobilitätsverlauf“ veröffentlichen.
3. Das Formular mit einer Testperson starten. Zeitpunkt, Gehstrecke, Unterstützung und nächstes Ziel angeben.
   Hilfsmittel, Anzahl der Pausen und Notiz ergänzen. Speichern und für einen späteren Zeitpunkt wiederholen.
4. Beim nächsten Start zeigt `onehr_mobilitaet::gehstrecke` die letzten 100 Einheiten als Verlauf.
   `onehr_mobilitaet::einheiten` liefert die letzten 20 Einheiten mit Dokumentreferenzen für Öffnen und
   Bearbeiten. Beide Abfragen verwenden den EHR-Kontext und filtern auf das Paket-Template.

Nach einem API-Build erzeugt `node apps/api/scripts/mobilitaet-bundle.js` das Paket erneut.
Das WebTemplate stammt aus EHRbase 2.30.0 nach Upload des OPT. Bei inhaltlichen Änderungen
auch Paketversion und Metadaten in `apps/web/src/integration/hub.ts` aktualisieren.

## Diagnosen (`basisdiagnosen.json`)

Sieben Formularteile, die sich einzeln in eigene Formulare einbinden lassen. Im Hub unter „Diagnosen“ oder als Datei
importieren, veröffentlichen, dann im eigenen Formular „Ganzes Formular“ hinzufügen und den Teil auswählen.

| Formularteil | Vorbelegt | Felder außer Diagnose und Kommentar |
|---|---|---|
| „Basisdiagnose“ | nichts | Status, Sicherheit, Schweregrad, Lokalisation, Beginn, Ende |
| „Aufnahmediagnose“ | Aufnahmediagnose: Ja | Sicherheit, Fallnummer |
| „Hauptdiagnose“ | Diagnoseart: Hauptdiagnose | Sicherheit, Schweregrad, Lokalisation, Beginn, Fallnummer |
| „Nebendiagnose“ | Diagnoseart: Nebendiagnose | wie Hauptdiagnose |
| „Verdachtsdiagnose“ | Sicherheit: Vermutet | Verdacht seit, Begründung statt Kommentar |
| „Dauerdiagnose“ | Verlauf: Chronisch, Status: Aktiv | Einstellung, Schweregrad, bekannt seit |
| „Frühere Erkrankung“ | Zeitbezug: Vergangen | Lokalisation, Beginn, Ende |

**ICD-10-GM ist optional und nicht enthalten.** Jede Diagnose hat neben dem Freitext „Code hinzufügen“. Solange die
ICD-10-GM fehlt, wird der Code von Hand eingetragen und mit einem Hinweis ungeprüft gespeichert. Unter „Terminologien“ →
„Externe Terminologien“ lässt sie sich jederzeit hochladen. Danach sucht dasselbe Feld nach Code und Text und lehnt
ungültige Codes ab, ohne Änderung am Formular. Einen neuen Jahrgang einfach dazu hochladen, die Felder verwenden den neuesten.

Weitere Bestandteile:

| Bestandteil | Zweck |
|---|---|
| „Diagnosen“ | Fertiges Formular mit dem Widget und allen Formularteilen. Auch als Vorlage für eigene Formulare |
| Widget „Basisdiagnosen“ | Liste der Diagnosen mit Neu, Öffnen, Bearbeiten (als Basisdiagnose) und Übernehmen (als Aufnahmediagnose) |
| `basisdiagnosen::liste` | Abfrage des Widgets |
| `vg_Diagnosis.v1.1.1` | openEHR-Template (OPT und WebTemplate) |

Gut zu wissen:

- **Wer Version 1.0.0 importiert hat**, bekommt neue Versionen derselben Formulare. „Aufnahme mit Basisdiagnosen“ heißt jetzt „Diagnosen“.
- **Jede Diagnose ist ein eigenes Dokument.** Nebendiagnosen in fremden Dokumenten bleiben beim Bearbeiten erhalten,
  stehen aber nicht in der Liste.
- **„Übernehmen“ braucht einen Fall** (`encounterId` im Aufruf). Ohne Fall ist die Aktion gesperrt und sagt warum.
  Soll es auch ohne gehen, im Widget die Zuordnung der Fallnummer entfernen.
- **Übernommen wird als „Aufnahmediagnose: Ja“** mit Diagnose, Sicherheit und Fallnummer. Die Herkunft steht als Link im
  neuen Dokument.
- **Wer eine Aufnahmediagnose neu eintippt, trägt die Fallnummer selbst ein.** Automatisch kommt sie nur beim Übernehmen.
- **Aufnahmediagnosen stehen mit in der Liste**, erkennbar an den Spalten „Aufnahmediagnose“ und „Fall“. EHRbase kann
  sie nicht ausblenden, weil es in Abfragen kein `EXISTS` unterstützt.
- **Kein Fall heißt nicht „patientenweit“.** Dafür hat das Template kein Feld.
- Die Liste zeigt Status und Sicherheit so, wie sie gespeichert sind, also auf Englisch (`Active`, `Confirmed`).

Die Datei und ihre Hub-Karte `basisdiagnosen.card.json` werden erzeugt, nicht von Hand bearbeitet. Quelle ist
[basisdiagnosen-bundle.js](../../apps/api/scripts/basisdiagnosen-bundle.js):

```bash
npm run build --workspace=api && npm run bundle:basisdiagnosen --workspace=api
```

## Weitere Starter mit Skripten und lokalen Terminologien

Beide Pakete sind Demonstrationsmodelle, keine klinisch validierten Instrumente. Voraussetzung sind
eine beschreibbare EHRbase sowie das konfigurierte Plugin `hapi-terminology` mit einem HAPI-FHIR-Server.
Für neue Codelisten werden `terminology.manage` und `terminology.publish` benötigt. Beim Import
entstehen das eigene Template, eine lokale Terminologie mit sechs Konzepten, ein Formularteil, das
umgebende Formular, zwei AQL-Abfragen und zwei Widgets. Erst den Formularteil, dann das Formular
veröffentlichen. Die Verlaufsanzeige zeigt die letzten 100 Einträge und die Tabelle die letzten 20.

### [Trinkprotokoll](trinken/trinken.json)

- „Trinkeintrag“ erfasst Zeitpunkt, Getränk, Portionsgröße, Anzahl, Trinkweise und Besonderheiten.
- Beispiel mit Testperson: Wasser aus der Codeliste auswählen und zweimal 150 mL erfassen.
  Das [Skript](trinken/trinken.script.ts) berechnet 300 mL. Bei einer Besonderheit ist die Notiz Pflicht.
  Die Menge gilt für diesen Eintrag, nicht als Tagesbilanz.
- [Template](trinken/onehr_trinken.v1.opt.xml) · [WebTemplate](trinken/onehr_trinken.v1.webtemplate.json)

### [Schlafprotokoll](schlaf/schlaf.json)

- „Schlafeintrag“ dokumentiert Einschlafen, Aufwachen, Erholung, Wachzeit und einen codierten Einflussfaktor.
- Beispiel mit Testperson: 22 Uhr bis 6 Uhr am Folgetag, 30 Minuten Wachzeit und Geräusche als Einflussfaktor.
  Das [Skript](schlaf/schlaf.script.ts) berechnet 450 Minuten. Ohne Unterbrechung wird die Wachzeit
  ausgeblendet und die Schlafdauer neu berechnet. Die Eingaben verwenden die lokale Zeitzone des Browsers.
- [Template](schlaf/onehr_schlaf.v1.opt.xml) · [WebTemplate](schlaf/onehr_schlaf.v1.webtemplate.json)

Nach dem API-Build erzeugt `node apps/api/scripts/diary-bundles.js` beide Pakete und Katalogkarten neu.
Die Tests prüfen den reproduzierbaren Export und führen die Skripte in der Formular-Runtime aus.
