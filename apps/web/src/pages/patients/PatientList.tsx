import { t } from 'core';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, Plus, UserRound, Settings, RefreshCw, UserCheck, UserX, FileEdit } from 'lucide-react';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { API_BASE_URL } from '../../integration/apiBaseUrl';

const API = API_BASE_URL;

type PublishedForm = { id: string; parent_id?: string | null; name: string; version: string; kind: 'composition' | 'form' };
/** "Patientenstammdaten" of the first installations; used there until somebody chooses a form. */
const LEGACY_FORM_ID = 'ec58ae10-a36b-463d-86d0-c02016505912';

export default function PatientList() {
  useDocumentTitle(t('Patienten'));
  const [patients, setPatients] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const navigate = useNavigate();

  const [showSettings, setShowSettings] = useState(false);
  // The form for a new patient's master data, chosen in the settings below (id of its first
  // version, so that a new version keeps the choice). Only a form that is published on this
  // server counts: without one, a new patient's record opens instead of a dead link.
  const [chosenForm, setChosenForm] = useState(() => localStorage.getItem('defaultPatientFormId') ?? LEGACY_FORM_ID);
  const [published, setPublished] = useState<PublishedForm[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch(`${API}/forms?status=published&summary=true`)
      .then(res => (res.ok ? res.json() : []))
      .then(data => { if (!cancelled && Array.isArray(data)) setPublished(data); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const masterForm = published.find(form => (form.parent_id || form.id) === chosenForm || form.id === chosenForm);
  const chooseForm = (id: string) => {
    setChosenForm(id);
    localStorage.setItem('defaultPatientFormId', id);
  };

  // A composition only renders under /compositions/:id, a single building block only under /live/:parentId.
  const masterFormUrl = (form: PublishedForm, patientIdValue: string, returnUrl: string, extra?: { patientNamespace?: string; ehrId?: string }) => {
    const params = new URLSearchParams({ patientId: patientIdValue, returnUrl });
    if (extra?.patientNamespace) params.set('patientNamespace', extra.patientNamespace);
    if (extra?.ehrId) params.set('ehrId', extra.ehrId);
    return `${form.kind === 'composition' ? `/compositions/${form.id}` : `/live/${form.parent_id || form.id}`}?${params}`;
  };
  const [patientId, setPatientId] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [gender, setGender] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  const fetchPatients = async () => {
    try {
      const res = await fetch(`${API}/patients`);
      const data: unknown = await res.json().catch(() => undefined);
      if (!res.ok) throw new Error(t('Patienten konnten nicht geladen werden.'));
      if (!Array.isArray(data)) throw new Error(t('Die API hat keine Patientenliste zurückgegeben.'));
      setPatients(data);
      setLoadError('');
    } catch (err) {
      console.error(err);
      setPatients([]);
      setLoadError(err instanceof Error ? err.message : t('Patienten konnten nicht geladen werden.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPatients();
  }, []);

  const handleSync = async () => {
    setSyncing(true);
    setSyncMessage('');
    try {
      const res = await fetch(`${API}/patients/sync`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || t('Synchronisation fehlgeschlagen.'));
      setSyncMessage(data.synchronized === 1 ? t('1 EHR von EHRbase abgeglichen.') : t('{count} EHRs von EHRbase abgeglichen.', { count: data.synchronized ?? 0 }));
      await fetchPatients();
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : t('Synchronisation fehlgeschlagen.'));
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateBusy(true);
    setCreateError('');
    try {
      const res = await fetch(`${API}/patients`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ patientId, firstName, lastName, birthDate, gender })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || t('Fehler beim Erstellen'));
      
      const record = `/patients/${data.patient.id}`;
      navigate(masterForm ? masterFormUrl(masterForm, data.patient.patientId, record) : record);
    } catch (err: any) {
      setCreateError(err.message);
      setCreateBusy(false);
    }
  };

  const query = searchQuery.trim().toLocaleLowerCase('de');
  const filtered = patients.filter(p => {
    const birth = p.birthDate?.slice(0, 10) || '';
    return [p.patientId, p.ehrId, [p.firstName, p.lastName].join(' '), birth, birth.split('-').reverse().join('.')]
      .some(value => value?.toLocaleLowerCase('de').includes(query));
  });

  // hasPersonArchetype reflects whether the last EHRbase sync actually
  // found an openEHR-EHR-CLUSTER.person.v1 (Person) composition for this
  // EHR - i.e. whether firstName/lastName/birthDate/gender are genuine
  // demographics or just an "Unbekannt" placeholder. Patients without one
  // need someone to document Stammdaten (or link the EHR to the right
  // person) before the record means anything.
  const withPersonData = filtered.filter(p => p.hasPersonArchetype);
  const needsAssignment = filtered.filter(p => !p.hasPersonArchetype);

  return (
    <div className="patient-list" style={{ maxWidth: '1000px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <h1 style={{ fontSize: '2rem', fontWeight: 700, margin: '0 0 0.5rem 0' }}>{t('Patienten')}</h1>
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>{t('Patientenübersicht und Akten')}</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button className="btn btn-secondary" onClick={() => setShowSettings(!showSettings)} title={t('Einstellungen')}>
            <Settings size={18} />
          </button>
          <button className="btn btn-secondary" onClick={handleSync} disabled={syncing} title={t('Alle EHR-IDs von EHRbase abgleichen')}>
            <RefreshCw size={18} /> {syncing ? t('Synchronisiere…') : t('Von EHRbase synchronisieren')}
          </button>
          <button className="btn" onClick={() => setIsCreating(true)}>
            <Plus size={18} /> {t('Patient anlegen')}
          </button>
        </div>
      </div>

      {syncMessage && (
        <div className="card" style={{ marginBottom: '1.5rem', color: 'var(--text-muted)' }}>
          {syncMessage}
        </div>
      )}

      {loadError && (
        <div className="card" style={{ marginBottom: '1.5rem', color: 'var(--danger-hover)', borderColor: '#fecaca' }}>
          {loadError}
        </div>
      )}

      {showSettings && (
        <div className="card" style={{ marginBottom: '1.5rem', padding: '1.5rem', backgroundColor: 'var(--bg-sidebar)' }}>
          <h3 style={{ marginTop: 0, marginBottom: '1rem' }}>{t('Einstellungen')}</h3>
          <div>
            <label className="form-label" htmlFor="patient-form">{t('Formular nach dem Anlegen')}</label>
            <select id="patient-form" className="form-input" value={masterForm ? masterForm.parent_id || masterForm.id : ''} onChange={e => chooseForm(e.target.value)}>
              <option value="">{t('Keines, direkt zur Akte')}</option>
              {published.map(form => <option key={form.id} value={form.parent_id || form.id}>{form.name} ({form.version}){form.kind === 'form' ? t(' · Baustein') : ''}</option>)}
            </select>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.5rem', marginBottom: 0 }}>
              {t('Öffnet sich für jeden neuen Patienten, z. B. für Stammdaten oder die Aufnahme. Gilt in diesem Browser. Auswählbar sind veröffentlichte Formulare.')}
            </p>
          </div>
        </div>
      )}

      <div className="card" style={{ display: 'flex', gap: '1rem', padding: '1rem 1.5rem', marginBottom: '1.5rem', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={18} style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input 
            type="search"
            aria-label={t('Patienten durchsuchen')}
            placeholder={t('Name, ID, Geburtsdatum oder EHR-ID')}
            className="form-input" 
            style={{ paddingLeft: '2.5rem' }}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {isCreating && (
        <div className="card" style={{ marginBottom: '1.5rem', padding: '1.5rem', border: '1px solid var(--primary)' }}>
          <h3 style={{ marginTop: 0, marginBottom: '1rem' }}>{t('Neuen Patienten anlegen')}</h3>
          {createError && <div role="alert" style={{ color: '#b91c1c', marginBottom: '1rem' }}>{createError}</div>}
          <form onSubmit={handleCreateSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))', gap: '1rem' }}>
              <div>
                <label className="form-label" htmlFor="patient-first-name">{t('Vorname *')}</label>
                <input id="patient-first-name" required className="form-input" value={firstName} onChange={e => setFirstName(e.target.value)} />
              </div>
              <div>
                <label className="form-label" htmlFor="patient-last-name">{t('Nachname *')}</label>
                <input id="patient-last-name" required className="form-input" value={lastName} onChange={e => setLastName(e.target.value)} />
              </div>
              <div>
                <label className="form-label" htmlFor="patient-id">{t('Patienten-ID *')}</label>
                <input id="patient-id" required className="form-input" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder={t('z. B. {example}', { example: 'PAT-1234' })} />
              </div>
              <div>
                <label className="form-label" htmlFor="patient-birth-date">{t('Geburtsdatum')}</label>
                <input id="patient-birth-date" type="date" className="form-input" value={birthDate} onChange={e => setBirthDate(e.target.value)} />
              </div>
              <div>
                <label className="form-label" htmlFor="patient-gender">{t('Administratives Geschlecht')}</label>
                <select id="patient-gender" className="form-input" value={gender} onChange={e => setGender(e.target.value)}>
                  <option value="">{t('Auswählen...')}</option>
                  <option value="male">{t('Männlich')}</option>
                  <option value="female">{t('Weiblich')}</option>
                  <option value="diverse">{t('Divers')}</option>
                  <option value="unknown">{t('Unbekannt')}</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '1rem', marginTop: '0.5rem' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setIsCreating(false)} disabled={createBusy}>{t('Abbrechen')}</button>
              <button type="submit" className="btn" disabled={createBusy}>{createBusy ? t('Speichere …') : masterForm ? t('Speichern & „{name}“ öffnen', { name: masterForm.name }) : t('Speichern')}</button>
            </div>
          </form>
        </div>
      )}

      {loading ? (
        <div className="card" style={{ padding: '2rem', textAlign: 'center' }}>{t('Patienten werden geladen …')}</div>
      ) : filtered.length === 0 ? (
        <div className="card" style={{ padding: '4rem 2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
          <UserRound size={48} style={{ opacity: 0.5, marginBottom: '1rem', margin: '0 auto' }} />
          {t('Keine Patienten gefunden.')}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <section>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem', color: 'var(--text-main)' }}>
              <UserCheck size={18} color="#15803d" />
              <strong>{t('Mit Stammdaten')}</strong>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>({withPersonData.length}{t(') · Person-Archetyp auf EHRbase gefunden')}</span>
            </div>
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              {withPersonData.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.9rem' }}>{t('Keine Patienten mit erfassten Stammdaten.')}</div>
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {withPersonData.map(p => <PatientRow key={p.id} p={p} />)}
                </ul>
              )}
            </div>
          </section>

          <section>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem', color: 'var(--text-main)' }}>
              <UserX size={18} color="#a16207" />
              <strong>{t('Ohne Stammdaten – Zuordnung erforderlich')}</strong>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>({needsAssignment.length}{t(') · EHR auf EHRbase vorhanden, aber (noch) kein Person-Archetyp')}</span>
            </div>
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              {needsAssignment.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.9rem' }}>{t('Alle EHRs haben zugeordnete Stammdaten.')}</div>
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {needsAssignment.map(p => (
                    <PatientRow key={p.id} p={p}>
                      {masterForm && <Link
                        to={masterFormUrl(masterForm, p.patientId, `/patients/${p.id}`, { patientNamespace: p.patientNamespace, ehrId: p.ehrId })}
                        onClick={(e) => e.stopPropagation()}
                        className="btn btn-secondary"
                        style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem', whiteSpace: 'nowrap' }}
                      >
                        <FileEdit size={14} /> {masterForm.name}
                      </Link>}
                    </PatientRow>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function PatientRow({ p, children }: { p: any; children?: React.ReactNode }) {
  return (
    <li style={{ borderBottom: '1px solid var(--border)', transition: 'background-color 0.2s' }}
        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(0,0,0,0.02)'}
        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}>
      <Link to={`/patients/${p.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', padding: '1.25rem 1.5rem', textDecoration: 'none', color: 'inherit' }}>
        <div>
          <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginBottom: '0.25rem', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: '1.1rem', color: 'var(--text-main)' }}>{p.firstName} {p.lastName}</strong>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>{p.birthDate ? new Date(p.birthDate).toLocaleDateString() : ''}</span>
            <span className="badge badge-published" style={{ background: '#f1f5f9', color: '#475569', borderColor: '#cbd5e1' }}>{p.patientId}</span>
            {p.origin === 'imported' ? (
              <span className="badge" style={{ background: '#fffbeb', color: '#a16207', borderColor: '#fde68a' }} title={t('Auf EHRbase gefunden, noch kein Formular in OnEHR erfasst')}>{t('Importiert')}</span>
            ) : (
              <span className="badge" style={{ background: '#f0fdf4', color: '#15803d', borderColor: '#bbf7d0' }} title={t('In OnEHR angelegt oder dokumentiert')}>{t('Lokal erfasst')}</span>
            )}
          </div>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', display: 'flex', gap: '1.5rem' }}>
            <span>EHR: <span style={{ fontFamily: 'monospace' }}>{p.ehrId ? p.ehrId.slice(0, 8) + '…' : '–'}</span></span>
            <span>{t('Registriert:')} {new Date(p.createdAt).toLocaleDateString()}</span>
          </div>
        </div>
        {children}
      </Link>
    </li>
  );
}
