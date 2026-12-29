# Stationäre Aufnahme · das vollständige klinische Beispiel

[Komplett-Paket](aufnahme.json) · [Beispielfall](beispielfall.json)

Ein Formular für die Aufnahme auf Station, vom Überblick bis zum Pflege-Assessment. Es setzt sich aus sechs anderen
Paketen zusammen und zeigt, wie Templates, Formularteile, Skripte, Codelisten, Abfragen und Widgets zusammenspielen.

> Das Paket ist ein Beispiel ohne klinische Freigabe. Der Beispielfall ist frei erfunden und keine
> Behandlungsempfehlung.

![Überblick mit NEWS2-Verlauf, Sauerstoffsättigung, Allergien und Medikation](../../../docs/assets/widgets.png)

## Was enthalten ist

| Seite | Inhalt |
| --- | --- |
| **Überblick** | Verlauf von NEWS2 und Sauerstoffsättigung, Allergien, Medikation, Schmerz und Messungen als Tabelle |
| **Anamnese** | Reaktionsanamnese und Medikationseintrag (beide mehrfach), Wohnen und Versorgung, Tabak und Alkohol |
| **Befund** | Vitalzeichen mit NEWS2 und BMI, Schmerzen im Detail |
| **Pflege** | Barthel-Index mit Verlauf, Sturzrisiko |

Im Paket liegen 31 Teile: das Formular mit acht Formularteilen, sechs Templates, sieben AQL-Abfragen, sieben Widgets und
zwei Codelisten. Es sind dieselben Teile wie in den einzelnen Paketen. Wer eines davon schon importiert hat, bekommt sie
nicht doppelt.

## Voraussetzungen

- eine verbundene EHRbase, die Templates und Stored Queries annimmt
- das Plugin `hapi-terminology` mit einem HAPI-FHIR-Server für die beiden Codelisten
- die Rechte `terminology.manage` und `terminology.publish`
- eine Testperson mit EHR, keine echten Patienten

## Den Beispielfall durchspielen

1. Im Hub „Stationäre Aufnahme“ öffnen, den Import prüfen und bestätigen.
2. Erst die acht Formularteile veröffentlichen, dann das Formular.
3. Eine Testperson anlegen: Martha Beispiel, geboren am 12.04.1948.
4. Das Formular starten und die Werte aus der Tabelle eintragen. Berechnete Felder füllen sich von selbst.
5. „Alle prüfen“, dann „Alle finalisieren“.
6. Das Formular erneut öffnen. Der Überblick zeigt jetzt die gespeicherten Einträge. Über „Bearbeiten“ in einer Zeile
   lässt sich ein Dokument korrigieren.

Frau Beispiel kommt mit zunehmender Atemnot und Husten seit drei Tagen.

| Formularteil | Eintragen | Ergebnis |
| --- | --- | --- |
| Reaktionsanamnese | Penicillin, Allergie, bestätigt, Quaddeln am ganzen Körper, Auslösergruppe Arzneimittel | |
| Medikationseintrag | Ramipril 5 mg, 1 Tablette morgens, regelmäßig, Anwendungsweg oral | |
| Medikationseintrag (zweiter) | Tiotropium 18 µg, 1 Inhalation morgens, Abgleich ausstehend | |
| Wohnen und Versorgung | Allein, Pflegedienst, Pflegegrad 2, 2. Stock ohne Aufzug | |
| Tabak und Alkohol | Früher geraucht, 20 Zigaretten am Tag, 45 Jahre, rauchfrei seit 2019 | **45 Packungsjahre** |
| Vitalzeichen mit NEWS2 | Wach, 148/86 mmHg, Puls 104, Atemfrequenz 24, SpO₂ 91 % unter 2 l/min Sauerstoff, 38,2 °C, 164 cm, 58 kg | **NEWS2 9**, **BMI 21,6** |
| Schmerzen im Detail | Ruhe 2, Belastung 5, erträglich 3, Brustkorb beidseits, Oberkörper hochgelagert | |
| Barthel-Index | Zehn Bereiche, Werte in `beispielfall.json` | **65 Punkte** |
| Sturzrisiko | Erhöht: Sturz im letzten Jahr, unsicherer Gang, eingeschränktes Sehen | |

Alle Angaben samt Uhrzeiten stehen in [beispielfall.json](beispielfall.json), dazu zwei frühere Messungen. Mit ihnen zeigt
der Überblick einen Verlauf: NEWS2 1, dann 5, dann 9.

## Was dabei in der EHRbase entsteht

Beim Finalisieren entstehen neun Dokumente aus sechs Templates. onEHR speichert sie gemeinsam in einer CONTRIBUTION:
entweder alle oder keines. Wie das geprüft wird, steht unter
[Speichern als Contribution](../../../docs/testing/contributions.md).

## Neu erzeugen

```bash
node examples/bundles/quellen/aufnahme.js
```

Das Paket entsteht aus den Paketen `allergien`, `medikation`, `sozialanamnese`, `vitalzeichen`, `schmerz` und
`pflegeassessment`. Wer eines davon ändert, erzeugt danach auch dieses Paket neu.
`tests/deploy/admission-package.test.js` schlägt fehl, wenn das vergessen wurde.
