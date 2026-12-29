# ADR-001: Form-Designer-Canvas – Fork härten oder eigene Canvas auf dem kanonischen Modell

- **Status:** Vorgeschlagen
- **Datum:** 2026-12-18
- **Kontext-Task:** #317 (Fix-Runde zu #312), Arbeitspaket p6-adr
- **Entscheidungsbedarf:** Die Umsetzung einer der Optionen ist ein **eigenes Aufgabenpaket nach ausdrücklicher Freigabe durch den Operator**. Diese ADR ändert keinen Code.

## Kontext

Der klinische Form-Designer (`apps/web/src/pages/FormBuilder.tsx`, ~4053 Zeilen) nutzt für die Zeichenfläche den vendored Fork `packages/react-form-builder2` (`docs/architecture/current-state.md:46-48`). Die wiederkehrenden Fehlerbilder lassen sich auf vier strukturelle Ursachen im Fork zurückführen:

1. **Modul-globaler Store:** `packages/react-form-builder2/src/stores/store.js:4-6` hält `_saveUrl`, `_onPost`, `_onLoad` als Modulvariablen; `store.js:8` legt genau eine `Store`-Instanz für das ganze Modul an. `store.setExternalHandler` (`store.js:121-124`) überschreibt diese Handler global. Deshalb überschreiben sich zwei gleichzeitig gemountete Builder-Instanzen (z. B. zwei Tabs, Vorschau + Editor oder ein eingebetteter Form-Section-Designer) gegenseitig Daten und Save-Callbacks. Auch `apps/web/src/designer/formCanvasStore.ts:1-17` greift direkt auf den globalen `ElementStore` von `react-form-builder2` zu.
2. **Handler nur einmal pro Mount gebunden:** Der `Preview`-Konstruktor liest `onLoad`/`onPost` aus den Props und ruft `store.setExternalHandler(onLoad, onPost)` einmalig auf (`packages/react-form-builder2/src/preview.jsx:20-24`). Spätere Prop-Änderungen kommen im Store nicht an; der Callback bleibt auf dem Stand des ersten Mounts (stale closure). Zudem abonniert `componentDidMount` den Store (`preview.jsx:47-51`), aber `componentWillUnmount` meldet das Abonnement nicht wieder ab (`preview.jsx:53-55`) – nach einem Remount (den `FormBuilder` bei Undo/Redo über `canvasGeneration` erzwingt, `FormBuilder.tsx:974-980, 1668-1694`) bleiben alte Listener aktiv.
3. **In-place-Mutation statt unveränderlicher Updates:** `Preview.updateElement` schreibt direkt in das State-Array (`data[i] = element`, `preview.jsx:73-88`) und mutiert anschließend das Element-Objekt selbst. `FormElementsEdit.editElementProp` mutiert `this.state.element[elemProperty]` direkt (`packages/react-form-builder2/src/form-elements-edit.jsx:41-42`), ebenso `onEditorStateChange` (`form-elements-edit.jsx:55-62`). Dadurch teilen Canvas, Inspector, History-Snapshots und React-State dieselben Referenzen; Snapshot-Vergleiche (Identität) greifen nicht zuverlässig, und ein „Zurück“ kann bereits mutierte Objekte wiederherstellen.
4. **Drei Undo/Redo-Fixrunden ohne stabile Lösung:** Bereits #210, #225 und #312 haben Undo/Redo im Designer nachgebessert. Der aktuelle Stand behilft sich mit vollständigen `builderItems`-Snapshots, einem History-Guard und einem kompletten Canvas-Remount per `key` (`FormBuilder.tsx:947-980`, `FormBuilder.tsx:1638-1712`), weil ein Live-Resync über `canvasStore.setData(...)` bei vielen neuen Objektreferenzen hängen blieb (`FormBuilder.tsx:967-974`). Das ist ein Workaround um die Mutations-/Global-Store-Probleme des Forks, keine Beseitigung.

