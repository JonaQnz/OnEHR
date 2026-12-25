# Mapping-Assistent: Konzept

Stand: 25.12.2026. **Status: gebaut, Abnahme im Sales-Demosystem begonnen.** Offen ist außerdem „Nachricht testen“.

- So ist es umgesetzt: [FHIR mappings](../features/fhir-mappings.md)
- So wurde es geplant, und was anders kam: [Bauplan](mapping-assistent-bauplan.md)
- Erster klickbarer Entwurf: [Mapping-Assistent für onEHR](https://claude.ai/artifact/YSrKXnFmtyyZdHAGk99cY4) (privat)

Alle Messwerte stammen vom 24.12.2026 aus dem Sales-Demosystem und wurden nur lesend erhoben.

## Ziel

Wer ein Formular baut, sieht an jedem Feld sofort, ob und wo der Wert in FHIR ankommt. Fehlt etwas, hilft onEHR, die
Lücke zu schließen, statt nur einen Fehler zu melden. Zwei Fragen stehen im Mittelpunkt:

1. **Was ist schon gemappt, und wo landet es in FHIR?**
2. **Wie komme ich ohne Spezialwissen zu einem Mapping, das noch fehlt?**

## Ausgangslage

**Was die HIP verrät:** Der Mapping-Dienst nennt 80 aktive Mappings, 31 von FHIR und 19 von HL7v2 nach openEHR, 23 von
FHIR und 7 von HL7v2 nach FHIR. Zu jedem gibt es die Bedingungen, unter denen es greift.

**Was sie nicht verrät:** welches Feld wohin geht. Diese Information gibt es dort nicht. Man bekommt sie nur, indem man
ein Dokument mit bekannten Werten speichert und nachsieht, wo sie in FHIR auftauchen.

**Was dabei in die Irre führt:** Die meisten Beispiele im Demosystem kamen als FHIR-Nachricht herein und tragen das
Original noch in sich. onEHR schreibt direkt nach openEHR. Bei der Medikationsangabe kommen dann zum Beispiel
Beschreibung und Kommentar in keinem von 15 Dokumenten an, und der Name des Medikaments steht an einer anderen Stelle.
**Es zählt also nur, was die HIP selbst umwandelt.** Deshalb lernt onEHR nicht aus vorhandenen Dokumenten, sondern
schreibt eigene.

## Die Idee: ein Bild statt einer Tabelle

| Ebene | Frage | Antwort |
|---|---|---|
| **Landkarte** | Was fließt überhaupt nach FHIR? | Formulare und Nachrichten links, Templates in der Mitte, FHIR rechts. Wer auf etwas zeigt, sieht nur dessen Weg |
| **Feld-Flow** | Was wird aus jedem Feld? | Je Feld eine Linie zu seiner Stelle in FHIR. Verlorene Werte enden sichtbar im Leeren |
| **Probelauf** | Stimmt das wirklich? | onEHR schreibt erfundene Dokumente, liest sie aus FHIR zurück, vergleicht und löscht sie wieder |
| **Planen** | Wohin sollte ein verlorener Wert? | Vorschläge nach Name und Datentyp, oder die Linie selbst ziehen. Heraus kommt eine Wunschliste fürs HIP-Team |
| **Im Designer** | Welche Folgen hat mein Formular? | Dieselbe Ansicht für die eigenen Felder, dazu eine Zeile an jedem Feld und eine Markierung in der Feldliste |

### Regeln dafür

- **Nur Nachgewiesenes sieht nachgewiesen aus.** Ergebnis, Plan und Vorschlag haben eigene Linien, und Vorschläge heißen
  auch so. Jede Farbe steht zusammen mit einem Symbol oder Wort.
- **Klartext vor Pfad.** Zuerst „Körperstelle“, darunter klein `bodySite`.
- **Zuerst das Wichtige.** Felder, die in Formularen stehen, kommen zuerst, der Rest ist eingeklappt.
- **Kein Umweg über Fachwissen.** Statt „409“ steht da, was fehlt und wo man es einträgt.

## Ergebnis der Erprobung

Erprobt gegen eine echte EHRbase und einen Nachbau der HIP auf dem Entwicklungsrechner. **Der Nachbau wandelt so um, wie
wir es im Demosystem gemessen haben, er ist aber nicht die HIP.** Seine Zahlen je Template sagen deshalb nichts über das
echte System.

- 30 Templates in je 12 bis 34 Sekunden geprüft, mit 10 bis 26 Dokumenten. Danach lag keines mehr dort.
- Für 29 von 31 Templates mit Mapping schlägt onEHR ohne Blick in den Katalog die richtige FHIR-Ressource vor. Die Regel
  wurde an denselben Templates eingestellt, für neue ist das also eher optimistisch.

## Grenzen

- Fest verdrahtete Werte und seltene Sonderfälle der HIP bleiben unsichtbar.
- Person (`vg_Person`) ist nicht prüfbar: Es gibt sie nur einmal je Patient, und sie gehört zu den Stammdaten.
- HL7v2-Mappings erscheinen in der Landkarte, werden aber nicht geprüft.
- onEHR kann Mappings vorbereiten, nicht einspielen. Die Mapping-Liste ist nur lesbar.

## Noch offen

| # | Frage | Stand |
|---|---|---|
| 1 | Abnahme im Sales-Demosystem | Drei Templates sind geprüft, alle Testdokumente sind gelöscht und auch aus FHIR verschwunden. „Diagnose“ stimmt mit den Sollwerten im [Bauplan](mapping-assistent-bauplan.md#abnahme-im-sales-system) überein, bis auf Name und Körperstelle: Als reiner Text kommen sie nicht an, vermutlich fehlt ihnen ein Code. Medikation und Gewicht stehen noch aus |
| 2 | Kommen Nebendiagnosen in FHIR an? | Im ersten Probelauf mit `vg_Diagnosis.v1.2.0` nicht: Keines ihrer Felder kam an. Ob das so gewollt ist, weiß das HIP-Team |
| 3 | Wohin geht die Wunschliste? | Mit dem HIP-Team klären. Die Namen der Mappings enden auf `main\|8c06ece`, das sieht nach einem Git-Repository aus |
| 4 | **Nachricht testen:** FHIR- oder HL7-Nachricht einfügen und sehen, welches Mapping greift und was fehlt | Nicht gebaut. Vorher vom HIP-Team bestätigen lassen, was eine Bedingung ohne erwarteten Wert bedeutet |
