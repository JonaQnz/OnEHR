import { useEffect, useMemo, useState } from 'react';
import { collectRuntimeFields, type CanonicalForm, t } from 'core';
import { API_BASE_URL } from '../integration/apiBaseUrl';

export interface FhirPatientMappingDraft {
  insuranceNumber?: string;
  insuranceType?: string;
  firstName?: string;
  lastName?: string;
  gender?: string;
  birthDate?: string;
  street?: string;
  houseNumber?: string;
  city?: string;
  postalCode?: string;
  country?: string;
}

export interface FhirConnectionDraft {
  id: string;
  fhirBaseUrl?: string;
  fhirPatientProfile?: string;
  fhirPatientFormId?: string;
  fhirPatientMapping?: FhirPatientMappingDraft;
}

interface FormSummary { id: string; parent_id?: string | null; name: string; version: string; status: string; kind?: string; }
interface StoredForm { canonical_json: CanonicalForm; }
interface FieldOption { path: string; label: string; }

const TARGETS: readonly { key: keyof FhirPatientMappingDraft; label: string; required?: boolean }[] = [
  { key: 'firstName', label: 'Patient.name.given', required: true },
  { key: 'lastName', label: 'Patient.name.family', required: true },
  { key: 'birthDate', label: 'Patient.birthDate' },
  { key: 'gender', label: 'Patient.gender' },
  { key: 'insuranceType', label: t('Versicherungsart (GKV/PKV)') },
  { key: 'insuranceNumber', label: t('Versichertennummer') },
  { key: 'street', label: t('Patient.address: Straße') },
  { key: 'houseNumber', label: t('Patient.address: Hausnummer') },
  { key: 'postalCode', label: 'Patient.address.postalCode' },
  { key: 'city', label: 'Patient.address.city' },
  { key: 'country', label: t('Patient.address.country (Standard DE)') },
];

export default function FhirPatientSettings({ connection, onChange }: {
  connection: FhirConnectionDraft;
  onChange: (key: string, value: unknown) => void;
}) {
  const [forms, setForms] = useState<FormSummary[]>([]);
  const [fields, setFields] = useState<FieldOption[]>([]);
  const [fieldError, setFieldError] = useState('');
  const mapping = connection.fhirPatientMapping || {};

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE_URL}/forms?status=published&summary=true`, { credentials: 'include' })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || t('Formulare konnten nicht geladen werden.'));
        return Array.isArray(body) ? body as FormSummary[] : [];
      })
      .then((items) => { if (active) setForms(items.filter((item) => item.kind !== 'composition')); })
      .catch((error: Error) => { if (active) setFieldError(error.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const formId = connection.fhirPatientFormId?.trim();
    setFields([]);
    if (!formId) { return () => { active = false; }; }
    setFieldError('');
    fetch(`${API_BASE_URL}/forms/parent/${encodeURIComponent(formId)}/latest-published`, { credentials: 'include' })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || t('Formularfelder konnten nicht geladen werden.'));
        return body as StoredForm;
      })
      .then((stored) => {
        if (!active) return;
        setFields(collectRuntimeFields(stored.canonical_json).map((field) => ({
          path: field.repeatableGroupId ? `${field.repeatableGroupId}[0].${field.id}` : field.id,
          label: `${field.label} · ${field.aqlPath || field.id}`,
        })));
      })
      .catch((error: Error) => { if (active) { setFields([]); setFieldError(error.message); } });
    return () => { active = false; };
  }, [connection.fhirPatientFormId]);

  const formOptions = useMemo(() => {
    const seen = new Set<string>();
    return forms.filter((form) => {
      const parentId = form.parent_id || form.id;
      if (seen.has(parentId)) return false;
      seen.add(parentId);
      return true;
    });
  }, [forms]);

  const updateMapping = (key: keyof FhirPatientMappingDraft, value: string) => {
    onChange('fhirPatientMapping', { ...mapping, [key]: value });
  };

  return <fieldset style={{ gridColumn: '1 / -1', border: '1px solid var(--border)', borderRadius: 8, padding: '1rem' }}>
    <legend style={{ padding: '0 .4rem', fontWeight: 700 }}>{t('FHIR-Dienst und Patientenanlage')}</legend>
    <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>{t('Der FHIR-Dienst verwendet dieselbe Anmeldung wie EHRbase. Ist dieses System aktiv, läuft „Patient anlegen“ ausschließlich über diese Zuordnung. Dieselbe FHIR-Adresse nutzen die FHIR-Prüfung und der Probelauf.')}</p>
    {(!connection.fhirBaseUrl || !connection.fhirPatientFormId || !mapping.firstName || !mapping.lastName) &&
      <p role="status">{t('Für die Patientenanlage fehlen noch Angaben. Benötigt werden die FHIR-URL, ein Person-Formular und die Zuordnung von Vor- und Nachname.')}</p>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '1rem' }}>
      <div style={{ gridColumn: '1 / -1' }}><label className="form-label">FHIR API</label><input className="form-input" type="url" value={connection.fhirBaseUrl || ''} onChange={(event) => onChange('fhirBaseUrl', event.target.value)} placeholder={t('https://… (onEHR ergänzt /fhir/R4)')} /></div>
      <div style={{ gridColumn: '1 / -1' }}><label className="form-label">{t('ISiK-Patientenprofil')}</label><input className="form-input" type="url" placeholder="https://gematik.de/fhir/isik/StructureDefinition/ISiKPatient" value={connection.fhirPatientProfile || ''} onChange={(event) => onChange('fhirPatientProfile', event.target.value)} /></div>
      <div style={{ gridColumn: '1 / -1' }}><label className="form-label">{t('Person-Formular')}</label><select className="form-input" value={connection.fhirPatientFormId || ''} onChange={(event) => { onChange('fhirPatientFormId', event.target.value); onChange('fhirPatientMapping', {}); }}><option value="">{t('Veröffentlichtes Formular auswählen…')}</option>{formOptions.map((form) => <option key={form.parent_id || form.id} value={form.parent_id || form.id}>{form.name} · {form.version}</option>)}</select></div>
      {TARGETS.map((target) => <div key={target.key}><label className="form-label">{target.label}{target.required ? ' *' : ''}</label><select className="form-input" value={mapping[target.key] || ''} onChange={(event) => updateMapping(target.key, event.target.value)} aria-required={target.required}><option value="">{t('Nicht zugeordnet')}</option>{fields.map((field) => <option key={`${target.key}:${field.path}`} value={field.path}>{field.label}</option>)}</select></div>)}
    </div>
    {fieldError && <p style={{ color: 'var(--danger-hover)', marginBottom: 0 }}>{fieldError}</p>}
    <p style={{ color: 'var(--text-muted)', fontSize: '.82rem', marginBottom: 0 }}>{t('Die Versicherungsart muss im Formular den Code')} <code>GKV</code> {t('oder')} <code>PKV</code> {t('liefern. Ohne Länderfeld wird')} <code>DE</code> {t('verwendet.')}</p>
  </fieldset>;
}
