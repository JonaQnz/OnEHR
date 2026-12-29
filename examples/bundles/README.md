# Mitgelieferte Formular-Pakete

Importieren: „Formulare“ → „Import Form“ → Datei wählen. Vor dem Import zeigt onEHR, was neu angelegt und was
wiederverwendet wird. Format und Regeln stehen in [docs/form-bundles.md](../../docs/form-bundles.md).

Vitalzeichen, Schmerz, Pflege-Assessment, Sozialanamnese und Kurzübersicht haben eine eigene Anleitung:
[Basispakete für Station und Aufnahme](BASISPAKETE.md).

## Stationäre Aufnahme · das vollständige Beispiel

[Anleitung mit Beispielfall](aufnahme/README.md) · [Komplett-Paket](aufnahme/aufnahme.json)

Wer onEHR kennenlernen will, beginnt hier: ein Formular über vier Seiten aus sechs der unten beschriebenen Pakete, mit
berechneten Werten, Codelisten, Verläufen und einem erfundenen Fall zum Nachspielen.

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

## Vier eigenständige Anamnesepakete

| Paket | Umfang | Mitgelieferte Codeliste |
|---|---|---|
| [Allergien und Unverträglichkeiten](allergien/allergien.json) | 17 Felder für Auslöser, Reaktion, Exposition, Abklärung und Maßnahmen | Auslösergruppen |
| [Medikationsanamnese](medikation/medikation.json) | 18 Felder für berichtete Einnahme, Stärke, Schema, Quelle und Abgleich | Anwendungswege |
| [Operationen und Eingriffe](eingriffe/eingriffe.json) | 17 Felder für Zeitraum, Region, Seite, Ergebnis, Implantate und Nachsorge | Eingriffsgruppen |
| [Familienanamnese](familie/familie.json) | 13 Felder für Erkrankung, Verwandtschaft, Familienzweig, Erkrankungsalter und Verlauf | Verwandtschaftsgrade |

Jedes Paket hat ein eigenes deutschsprachiges OPT mit lokalem EVALUATION-Archetyp, ein WebTemplate,
einen wiederverwendbaren Formularteil und ein Gesamtformular. Die AQL-Abfrage liefert höchstens 100
Einträge für das aktuelle EHR und das jeweilige Template, nach Erfassungszeit absteigend. Das Widget
öffnet vorhandene Dokumente zur Ansicht oder Bearbeitung. Für weitere Einträge den Baustein erneut hinzufügen.

1. Im Hub das Paket öffnen und „Import prüfen“ wählen. EHRbase muss Templates und Stored Queries
   annehmen. Die lokalen Codelisten benötigen das konfigurierte HAPI-Terminologie-Plugin und Rechte
   für die Verwaltung und Veröffentlichung von Terminologien. Familienanamnese unterstützt zusätzlich
   eine separat bereitgestellte ICD-10-GM. Die lokalen Listen sind projektspezifisch.
2. Den Formularteil vor dem Gesamtformular veröffentlichen. Mit einer Testperson einen Eintrag
   speichern, erneut öffnen und die codierte Angabe kontrollieren.
3. Im Formulareditor den eingebundenen Formularteil auswählen. Unter „Optionale Bereiche“ ganze
   Gruppen abschalten oder unter „Felder in dieser Form“ einzelne Felder auswählen. Die Auswahl gilt
   für diese Einbindung. Das Zuklappen in der Live-Ansicht verändert keine Werte und keine Konfiguration.

Das gemeinsame Skript der Bausteine prüft bei zwei Zeitangaben, ob das Ende
vor dem Beginn liegt. Unbekannte Zeiten dürfen leer bleiben. Es gibt keine automatische Diagnose,
Verordnung, Dosisprüfung oder Allergiewarnung. Eine leere Liste belegt keine negative Anamnese.
Alle vier Pakete sind Beispiele ohne klinische Freigabe. Vor dem Einsatz sind Modelle, Terminologien
und Arbeitsabläufe vor Ort fachlich zu prüfen.

Die Quellen liegen in [scripts/basis](../../apps/api/scripts/basis). Nach Änderungen an den Feldmodellen
mit `python3 apps/api/scripts/basis/templates.py` die OPTs erzeugen und aus einer Test-EHRbase die
passenden WebTemplates übernehmen. Bei veröffentlichten Modellen vorher die Versionen anheben.
Mit `npm run build -w api && npm run bundle:basis -w api` alle vier Pakete samt Hub-Karten neu erzeugen.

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
