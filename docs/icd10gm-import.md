# ICD-10-GM vom BfArM einspielen

Das Plugin `formbuilder-plugin-icd10gm` holt die amtliche ICD-10-GM vom BfArM und spielt sie in den Terminologieserver ein.

## Benutzen

1. Unter **Plugins** „ICD-10-GM-Import (BfArM)“ einschalten. Das Terminologie-Plugin (HAPI) wird dabei mit
   eingeschaltet. Der HAPI-Server selbst muss laufen.
2. Unter **Terminologien** erscheint der Abschnitt **Kataloge**. „Einspielen“ fragt beim BfArM die angebotenen Versionen ab.
3. Version wählen, die Downloadbedingungen lesen und ankreuzen, „Herunterladen und einspielen“.

Das BfArM liefert die Dateien nach der Zustimmung über einen eigenen Dateiserver aus. Eine Firewall muss deshalb vom onEHR-Server aus
beide Adressen zulassen (HTTPS, Port 443):

- `www.bfarm.de` – Downloadseite und Zustimmung
- `multimedia.gsb.bund.de` – die Dateien selbst, unter `/BfArM/`

Weiterleitungen an andere Adressen lehnt das Plugin ab. An den Dateiserver gehen weder Cookies noch Formulardaten.

Hat der Server keinen Internetzugang: die ZIP-Datei „ICD-10-GM … Systematik ClaML/XML“ selbst herunterladen und im selben Fenster
auswählen. Sie muss nicht entpackt werden.

Nötig sind die Rechte `terminology.manage` und `terminology.publish`. Eine vorhandene Version wird nie ersetzt; eine neue Jahresversion
kommt daneben, und Felder ohne feste Version benutzen dann die neueste. Wird das Plugin ausgeschaltet, bleiben eingespielte Codes erhalten.

## Zustimmung

Das BfArM verlangt vor jedem Download die Zustimmung zu seinen Bedingungen. Das Plugin sendet dieses Formular nur ab, wenn eine Person
in onEHR das Häkchen gesetzt hat. Im Audit-Protokoll steht, wer wann welche Version geladen hat.

## Was eingespielt wird

- Alle endständigen Codes, also die, mit denen kodiert werden darf. Kapitel, Gruppen und Codes, denen noch eine Stelle fehlt, nicht.
- Vierte und fünfte Stellen aus Zusatzlisten („Modifier“) werden aufgelöst: `E10` + `.2` + `0` → `E10.20`. Beachtet werden vererbte und
  ausgeschlossene Listen, eingeschränkte Stellen (`ValidModifierClass`) und verbotene Kombinationen (`excludeOnPrecedingModifier`).
- Als Text der lange, selbstsprechende Titel (`preferredLong`), sonst der Klassentitel; bei aufgelösten Stellen mit Doppelpunkt angehängt.
- Vorabfassungen bekommen die Version `<Jahr>-vorab`, damit sie der endgültigen Fassung nicht im Weg stehen.

## Prüfung

Liegt der ZIP-Datei das ClaML-Schema bei (XSD, sonst DTD), wird jedes Element dagegen geprüft: bekannte Elemente und Angaben, erlaubte
Verschachtelung, Pflichtangaben. Fehlt das Schema, wird nur der Aufbau geprüft. Abweichungen erscheinen nach dem Einspielen als Hinweis. Reihenfolge und Datentypen prüft es nicht.
Abgelehnt werden beschädigte Dateien, andere Klassifikationen (OPS, ICD-10-WHO, ICD-O-3), doppelte Codes, fehlende Texte und Verweise ins
Leere.

## Weitere Kataloge

Ein Plugin meldet einen Katalog mit `context.registerTerminologySource(...)` an (`TerminologySource` in `packages/core/src/terminology`).
Es liefert nur Codes. Das Speichern übernimmt der Terminologie-Anbieter mit der Fähigkeit `import`.