Das kanonische Formmodell ist bereits die fachliche Quelle der Wahrheit; die Brücke zur Canvas-Repräsentation liegt als reine Adapter-Schicht vor (`apps/web/src/designer/formCanvasAdapter.ts:67-77`: `canvasToCanonical`/`canonicalToCanvas`, plus `normalizeCanvasItems` und `adoptAppliedTemplate`), getestet in `apps/web/src/designer/formCanvasAdapter.test.ts`. `react-dnd` ist in der Web-App bereits im Einsatz (`DesignerShell.tsx:2-3`, `CompositionBuilderCanvas.tsx:2`, `FormBuilder.tsx:4`) und steht für einen eigenen Canvas zur Verfügung. Als Regressionsnetz existiert die Playwright-Designer-Suite (`apps/e2e/tests/designer-roundtrip.spec.ts`, `designer-composition.spec.ts`, `designer-form-section.spec.ts`).

## Option 1: Fork härten

**Inhalt:** Den vendored Fork `packages/react-form-builder2` von innen reparieren:
- Store pro Instanz über React Context bereitstellen statt Modul-Singleton (`store.js:4-8`, `store.js:121-124`), `formCanvasStore` auf die Instanz umstellen.
- Unveränderliche Updates in `Preview.updateElement` (`preview.jsx:73-88`) und `FormElementsEdit` (`form-elements-edit.jsx:41-42, 55-62`) – neue Objekte/Arrays statt In-place-Mutation.
- Handler über Refs aktuell halten statt einmalig im Konstruktor (`preview.jsx:20-24`); Store-Abo in `componentWillUnmount` abbestellen (`preview.jsx:47-55`).
- Dazu gehören Anpassungen an sämtlichen internen Konsumenten des Forks (Drag&Drop, `ElementStore`, `form-dynamic-edit`, `sortable-form-elements`) sowie Tests im Paket.

**Aufwand:** ca. 5–9 Personentage. Der Fork ist tief mit globalem `ElementStore` und mutierenden Komponenten verwoben; jede Zustandsänderung muss auf ihre internen Nebenwirkungen geprüft werden. Zusätzlich entfällt der Remount-Workaround in `FormBuilder.tsx:1668-1694` erst, wenn die Re-Render-Kosten nachweislich gelöst sind.

**Risiko:** Mittel bis hoch. Wir warten weiter einen eigenen Fork einer nicht mehr gepflegten Bibliothek; jede künftige Anpassung (neue Feldtypen, Barrierefreiheit, Inspector-Integration) kostet erneut Fork-Pflege. Die Adapter-Schicht und der ~4053-Zeilen-`FormBuilder` bleiben bestehen. Das Risiko, dass die drei bekannten Fehlerklassen nur teilweise verschwinden (z. B. weil weitere Komponenten direkt mutieren), ist real.

**Migrationsweg:** Schrittweise im Fork, hinter einem Feature-Flag pro Formular (`useInstanceCanvasStore` / `immutableUpdates`), das die neue Store-/Update-Implementierung je Form aktiviert. Begleitend: Adapter-Roundtrip-Tests (`canonicalToCanvas`/`canvasToCanonical` in `formCanvasAdapter.test.ts`) müssen unverändert grün bleiben; die Playwright-Designer-Suite (`designer-roundtrip`, `designer-composition`, `designer-form-section`) dient als Regressionsnetz für Drag&Drop, Bearbeiten, Speichern und Undo/Redo. Rückfall durch Flag-Deaktivierung pro Form möglich.

**Was bleibt:** Fork und `react-form-builder2`-Abhängigkeit, `formCanvasAdapter` als Brücke, der Großteil von `FormBuilder.tsx`, sowie alle bestehenden Feldtypen und das Look-and-Feel der Canvas.

## Option 2: Eigene Canvas auf dem kanonischen Modell

**Inhalt:** Die Zeichenfläche in `apps/web/src/designer/*` neu aufbauen, direkt auf dem kanonischen Modell bzw. einer unveränderlichen Canvas-Projektion, die nur noch über `canonicalToCanvas`/`canvasToCanonical` (`formCanvasAdapter.ts:67-77`) mit dem kanonischen Modell synchronisiert wird:
- Drag&Drop mit dem bereits vorhandenen `react-dnd` (`DesignerShell.tsx:2-3`, Muster aus `CompositionBuilderCanvas.tsx`) statt der Fork-DnD-Schicht.
- Ein unveränderlicher Designer-Store pro Formularinstanz (kein Modul-Singleton), Undo/Redo über `createDesignerHistory` (`designerHistory.ts`) direkt auf dem kanonischen Modell – ohne Canvas-Remount (`FormBuilder.tsx:974-980, 1668-1694`).
- Inspector bindet an dieselbe Store-Instanz; keine In-place-Mutation von Elementen mehr.

