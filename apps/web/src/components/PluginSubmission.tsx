import { useState, type FormEvent } from 'react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { hubConfig } from '../integration/hub';
import { saveFile, type PluginPackage } from '../integration/plugins';
import '../pages/hub.css';

/** Prepares the file for the hub on GitHub, like HubSubmission does for forms. Uploads nothing. */
export function PluginSubmission({ plugin }: { plugin: PluginPackage }) {
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setLink(''); setMessage(''); setBusy(true);
    try {
      const metadata = Object.fromEntries(['author', 'license', 'language'].map((key) => [key, String(data.get(key) || '').trim()]));
      if (Object.values(metadata).some((value) => !value)) throw Error('Bitte alle Angaben ausfüllen.');
      const response = await fetch(`${API_BASE_URL}/plugins/packages/${encodeURIComponent(plugin.packageName)}/source`, { credentials: 'include' });
      const source = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(source.error || 'Der Quelltext konnte nicht gelesen werden.');
      saveFile(JSON.stringify({ metadata, plugin: source }), `${plugin.packageName}-${plugin.version}.json`);
      setMessage('Einreichung heruntergeladen. Die Datei wurde nicht hochgeladen.');
      const config = await hubConfig().catch(() => undefined);
      if (config?.submissionRepository) setLink('https://github.com/' + config.submissionRepository + '/upload/main/submissions');
      else setMessage('Einreichung heruntergeladen. Unter „Einstellungen“ ist noch kein GitHub-Ziel für Einreichungen eingetragen.');
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : 'Vorbereiten fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  return <details className="hub-submit">
    <summary>Für den Hub vorbereiten</summary>
    <form onSubmit={prepare}>
      <div className="hub-fields">
        <label>Autor oder Organisation<input name="author" required maxLength={150}/></label>
        <label>Lizenz<input name="license" required maxLength={120}/></label>
        <label>Sprache<input name="language" required defaultValue="DE" maxLength={32}/></label>
      </div>
      <small>Die Datei enthält den Quelltext des Plugins. Name, Version, Beschreibung und Rechte stammen aus seiner package.json.</small>
      <label className="hub-check"><input type="checkbox" required/> Ich habe den Quelltext auf Zugangsdaten, interne Adressen, Patientendaten und Weitergaberechte geprüft.</label>
      <div className="studio-actions"><button className="btn btn-secondary" disabled={busy}>Einreichung herunterladen</button></div>
      {message && <div role="status">{message}</div>}
      {link && <a href={link} target="_blank" rel="noopener noreferrer">Datei auf GitHub einreichen ↗</a>}
    </form>
  </details>;
}
