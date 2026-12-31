import { t } from 'core';
import { useState, type FormEvent } from 'react';
import { pluginHubConfig, pluginSource, saveFile, submitPlugin, type Entry, type PluginFile, type PluginPackage } from '../integration/plugins';
import '../pages/hub.css';

const PNG = 'data:image/png;base64,';
function readPicture(file: File) {
  if (file.type !== 'image/png' || file.size > 2 * 1024 ** 2) throw Error(t('Bitte nur PNG-Dateien bis 2 MB auswählen.'));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(PNG.length));
    reader.onerror = () => reject(new Error(t('Screenshot konnte nicht gelesen werden.')));
    reader.readAsDataURL(file);
  });
}

/** Submits to the hub of this server or prepares the file for one on GitHub, like HubSubmission does for forms. */
export function PluginSubmission({ plugin, entries, onSubmitted }: { plugin: PluginPackage; entries: Entry[]; onSubmitted: () => void }) {
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const alone = (plugin.requires || []).map((need) => entries.find((entry) => entry.id === need.plugin)).filter((entry) => entry && !entry.hub).map((entry) => entry!.name);
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitLocal = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'download';
    const data = new FormData(event.currentTarget);
    const pictures = Array.from((event.currentTarget.elements.namedItem('screenshots') as HTMLInputElement).files || []);
    setLink(''); setMessage(''); setBusy(true);
    try {
      const metadata = Object.fromEntries(['author', 'license', 'language'].map((key) => [key, String(data.get(key) || '').trim()]));
      if (Object.values(metadata).some((value) => !value)) throw Error(t('Bitte alle Angaben ausfüllen.'));
      if (pictures.length > 4) throw Error(t('Höchstens vier Screenshots.'));
      const screenshots = pictures.length ? await Promise.all(pictures.map(readPicture)) : undefined;
      if (submitLocal) {
        await submitPlugin({ metadata, packageName: plugin.packageName, screenshots });
        onSubmitted();
        return;
      }
      const source = await pluginSource(plugin.packageName);
      if (screenshots) source.files = [...source.files.filter((file: PluginFile) => !file.path.startsWith('screenshots/')),
        ...screenshots.map((content, index) => ({ path: `screenshots/${index + 1}.png`, content, encoding: 'base64' }))];
      saveFile(JSON.stringify({ metadata, plugin: source }), `${plugin.packageName}-${plugin.version}-einreichung.json`);
      setMessage(t('Einreichung heruntergeladen. Die Datei wurde nicht hochgeladen.'));
      const config = await pluginHubConfig().catch(() => undefined);
      if (config?.submissionRepository) setLink('https://github.com/' + config.submissionRepository + '/upload/main/submissions');
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : t('Vorbereiten fehlgeschlagen.')); }
    finally { setBusy(false); }
  }
  return <details className="hub-submit">
    <summary>{t('Für den Hub vorbereiten')}</summary>
    <form onSubmit={prepare}>
      <div className="hub-fields">
        <label>{t('Autor oder Organisation')}<input name="author" required maxLength={150} defaultValue={plugin.author}/></label>
        <label>{t('Lizenz')}<input name="license" required maxLength={120} defaultValue={plugin.license}/></label>
        <label>{t('Sprache')}<input name="language" required defaultValue="DE" maxLength={32}/></label>
        <label>{t('Screenshots (optional, bis zu 4 PNG, je 2 MB)')}<input name="screenshots" type="file" accept="image/png" multiple/></label>
      </div>
      <small>{t('Die Datei enthält den Quelltext des Plugins. Name, Version, Beschreibung und Rechte stammen aus seiner package.json. Ohne Auswahl gehen die mitgelieferten Screenshots mit.')}</small>
      {alone.length > 0 && <small>{t('Braucht außerdem:')} {alone.join(', ')}{t('. Das steht noch nicht im Hub und wird getrennt eingereicht.')}</small>}
      <label className="hub-check"><input type="checkbox" required/> {t('Ich habe Quelltext und Screenshots auf Zugangsdaten, interne Adressen, Patientendaten und Weitergaberechte geprüft.')}</label>
      <div className="studio-actions">
        <button className="btn" value="local" disabled={busy}>{t('Im lokalen Hub einreichen')}</button>
        <button className="btn btn-secondary" value="download" disabled={busy}>{t('Einreichung herunterladen')}</button>
      </div>
      {message && <div role="status">{message}</div>}
      {link && <a href={link} target="_blank" rel="noopener noreferrer">{t('Datei auf GitHub einreichen ↗')}</a>}
    </form>
  </details>;
}