**Aufwand:** ca. 12–20 Personentage. Enthalten sind Canvas-Rendering aller vorhandenen Elementtypen (inkl. FieldSet/Container, Custom-Elemente, Vorschau-/Read-only-Darstellung), Drag&Drop/Reordering, Tastatur-/Fokusverhalten, Inspector-Anbindung, Undo/Redo auf kanonischem Modell, Entfernen des Remount-Workarounds und Migrations-/Kompatibilitätstests. Der Adapter (`formCanvasAdapter.ts`) und die Feldtyp-Metadaten (`formBuilderAdapter.ts`, `element-kinds`) reduzieren den Aufwand deutlich, weil die kanonische Abbildung schon existiert.

**Risiko:** Mittel. Hauptrisiko sind Funktionslücken gegenüber dem Fork (seltene Feldtypen, Custom-Elemente, eingebettete Form-Sections) und der Übergangszeitraum mit zwei Canvas-Implementierungen. Dafür entfällt die Fork-Pflege, Modul-Globalität und Mutationsklasse strukturell; Undo/Redo wird deterministisch testbar. Die Playwright-Suite fängt sichtbare Regressionen ab, deckt aber nicht jeden Fork-Sonderfall ab.

**Migrationsweg:** Feature-Flag pro Formular (`designerCanvas: 'fork' | 'native'`), zunächst auf ausgewählten Testformularen aktiviert. Beide Pfade schreiben über `canvasToCanonical` in dasselbe kanonische Modell und speichern über den bestehenden Save-Coordinator (`formSaveCoordinator.ts`). Adapter-Roundtrip-Tests (`formCanvasAdapter.test.ts`: `canonicalToCanvas` → `canvasToCanonical` erhält IDs, Labels, Optionen) werden für alle unterstützten Feldtypen erweitert und laufen vor jeder Aktivierung. Die Playwright-Designer-Suite (`apps/e2e/tests/designer-*.spec.ts`) läuft gegen beide Flag-Stände als Regressionsnetz; Umstieg Formular für Formular, Rückfall per Flag auf den Fork bis zur vollständigen Ablösung.

**Was bleibt:** Kanonisches Modell und `formCanvasAdapter` als Serialisierungsgrenze, `designerHistory` (auf kanonische Snapshots umgestellt), Save-Coordinator, Inspector-Komponenten, `DesignerShell` mit `react-dnd`, sowie die Playwright-Designer-Suite. Der Fork bleibt während der Migration als Rückfallpfad installiert und kann danach entfernt werden.

## Empfehlung

**Option 2 – eigene Canvas auf dem kanonischen Modell**, mittelfristig umgesetzt, **erst nach Freigabe durch den Operator als separates Aufgabenpaket**.

Begründung:
- Die drei Undo/Redo-Runden (#210, #225, #312) zeigen, dass Nachbesserungen am Fork die Ursache (globaler Store `store.js:4-8`/`:121-124`, In-place-Mutation `preview.jsx:73-88` und `form-elements-edit.jsx:41-42`) nicht beseitigen, sondern Workarounds wie den Canvas-Remount (`FormBuilder.tsx:974-980, 1668-1694`) erzeugen.
- Die kanonische Quelle der Wahrheit und die Adapter-Brücke (`formCanvasAdapter.ts:67-77`) existieren bereits; `react-dnd` und ein Referenz-Canvas (`CompositionBuilderCanvas.tsx`) sind in der App vorhanden. Der Zusatzaufwand gegenüber Option 1 ist überschaubar, beseitigt aber die Fehlerklasse strukturell und macht den Designer unabhängig von einem ungepflegten Fork.
- Der Migrationsweg ist inkrementell und risikominimiert: Feature-Flag pro Formular, Adapter-Roundtrip-Tests und die Playwright-Designer-Suite als Regressionsnetz erlauben einen formularweisen Umstieg mit Rückfalloption.

**Nächster Schritt (nicht Teil dieser ADR):** Operator-Entscheidung einholen; bei Zustimmung separates Aufgabenpaket für Option 2 mit Flag, Adapter-Tests und Designer-Suite als Abnahmekriterien. Bis dahin bleibt der bestehende Fork-Pfad unverändert.
