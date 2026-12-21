import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { bundleFileName, type FormBundle } from '../integration/formBundle';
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

export default function FormExport() {
  const { id } = useParams();
  const [cambio, setCambio] = useState<any>(null);
  const [mappings, setMappings] = useState<any>(null);
  const [fullExport, setFullExport] = useState<any>(null);
  const [bundle, setBundle] = useState<FormBundle | null>(null);
  const [bundleError, setBundleError] = useState('');
  const [formName, setFormName] = useState<string>('Form');
  useDocumentTitle(`${formName} (Export)`);

  useEffect(() => {
    // Optionally fetch the form to get its name
    fetch(`${API_BASE_URL}/forms/${id}`)
      .then(res => res.json())
      .then(data => setFormName(data.name || 'Form'))
      .catch(() => {});

    fetch(`${API_BASE_URL}/forms/${id}/export/cambio`)
      .then(async res => {
        if (!res.ok) {
          const errText = await res.text();
          try {
            return JSON.parse(errText);
          } catch {
            return { error: errText || `Export failed with status ${res.status}` };
          }
        }
        return res.json();
      })
      .then(data => setCambio(data))
      .catch(err => setCambio({ error: err.message }));
      
    fetch(`${API_BASE_URL}/forms/${id}/export/mappings`)
      .then(async res => {
        if (!res.ok) {
          const errText = await res.text();
          try {
            return JSON.parse(errText);
          } catch {
            return { error: errText || `Export failed with status ${res.status}` };
          }
        }
        return res.json();
      })
      .then(data => setMappings(data))
      .catch(err => setMappings({ error: err.message }));

    setBundle(null);
    setBundleError('');
    fetch(`${API_BASE_URL}/forms/${id}/export/bundle`)
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Paket-Export fehlgeschlagen (Status ${res.status})`);
        return data as FormBundle;
      })
      .then(data => setBundle(data))
      .catch(err => setBundleError(err.message));

    fetch(`${API_BASE_URL}/forms/${id}/export/full`)
      .then(async res => {
        if (!res.ok) {
          const errText = await res.text();
          try {
            return JSON.parse(errText);
          } catch {
            return { error: errText || `Export failed with status ${res.status}` };
          }
        }
        return res.json();
      })
      .then(data => setFullExport(data))
      .catch(err => setFullExport({ error: err.message }));
  }, [id]);

  return (
    <div>
      <h1>Export Form</h1>

      <div className="studio-page" style={{ margin: '0 0 2rem', maxWidth: 'none' }}>
        <section className="studio-panel" aria-label="Komplett-Paket">
          <div className="studio-panel-head">
            <div>
              <h2>Komplett-Paket</h2>
              <small>
                Formular mit allen Unterformularen, Scripts, openEHR-Templates, Widgets samt AQL Stored Queries und eigenen Terminologien.
                Große Referenz-Terminologien (ICD-10-GM, SNOMED CT, LOINC …) werden nur referenziert.
              </small>
            </div>
            <div className="studio-actions">
              <button
                className="btn"
                onClick={() => bundle && downloadJson(bundle, bundleFileName(bundle.manifest.name, bundle.manifest.version))}
                disabled={!bundle}
              >
                <Package size={16} /> Komplett-Paket herunterladen
              </button>
            </div>
          </div>
          <div className="studio-panel-body" style={{ display: 'flex', flexDirection: 'column', gap: '.9rem' }}>
            {bundleError && <div className="studio-error" role="alert">{bundleError}</div>}
            {!bundle && !bundleError && <div className="studio-empty">Paket wird zusammengestellt …</div>}
            {bundle && (
              <>
                <div className="studio-kpis">
                  <div className="studio-kpi"><div className="studio-kpi-icon"><Package size={18} /></div><div><strong>{bundle.manifest.items.length}</strong><span>Bestandteile</span></div></div>
                  <div className="studio-kpi"><div className="studio-kpi-icon is-blue"><GitBranch size={18} /></div><div><strong>{bundle.manifest.dependencies.length}</strong><span>Abhängigkeiten</span></div></div>
                  <div className="studio-kpi"><div className="studio-kpi-icon is-green"><Tag size={18} /></div><div><strong>{bundle.manifest.version}</strong><span>Version</span></div></div>
                </div>
                {bundle.warnings.length > 0 && (
                  <ul className="bundle-warnings">
                    {bundle.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                )}
                <BundleContentsList items={bundle.manifest.items} />
                <div className="studio-muted" style={{ fontSize: '.78rem' }}>
                  Import über „Import Form“ auf der Seite „Formulare“ – vor dem Import wird eine Vorschau angezeigt.
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      <div style={{ display: 'flex', gap: '2rem' }}>
        <div className="card" style={{ flex: 1 }}>
          <h3 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            CambioForm.v1.1 JSON
            <button
              style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', background: '#0ea5e9', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 600 }}
              onClick={() => downloadJson(cambio, `${formName}_CambioForm.json`)}
              disabled={!cambio}
            >
              ⬇ Download
            </button>
          </h3>
          <pre style={{ background: '#f1f5f9', padding: '1rem', fontSize: '0.8rem', overflowX: 'auto', maxHeight: '600px' }}>
            {cambio ? JSON.stringify(cambio, null, 2) : 'Loading...'}
          </pre>
        </div>
        
        <div className="card" style={{ flex: 1 }}>
          <h3 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            openEHR Mapping JSON
            <button
              style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', background: '#0ea5e9', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 600 }}
              onClick={() => downloadJson(mappings, `${formName}_openEHR_Mappings.json`)}
              disabled={!mappings}
            >
              ⬇ Download
            </button>
          </h3>
          <pre style={{ background: '#f1f5f9', padding: '1rem', fontSize: '0.8rem', overflowX: 'auto', maxHeight: '600px' }}>
            {mappings ? JSON.stringify(mappings, null, 2) : 'Loading...'}
          </pre>
        </div>
      </div>
      
      <div style={{ display: 'flex', gap: '2rem', marginTop: '2rem' }}>
        <div className="card" style={{ flex: 1 }}>
          <h3 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            Full Form Export (1:1)
            <button
              style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', background: '#10b981', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 600 }}
              onClick={() => downloadJson(fullExport, `${formName}_FullExport.json`)}
              disabled={!fullExport}
            >
              ⬇ Download 1:1 Backup
            </button>
          </h3>
          <p style={{ fontSize: '0.85rem', color: '#64748b', marginBottom: '1rem' }}>
            Contains layout, plugin configuration, logic scripts, and form settings. Use this file to import the form into another environment.
          </p>
          <pre style={{ background: '#f1f5f9', padding: '1rem', fontSize: '0.8rem', overflowX: 'auto', maxHeight: '600px' }}>
            {fullExport ? JSON.stringify(fullExport, null, 2) : 'Loading...'}
          </pre>
        </div>
      </div>
    </div>
  );
}
