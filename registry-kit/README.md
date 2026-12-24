# OnEHR Hub – eigener Katalog

Dieser Ordner ist die Vorlage für ein separates Repository. Die Anwendung funktioniert auch ohne GitHub. Ein Katalog enthält nur freigegebene Pakete. Er ist kein geschützter Ablageort für klinische Daten.

## Lokal ausprobieren

1. Im Formular-Export „Für den Hub vorbereiten“ öffnen. Eine stabile Paket-ID, Autor, Kategorie, Sprache, Lizenz und Beschreibung angeben. Optional ein anonymisiertes PNG ergänzen.
2. Die heruntergeladene JSON-Datei nach `submissions/` kopieren. Pro Version eine eigene Datei behalten. Die Versionsnummer stammt aus dem Formular.
3. Im Verzeichnis dieser Vorlage mit Node 22 `node build.mjs` ausführen. Für einen sauberen Neubau ein leeres Ausgabeverzeichnis verwenden. Nur den Inhalt von `dist/` über einen statischen Server bereitstellen. Für externe Quellen HTTPS und CORS für die OnEHR-Webadresse aktivieren. Alternativ die Ausgabe unter der eigenen Webadresse bereitstellen.
4. In der Webanwendung die statische Datei `/hub.json` konfigurieren (im Quellprojekt `apps/web/public/hub.json`). Eine leere Quellenliste lässt das mitgelieferte Beispiel verfügbar.

```json
{
  "sources": [
    { "name": "Klinik", "url": "/katalog/registry.json" },
    { "name": "Community", "url": "https://OWNER.github.io/REPO/registry.json" }
  ],
  "submissionRepository": "OWNER/REPO"
}
```

Eindeutige Quellennamen vergeben. Nur selbst kontrollierte bzw. vertrauenswürdige Quellen eintragen. Downloads verwenden keine Cookies oder Tokens. Für geschützte Kataloge ist ein eigener, kontrollierter Zugang nötig. Die Paketprüfsumme schützt vor Abweichungen vom Katalog. Sie belegt keine Identität des Herausgebers.

## Plugins

Für Plugins ist ein eigenes Repository aus derselben Vorlage vorgesehen, getrennt von den Formularen. Der lokale Plugin-Hub braucht keines. Die Datei für `submissions/` bereitet onEHR unter **Plugins → Details → Für den Hub vorbereiten** vor. Der Katalog führt sie getrennt unter `plugins`.

Plugins sind Servercode mit vollem Zugriff. Der Test führt sie nicht aus und erkennt keinen schädlichen Code. Vor der Freigabe den ganzen Quelltext und die Abhängigkeiten lesen und bei neuen Versionen mit der alten vergleichen. onEHR installiert Plugins nicht direkt aus diesem Katalog, sondern erst nach einer Freigabe im lokalen Hub des jeweiligen Servers.

## GitHub optional einrichten

Den Inhalt der Vorlage einschließlich `.github` in ein separates Repository mit Standardbranch `main` übernehmen. Vor dem ersten Upload die Sichtbarkeit von Repository und Pages prüfen. Bei öffentlichen Pull Requests ist die Datei bereits vor der Freigabe öffentlich!

- Unter Settings → Pages „GitHub Actions“ wählen. Veröffentlichungen auf main begrenzen.
- main gegen direkte Änderungen schützen, den Check `validate` und die Freigabe durch den zuständigen Maintainer verlangen. Für persönliche Freigaben CODEOWNERS mit dem eigenen GitHub-Namen konfigurieren und Reviews durch Code Owners erzwingen. Keine unkontrollierten Änderungen an Workflow und Prüfer übernehmen.
- Einreichungen über Upload in `submissions/` und Pull Request, bei fehlendem Schreibrecht über einen Fork. GitHub-Webuploads sind auf 25 MiB pro Datei begrenzt. Größere Einreichungen über Git übertragen.
- Vor der Freigabe Herkunft, klinische Eignung, Rechte, Screenshots, Skripte, AQL, URLs und mögliche sensible Daten manuell kontrollieren. Neue Versionen mit der alten Version vergleichen. Der automatische Test prüft Struktur, Referenzen, Prüfsummen und einige offensichtliche Zugangsdatenfelder. Er ist keine Datenschutz- oder klinische Prüfung.
- Nach dem Merge erzeugt der Workflow einen statischen Katalog mit der jeweils höchsten numerischen Version und inhaltsadressierten Paketdateien. Es werden keine Formulare in einer OnEHR-Instanz veröffentlicht.

Die Installationsanzeige nutzt Formularlinie, Quellversion und Prüfsumme des Wurzelformulars. Sie prüft keine lokalen Anpassungen an Unterformularen. Vor jedem Import zeigt die API die tatsächlich betroffenen Abhängigkeiten und Konflikte.
