# Patienten aus dem KIS übernehmen (HL7 v2 ADT)

Das Plugin `formbuilder-plugin-kis` nimmt ADT-Nachrichten über MLLP an und pflegt damit die Patientenliste.

## Einrichten

1. Plugin einschalten, unter „Einstellungen“ die Absender eintragen (IP-Adresse oder Netz, je Zeile eine) und den Empfang einschalten.
   Ohne Absender nimmt onEHR nichts an.
2. Port nach außen geben. In Docker beim API-Dienst, z. B. in `docker-compose.override.yml`:

   ```yaml
   services:
     api:
       ports:
         - "10.1.2.3:2575:2575"
   ```

   MLLP ist unverschlüsselt und kennt keine Anmeldung. Den Port deshalb nur an eine Adresse im Kliniknetz binden oder ein VPN benutzen.
   Hinter Docker sieht onEHR oft die Adresse des Docker-Netzes statt der des KIS. Welche Adresse abgewiesen wurde, steht unter „Eingang“.
   In diesem Fall muss die Firewall des Servers den Zugang begrenzen.
3. Im KIS oder Kommunikationsserver onEHR als Empfänger eintragen.

Vorher lässt sich unter „Eingang“ eine Beispielnachricht einfügen und prüfen, ohne etwas zu speichern.

## Was mit den Nachrichten geschieht

| Ereignis | Wirkung |
| --- | --- |
| A01, A04, A05, A08, A28, A31 | Patient anlegen (mit Akte in EHRbase) oder Name, Geburtsdatum und Geschlecht aktualisieren |
| A18, A34, A36, A40 (Zusammenführen), A29 (Löschen) | nur auflisten, ein Mensch entscheidet |
| alle anderen ADT | annehmen und übergehen |

Gelesen werden PID-3 (Nummer), PID-5 (Name), PID-7 (Geburtsdatum) und PID-8 (Geschlecht). Aus PID-3 zählt nur die eingestellte Art
(`PI`), nie eine Versichertennummer. Angaben, die in der Nachricht fehlen, löschen hier nichts.

## Quittungen

- `AA`: übernommen. Auch dann, wenn EHRbase gerade nicht erreichbar ist: onEHR bewahrt je Patient den neuesten Stand auf und versucht es
  jede Minute erneut. Ein Patient, der sich nicht speichern lässt, hält die anderen nicht auf. Was wartet, steht mit dem Grund unter
  „Eingang“ und lässt sich dort verwerfen.
- `AE`: Die Nachricht selbst ist fehlerhaft, der Grund steht in MSA-3. Unverändert wiederholen hilft nicht.
- `AR`: Zurzeit nicht möglich, z. B. weil der Server nichts speichern kann. Bitte wiederholen.

Aufbewahrte Stände und Hinweise liegen unter `data/plugins/kis/` und enthalten Patientendaten.

## Grenzen

- Legt die aktive Verbindung die Patienten über FHIR an, aktualisiert das Plugin nur bekannte Patienten.
- Nur Empfang, keine Aufenthalte, Fälle oder Stationen, kein TLS.
