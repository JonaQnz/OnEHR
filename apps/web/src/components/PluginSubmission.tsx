import { useState, type FormEvent } from 'react';
import { pluginHubConfig, pluginSource, saveFile, submitPlugin, type PluginPackage } from '../integration/plugins';
import '../pages/hub.css';

/** Submits to the hub of this server or prepares the file for one on GitHub, like HubSubmission does for forms. */
export function PluginSubmission({ plugin, onSubmitted }: { plugin: PluginPackage; onSubmitted: () => void }) {
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitLocal = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'download';
    const data = new FormData(event.currentTarget);
    setLink(''); setMessage(''); setBusy(true);
    try {
      const metadata = Object.fromEntries(['author', 'license', 'language'].map((key) => [key, String(data.get(key) || '').trim()]));
      if (Object.values(metadata).some((value) => !value)) throw Error('Bitte alle Angaben ausfüllen.');
      if (submitLocal) {
        await submitPlugin({ metadata, packageName: plugin.packageName });
        onSubmitted();
        return;
      }
      saveFile(JSON.stringify({ metadata, plugin: await pluginSource(plugin.packageName) }), `${plugin.packageName}-${plugin.version}-einreichung.json`);
      setMessage('Einreichung heruntergeladen. Die Datei wurde nicht hochgeladen.');
      const config = await pluginHubConfig().catch(() => undefined);
      if (config?.submissionRepository) setLink('https://github.com/' + config.submissionRepository + '/upload/main/submissions');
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
      <div className="studio-actions">
        <button className="btn" value="local" disabled={busy}>Im lokalen Hub einreichen</button>
        <button className="btn btn-secondary" value="download" disabled={busy}>Einreichung herunterladen</button>
      </div>
      {message && <div role="status">{message}</div>}
      {link && <a href={link} target="_blank" rel="noopener noreferrer">Datei auf GitHub einreichen ↗</a>}
    </form>
  </details>;
}
