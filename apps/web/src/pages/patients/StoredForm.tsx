import { t } from 'core';
import { useEffect, useState } from 'react';
import { API_BASE_URL } from '../../integration/apiBaseUrl';

/** A filled-in form as EHRbase holds it (see the API's formInstanceIndexService). */
export interface StoredFormInstance {
  /** Also that of the session it was filled in with, where this installation has it. */
  id: string;
  formId: string;
  formVersion: string;
  formName: string;
  checksum: string;
  savedAt: string;
  author: { name: string };
  /** Saved by the person who is signed in, here or on another installation. */
  own: boolean;
  parts: { blockId: string; sequence: number; formId: string; formVersion: string; document?: { versionUid: string }; outcome: string }[];
}
export interface StoredForms {
  instances: StoredFormInstance[];
  /** False if EHRbase could not be asked: these are the forms known from before. */
  current: boolean;
  unreadable: number;
}

/** The fields of a form version that tell which stored forms it belongs to. */
export interface FormVersion { name: string; version: string; status: string; form_uid?: string | null; content_checksum?: string | null }

/** The versions of a form this installation has, the exact one marked. Drafts do not count. */
export function versionsHere<T extends FormVersion>(forms: T[], stored: { formId: string; formVersion: string; checksum?: string }) {
  const versions = forms.filter((form) => form.form_uid === stored.formId && ['published', 'archived'].includes(form.status));
  const exact = versions.find((form) => (stored.checksum ? form.content_checksum === stored.checksum : form.version === stored.formVersion));
  return { versions, exact };
}

type DocumentState = 'available' | 'newer' | 'withdrawn' | 'missing' | 'unreachable';
const STATES: Record<DocumentState, string> = {
  available: t('In EHRbase vorhanden'),
  newer: t('Inzwischen geändert'),
  withdrawn: t('Zurückgezogen'),
  missing: t('In EHRbase nicht gefunden'),
  unreachable: t('EHRbase nicht erreichbar'),
};

/** What a stored form consists of and what became of its documents. It cannot be opened here yet. */
export default function StoredForm({ patientId, form, forms }: { patientId: string; form: StoredFormInstance; forms: FormVersion[] }) {
  const [states, setStates] = useState<Map<string, DocumentState>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setStates(undefined); setFailed(false);
    fetch(`${API_BASE_URL}/patients/${encodeURIComponent(patientId)}/form-instances/${encodeURIComponent(form.id)}/documents`, { credentials: 'include', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const { documents } = await response.json() as { documents: { versionUid: string; state: DocumentState }[] };
        if (!controller.signal.aborted) setStates(new Map(documents.map((document) => [document.versionUid, document.state])));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [patientId, form]);

  const { versions, exact } = versionsHere(forms, form);
  const parts = [...form.parts].sort((a, b) => a.sequence - b.sequence);
  const title = (part: StoredFormInstance['parts'][number]) => {
    const here = versionsHere(forms, part);
    const name = (here.exact ?? here.versions[0])?.name;
    // EHRbase does not hold the name of a section, so without its form only the position tells them apart.
    if (!name) return `${t('Formularteil')} ${parts.indexOf(part) + 1}`;
    const same = parts.filter((other) => other.blockId === part.blockId);
    return name + (same.length > 1 ? ` #${same.indexOf(part) + 1}` : '');
  };
  const state = (part: StoredFormInstance['parts'][number]) => {
    if (!part.document) return t('Ausgelassen');
    if (failed) return t('Stand nicht verfügbar');
    if (!states) return t('Wird geprüft …');
    return STATES[states.get(part.document.versionUid) ?? 'unreachable'];
  };
  return (
    <>
      <p style={{ color: 'var(--text-muted)', fontSize: '.82rem', margin: 0 }}>
        {t('Dieses Formular liegt in EHRbase. Öffnen lässt es sich in dieser Installation noch nicht.')}{' '}
        {!exact && (versions.length
          ? t('Hier gibt es das Formular nur in einer anderen Version als {version}.', { version: form.formVersion })
          : t('Das Formular selbst fehlt hier. Es lässt sich über sein Paket importieren.'))}
      </p>
      {parts.length > 0 && (
        <ul className="document-parts" aria-label={t('Formularteile')}>
          {parts.map((part) => (
            <li key={`${part.blockId}:${part.sequence}`}>
              <strong>{title(part)}</strong>
              <span>{state(part)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
