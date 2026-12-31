import { t } from 'core';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { bundleFileName, type FormBundle } from '../integration/formBundle';
import { HubSubmission } from '../components/HubSubmission';
import { BundleContentsList } from '../components/FormBundleViews';
import { GitBranch, Package, Tag } from 'lucide-react';
import './studio.css';

function downloadJson(data: any, filename: string) {
  if (!data) return;
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

function ExportCard({ url, title, filename, backup = false }: {
  url: string; title: string; filename: string; backup?: boolean;
}) {
  const [data, setData] = useState<unknown>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(url, { signal: controller.signal });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.error) {
        throw new Error(body?.error || body?.message || t('Export fehlgeschlagen (HTTP {status})', { status: response.status }));
      }
      if (!controller.signal.aborted) setData(body);
    }
    void load().catch(reason => {
      if (!controller.signal.aborted) setError(reason.message || t('Export fehlgeschlagen.'));
    });
    return () => controller.abort();
  }, [url]);
  return <section className="card">
    <h3>{title}</h3>
    {backup && <p>{t('Enthält Layout, Plugin-Konfiguration, Skripte und Einstellungen für den Import in eine andere Umgebung.')}</p>}
    <button className="btn btn-secondary" disabled={!data} onClick={() => downloadJson(data, filename)}>
      {backup ? t('Sicherung herunterladen') : t('Herunterladen')}
    </button>
    {error ? <p role="alert" className="studio-error">{error}</p> : data
      ? <details><summary>{t('JSON-Vorschau')}</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
      : <p role="status">{t('Wird geladen …')}</p>}
  </section>;
}

export default function FormExport() {
  const { id } = useParams();
  return <FormExports key={id} id={id!} />;
}

function FormExports({ id }: { id: string }) {
  const base = `${API_BASE_URL}/forms/${id}/export`;
  const [packages, setPackages] = useState<{ single: FormBundle; complete?: FormBundle } | null>(null);
  const [withEarlier, setWithEarlier] = useState(true);
  const [bundleError, setBundleError] = useState('');
  const [formName, setFormName] = useState<string>('Form');
  useDocumentTitle(`${formName} (Export)`);

  useEffect(() => {
    // Optionally fetch the form to get its name
    fetch(`${API_BASE_URL}/forms/${id}`)
      .then(res => res.json())
      .then(data => setFormName(data.name || 'Form'))
      .catch(() => {});

    setPackages(null);
    setBundleError('');
    const load = async (query = '') => {
      const res = await fetch(`${API_BASE_URL}/forms/${id}/export/bundle${query}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.manifest?.items) throw new Error(data?.error || t('Paket-Export fehlgeschlagen (Status {status})', { status: res.status }));
      return data as FormBundle;
    };
    // The Hub takes one version only, so a package with earlier ones is needed without them as well.
    load('?earlierVersions=true')
      .then(async complete => setPackages(complete.bundleVersion === '2.1' ? { complete, single: await load() } : { single: complete }))
      .catch(err => setBundleError(err.message));

  }, [id]);
  const bundle = packages && (withEarlier && packages.complete || packages.single);
  const earlier = packages?.complete?.content?.forms?.filter(form => form.earlier && form.lineageId === packages.single.manifest.source.lineageId).length;

  return (
    <div className="export-page">
      <h1>{t('Formular exportieren')}</h1>

      <div className="studio-page" style={{ margin: '0 0 2rem', maxWidth: 'none' }}>
        <section className="studio-panel" aria-label={t('Komplett-Paket')}>
          <div className="studio-panel-head">
            <div>
              <h2>{t('Komplett-Paket')}</h2>
              <small>
                {t('Formular mit allen Unterformularen, Scripts, openEHR-Templates, Widgets samt AQL Stored Queries und eigenen Terminologien. Externe Terminologien (ICD-10-GM, SNOMED CT, LOINC …) werden nur referenziert und lassen sich im Zielsystem unter „Terminologien“ nachreichen.')}
              </small>
            </div>
            <div className="studio-actions">
              <button
                className="btn"
                onClick={() => bundle && downloadJson(bundle, bundleFileName(bundle.manifest.name, bundle.manifest.version))}
                disabled={!bundle}
              >
                <Package size={16} /> {t('Komplett-Paket herunterladen')}
              </button>
            </div>
          </div>
          <div className="studio-panel-body" style={{ display: 'flex', flexDirection: 'column', gap: '.9rem' }}>
            {bundleError && <div className="studio-error" role="alert">{bundleError}</div>}
            {!bundle && !bundleError && <div className="studio-empty">{t('Paket wird zusammengestellt …')}</div>}
            {packages && bundle && (
              <>
                {packages.complete && (
                  <label style={{ display: 'flex', gap: '.55rem', alignItems: 'flex-start' }}>
                    <input type="checkbox" checked={withEarlier} onChange={event => setWithEarlier(event.target.checked)} style={{ marginTop: '.2rem' }} />
                    <span>
                      {t('Frühere Versionen mitnehmen ({count})', { count: earlier! })}
                      <span className="studio-muted" style={{ display: 'block', fontSize: '.78rem' }}>
                        {t('Damit lassen sich Formulare lesen, die mit einer früheren Version ausgefüllt wurden. Ältere onEHR-Versionen und der Hub nehmen nur Pakete ohne frühere Versionen an.')}
                      </span>
                    </span>
                  </label>
                )}
                <HubSubmission key={packages.single.manifest.bundleId} bundle={packages.single} download={downloadJson} />
                <div className="studio-kpis">
                  <div className="studio-kpi"><div className="studio-kpi-icon"><Package size={18} /></div><div><strong>{bundle.manifest.items.length}</strong><span>{t('Bestandteile')}</span></div></div>
                  <div className="studio-kpi"><div className="studio-kpi-icon is-blue"><GitBranch size={18} /></div><div><strong>{bundle.manifest.dependencies.length}</strong><span>{t('Abhängigkeiten')}</span></div></div>
                  <div className="studio-kpi"><div className="studio-kpi-icon is-green"><Tag size={18} /></div><div><strong>{bundle.manifest.version}</strong><span>Version</span></div></div>
                </div>
                {bundle.warnings.length > 0 && (
                  <ul className="bundle-warnings">
                    {bundle.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                )}
                <BundleContentsList items={bundle.manifest.items} />
                <div className="studio-muted" style={{ fontSize: '.78rem' }}>
                  {t('Import über „Importieren“ auf der Seite „Formulare“ – vor dem Import wird eine Vorschau angezeigt.')}
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      <div className="export-options">
        <ExportCard url={base + '/full'} title={t('Formularsicherung (1:1)')} filename={formName + '_FullExport.json'} backup />
        <ExportCard url={base + '/cambio'} title="CambioForm.v1.1 JSON" filename={formName + '_CambioForm.json'} />
        <ExportCard url={base + '/mappings'} title="openEHR Mapping JSON" filename={formName + '_openEHR_Mappings.json'} />
      </div>
    </div>
  );
}
