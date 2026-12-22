# Mitgelieferte Formular-Pakete

Importieren: „Formulare“ → „Import Form“ → Datei wählen. Vor dem Import zeigt onEHR, was neu angelegt und was
wiederverwendet wird. Format und Regeln stehen in [docs/form-bundles.md](../../docs/form-bundles.md).

## `basisdiagnosen.json`

| Bestandteil | Zweck |
|---|---|
| „Aufnahme mit Basisdiagnosen“ | Fertiges Formular mit Widget und Aufnahmediagnosen. Auch als Vorlage für eigene Formulare |
| Widget „Basisdiagnosen“ | Liste der Diagnosen mit Neu, Öffnen, Bearbeiten und Übernehmen |
| „Basisdiagnose“ | Formularteil hinter Neu, Öffnen und Bearbeiten |
| „Aufnahmediagnose“ | Formularteil für die Diagnosen dieses Falls, Ziel von „Übernehmen“ |
| `basisdiagnosen::liste` | Abfrage des Widgets |
| `vg_Diagnosis.v1.1.1` | openEHR-Template (OPT und WebTemplate) |

Gut zu wissen:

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

Die Datei wird erzeugt, nicht von Hand bearbeitet. Quelle ist
[basisdiagnosen-bundle.js](../../apps/api/scripts/basisdiagnosen-bundle.js):

```bash
npm run build --workspace=api && npm run bundle:basisdiagnosen --workspace=api
```
