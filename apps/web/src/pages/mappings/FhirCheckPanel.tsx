import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, CircleHelp, Search } from 'lucide-react';
import { currentLocale, fhirResourceLabel, isConvertedFrom, type FhirArrival, t } from 'core';
import { checkInFhir, loadArrivals, messageOf, type FhirCheck } from './mappingApi';
import { Fold } from './parts';
import { SampleView } from './SampleView';

export interface CheckPatient { id: string; patientId: string; ehrId?: string | null; firstName?: string; lastName?: string }

/** People that were only imported often have their id for a name. */
function personLabel({ patientId, firstName, lastName }: CheckPatient): string {
  const name = [lastName, firstName].filter(Boolean).join(', ');
  return !name || name.includes(patientId) ? name || patientId : `${name} · ${patientId}`;
}

/** What the check says about the last document: the FHIR id of a converted document is the first part of its own id. */
function verdict(check: Extract<FhirCheck, { status: 'ok' }>): { good: boolean; text: string; resource?: unknown } {
  const label = `${fhirResourceLabel(check.resourceType)} (${check.resourceType})`;
  const found = (check.bundle?.entry ?? []).flatMap(({ resource }) => (resource ? [resource] : []));
  const last = check.composition?.reference;
  if (!last) return found.length
    ? { good: true, text: t('In FHIR gibt es für diese Person {value} vom Typ {label}.', { value: found.length === 1 ? t('einen Eintrag') : t('{count} Einträge', { count: found.length }), label: label }), resource: found[0] }
    : { good: false, text: t('onEHR findet für diese Person kein Dokument aus diesem Formular.') };
  const own = found.find((resource) => isConvertedFrom(resource, last));
  if (own) return { good: true, text: t('Das zuletzt gespeicherte Dokument ist als {label} angekommen.', { label }), resource: own };
  const older = found.find(({ id }) => id === last.split('::')[0]);
  if (older) return { good: false, text: t('Vom zuletzt gespeicherten Dokument liegt in FHIR noch eine ältere Fassung. Die letzte Änderung ist nicht angekommen.'), resource: older };
  return found.length ? { good: false, text: t('Das zuletzt gespeicherte Dokument ist nicht unter den neuesten Einträgen vom Typ {label}.', { label }), resource: found[0] }
    : { good: false, text: t('Das zuletzt gespeicherte Dokument ist nicht angekommen: In FHIR gibt es für diese Person keinen Eintrag vom Typ {label}.', { label }) };
}

const STATES = {
  arrived: { tone: 'is-ok', Icon: CircleCheck, short: t('angekommen'), long: t('Das Dokument ist in FHIR angekommen.') },
  missing: { tone: 'is-warn', Icon: CircleAlert, short: t('nicht angekommen'), long: t('Das Dokument war nach 30 Sekunden noch nicht in FHIR.') },
  failed: { tone: 'is-warn', Icon: CircleHelp, short: t('unklar'), long: t('Ob das Dokument in FHIR angekommen ist, ließ sich nicht prüfen.') },
};
const moment = (iso: string): string => new Date(iso).toLocaleString(currentLocale(), { dateStyle: 'short', timeStyle: 'short' });

/** What became of the documents that were sent last. Whoever comes back from sending one sees it without reloading. */
function Arrivals({ formId, patients }: { formId: string; patients: CheckPatient[] }) {
  const [arrivals, setArrivals] = useState<FhirArrival[]>([]);
  useEffect(() => {
    let current = true;
    // Nothing to show is no error: most forms have no history.
    const load = () => { loadArrivals(formId).then((found) => { if (current) setArrivals(found); }).catch(() => undefined); };
    load();
    window.addEventListener('focus', load);
    return () => { current = false; window.removeEventListener('focus', load); };
  }, [formId]);
  const [last] = arrivals;
  if (!last) return null;
  const { tone, Icon, long } = STATES[last.state];
  return <>
    <p className={tone}><Icon size={15} /><span>{t('Zuletzt abgesendet, geprüft am')} {moment(last.at)}: {long}</span></p>
    {arrivals.length > 1 && <Fold title={t('Die letzten {count} Prüfungen', { count: arrivals.length })}><ul className="fhir-arrivals">{arrivals.map(({ id, at, ehrId, state }) => {
      const { tone: rowTone, Icon: RowIcon, short } = STATES[state];
      const patient = patients.find((entry) => entry.ehrId === ehrId);
      return <li key={id}><time dateTime={at}>{moment(at)}</time><span>{patient ? personLabel(patient) : ''}</span><strong className={rowTone}><RowIcon size={13} />{short}</strong></li>;
    })}</ul></Fold>}
  </>;
}

/** What the automatic check found, and a look right now: is the last document of one person there? */
export function FhirCheckPanel({ formId, resourceType, patients, ehrId, onPatient }: {
  formId: string; resourceType: string; patients: CheckPatient[]; ehrId: string; onPatient: (patient: CheckPatient | undefined) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [check, setCheck] = useState<FhirCheck | null>(null);
  useEffect(() => { setCheck(null); setError(''); }, [ehrId, resourceType]);
  const run = async () => {
    setBusy(true); setError('');
    try { setCheck(await checkInFhir(formId, ehrId, resourceType)); } catch (reason) { setError(messageOf(reason)); } finally { setBusy(false); }
  };
  const known = patients.filter((patient) => patient.ehrId);
  const result = check?.status === 'ok' ? verdict(check) : undefined;
  return <div className="fhir-check">
    <Arrivals formId={formId} patients={patients} />
    <form className="form-fhir-row" onSubmit={(event) => { event.preventDefault(); void run(); }}>
      <select aria-label="Person" value={known.find((patient) => patient.ehrId === ehrId)?.id ?? ''} onChange={(event) => onPatient(known.find(({ id }) => id === event.target.value))}>
        <option value="">{ehrId && !known.some((patient) => patient.ehrId === ehrId) ? `EHR ${ehrId}` : t('Person auswählen')}</option>
        {known.map((patient) => <option key={patient.id} value={patient.id}>{personLabel(patient)}</option>)}
      </select>
      <button className="btn btn-secondary" disabled={busy || !ehrId || !resourceType}><Search size={14} /> {busy ? t('Prüft …') : t('Jetzt prüfen')}</button>
    </form>
    {error && <p className="is-bad" role="alert">{error}</p>}
    {check?.status === 'no-fhir-patient' && <p className="is-warn" role="status"><CircleAlert size={15} />{t('Zu dieser Person kennt onEHR keine FHIR-ID. Die haben nur Personen, die über die FHIR-Schnittstelle angelegt wurden.')}</p>}
    {check?.status === 'unmapped' && <p className="is-warn" role="status"><CircleAlert size={15} />{t('Es fehlt noch die FHIR-Ressource, nach der gesucht werden soll.')}</p>}
    {result && <p className={result.good ? 'is-ok' : 'is-warn'} role="status">{result.good ? <CircleCheck size={15} /> : <CircleAlert size={15} />}{result.text}</p>}
    {result?.resource !== undefined && <Fold title={result.good ? t('So steht es in FHIR') : t('Der neueste Eintrag in FHIR')}><SampleView resource={result.resource} label={t('FHIR-Ressource')} /></Fold>}
    {check?.status === 'ok' && check.composition && <Fold title={t('So steht es in openEHR')}><SampleView resource={check.composition.flat} label={t('openEHR-Dokument')} /></Fold>}
  </div>;
}
