# Offene Aufgaben aus dem openEHR-Review

## Vor dem nächsten klinischen Einsatz prüfen

- [ ] **Maßeinheiten über alle Speicherwege absichern.** Die Ersatzwerte `cm` im Designer und `1` im Canonical Encoder entfernen. Ohne Vorbelegung eine explizite Einheit ermöglichen und validieren. Bereits gespeicherte Werte vor einer Migration prüfen. Testfälle mit fehlender, erlaubter und unzulässiger Einheit für FLAT und Canonical JSON ergänzen.
- [x] **Entwürfe lokal halten.** EHRbase speichert auch Entwürfe als abgeschlossen. Seit dem 31.12.2026 entsteht dort ein Dokument erst beim Finalisieren, geprüft in `test-forms.test.js`.
- [ ] **Status und Änderungsart im CDR verifizieren.** Audit- und Versionsheader an die unterstützte REST-Version anpassen. Nach Einzel- und Sammelspeicherung die konkrete Version anhand des Lifecycle-Codes prüfen. Vorübergehende Lesefehler erneut prüfen.
- [ ] **Änderungsgründe erhalten.** Bei einzelnen CONTRIBUTION-Schreibvorgängen mit LINK oder TERM_MAPPING auch Amendment und Beschreibung übernehmen. Die Audit-Daten der gespeicherten Version zurücklesen und vergleichen.

## Konformität und Regressionstests

- [ ] Leeres COMPOSITION.content weglassen oder bei Pflichtinhalt das Speichern verhindern. Die bisherige Testerwartung korrigieren.
- [ ] EVENT_CONTEXT.setting mit der openEHR-Terminologie kodieren. Sprache und Kontext für FLAT und Canonical JSON aus derselben Konfiguration beziehen.
- [ ] Schwache ETags und vollständige VERSION_TREE_IDs einschließlich Zweigen verarbeiten. Bei unklarer Versionsreferenz keine andere Version auswählen.
- [ ] Vom WebTemplate bis zur gespeicherten Composition testen, dass Einzelimport, Gruppendrop und automatischer Import dieselben Codes, Rangwerte und Einheiten liefern.
- [ ] ACTION-Status, mehrere INSTRUCTION-Aktivitäten, Timing und die unterstützten ITEM-Strukturen gegen reale Templates prüfen. Nicht unterstützte Fälle sichtbar melden.

## Erweiterungen

- [ ] Prüfbereich im Designer mit Verweisen zu den Feldern und verbindlicher Prüfung vor Veröffentlichung ergänzen.
- [ ] Fehlende Werte mit null_flavour und null_reason erfassen.
- [ ] Veröffentlichte Formulare an konkrete AQL-Versionen, Template-Fingerprints und Terminologiezuordnungen binden.
- [ ] Für externe Übernahmen FEEDER_AUDIT ergänzen. Interne Referenzen weiterhin über LINK erhalten.
- [ ] Historische Patientenansicht mit version_at_time für Dokumente und Verzeichnisse umsetzen.
- [ ] Klinische Abläufe mit INSTRUCTION und ACTION anhand eines konkreten Anwendungsfalls modellieren.

## Referenzen

[REST-Übersicht](https://specifications.openehr.org/releases/ITS-REST/latest/overview.html) · [RM EHR](https://specifications.openehr.org/releases/RM/latest/ehr.html) · [RM-Datentypen](https://specifications.openehr.org/releases/RM/latest/data_types.html) · [BASE-Typen](https://specifications.openehr.org/releases/BASE/latest/base_types.html)
