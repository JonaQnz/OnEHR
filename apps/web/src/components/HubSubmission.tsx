import { useState, type FormEvent } from 'react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { hubConfig } from '../integration/hub';
import type { FormBundle } from '../integration/formBundle';
import '../pages/hub.css';

function readScreenshot(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Screenshot konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function HubSubmission({ bundle, download, onSubmitted }: {
  bundle: FormBundle; download?: (data: unknown, filename: string) => void; onSubmitted?: () => void;
}) {
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const { manifest } = bundle;
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitLocal = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'local';
    const data = new FormData(event.currentTarget);
    setLink(''); setMessage(''); setBusy(true);
    try {
      const file = data.get('screenshot') as File;
      if (file?.size && (file.type !== 'image/png' || file.size > 2 * 1024 ** 2))
        throw Error('Bitte eine PNG-Datei bis 2 MB auswählen.');
      const screenshot = file?.size ? await readScreenshot(file) : undefined;
      const metadata = Object.fromEntries(['packageId','author','license','language','category','description']
        .map(k => [k, String(data.get(k) || '').trim()]));
      if (Object.values(metadata).some(v => !v)) throw Error('Bitte alle Angaben ausfüllen.');
      if ((!submitLocal && !/^\d+\.\d+\.\d+$/.test(manifest.version)) || !manifest.source.lineageId)
        throw Error('Für den Hub werden eine Formularlinie und eine Version wie 1.0.0 benötigt.');
      const submission = { metadata, screenshot, bundle: { ...bundle, manifest: {
        ...manifest, source: { ...manifest.source, instance: 'OnEHR Hub' },
      } } };
      const json = JSON.stringify(submission);
      if (/"(?:password|accessToken|apiKey|clientSecret|authorization)"\s*:\s*"[^"]+"/i.test(json))
        throw Error('Mögliche Zugangsdaten entdeckt. Bitte vor dem Teilen entfernen.');
      if (submitLocal || !download) {
        const response = await fetch(API_BASE_URL + '/hub', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ metadata, screenshot, formId:manifest.source.formId, items:manifest.items }),
        });
        if (!response.ok) throw Error((await response.json().catch(()=>({}))).error || 'Einreichung fehlgeschlagen.');
        onSubmitted?.();
        setMessage('Im lokalen Hub eingereicht. Den Status findest du unter „Einreichungen“.');
        return;
      }
      download(submission, metadata.packageId + '-' + manifest.version + '.json');
      setMessage('Einreichung lokal heruntergeladen. Die Datei wurde nicht hochgeladen.');
      const config = await hubConfig().catch(() => undefined);
      if (config?.submissionRepository) setLink('https://github.com/' + config.submissionRepository + '/upload/main/submissions');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Export fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  return <details className="hub-submit" open={!download}>
    <summary>Für den Hub vorbereiten</summary>
    <form onSubmit={prepare}>
      <strong>{manifest.name} · v{manifest.version}</strong>
      <div className="hub-fields">
        <label>Paket-ID<input name="packageId" required maxLength={100} pattern="[a-z0-9][a-z0-9.\-]{2,99}"
          defaultValue={'form.' + manifest.source.lineageId?.toLowerCase()} /></label>
        <label>Autor oder Organisation<input name="author" required maxLength={150}/></label>
        <label>Kategorie<input name="category" required placeholder="z. B. Pflege" maxLength={60}/></label>
        <label>Sprache<input name="language" required defaultValue="DE" maxLength={32}/></label>
        <label>Lizenz<input name="license" required maxLength={120}/></label>
        <label>Screenshot (optional, PNG bis 2 MB)<input name="screenshot" type="file" accept="image/png"/></label>
      </div>
      <label>Beschreibung<textarea name="description" rows={3} required maxLength={1500} defaultValue={manifest.description}/></label>
      <small>Behalte dieselbe Paket-ID für spätere Versionen. Das Paket enthält auch Abhängigkeiten und kann Skripte enthalten. Vor einer öffentlichen Einreichung die gesamte Datei prüfen.</small>
      <label className="hub-check"><input type="checkbox" required/> Ich habe Inhalte und Screenshot auf Patientendaten, interne Adressen, Zugangsdaten und Weitergaberechte geprüft.</label>
      <div className="studio-actions">
        <button className="btn" value="local" disabled={busy}>Im lokalen Hub einreichen</button>
        {download && <button className="btn btn-secondary" value="download" disabled={busy}>Einreichung herunterladen</button>}
      </div>
      {message && <div role="status">{message}</div>}
      {link && <a href={link} target="_blank" rel="noopener noreferrer">Datei auf GitHub einreichen ↗</a>}
    </form>
  </details>;
}
