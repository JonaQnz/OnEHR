import { msg, t } from 'core';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../components/authState';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';

/** The people of examples/demo/quellen/patienten.js. */
const PEOPLE: Array<{ id: string; name: string; story: string }> = [
  { id: 'DEMO-001', name: 'Anna Beispiel', story: msg('Lungenentzündung. CRP und NEWS2 gehen unter Behandlung zurück.') },
  { id: 'DEMO-002', name: 'Bernd Muster', story: msg('Diabetes. HbA1c und Gewicht sinken über ein halbes Jahr.') },
  { id: 'DEMO-003', name: 'Clara Testfall', story: msg('Nach einer Hüftoperation: Schmerzen, Barthel-Index, Sturzrisiko.') },
  { id: 'DEMO-004', name: 'David Probe', story: msg('Rückenschmerzen mit Sozialanamnese.') },
  { id: 'DEMO-005', name: 'Eva Exempel', story: msg('Herzinsuffizienz. Das Gewicht fällt, das Kreatinin steigt.') },
  { id: 'DEMO-006', name: 'Fritz Leer', story: msg('Noch ohne Dokumente, für eigene Eingaben.') },
];
const T = {
  title: msg('Willkommen in der OnEHR-Demo'),
  intro: msg('Alles hier läuft in dieser abgeschlossenen Umgebung: OnEHR, seine Datenbank und eine echte EHRbase. Alle Personen und Werte sind erfunden. Ändern und löschen ist erlaubt. Die Formulare und Dokumente der Demo sind auf Deutsch.'),
  patient: msg('Patientenakte ansehen'),
  patientText: msg('Der Tab „Klinisches Cockpit“ zeigt Diagnosen, Medikamente, Labor und Verläufe. Jede Kachel ist ein Widget mit einer AQL-Abfrage.'),
  submit: msg('Daten erfassen und speichern'),
  submitText: msg('„Klinische Aufnahme“ für Fritz Leer öffnen, ausfüllen und „Alle finalisieren“ wählen. Jeder ausgefüllte Teil wird eine eigene Composition, alle zusammen eine Contribution.'),
  submitLink: msg('Klinische Aufnahme öffnen'),
  inspect: msg('Gespeicherte Compositions ansehen'),
  inspectText: msg('In der Akte zeigen „Klinische Compositions“ und „Versionen“, was in EHRbase steht. Eigene AQL-Abfragen laufen unter „Funktionen & AQL“.'),
  aql: msg('AQL-Abfragen'),
  design: msg('Ein Formular gestalten'),
  designText: msg('Unter „Formulare“ einen Formularteil anlegen oder von einem vorhandenen eine neue Version beginnen. Felder kommen per Drag & Drop aus dem openEHR-Template.'),
  designLink: msg('Zu den Formularen'),
  packages: msg('Pakete und Widgets'),
  packagesText: msg('Ein Formularpaket enthält alles, was ein Formular braucht: Teile, Templates, Abfragen und Widgets. Pakete mit Katalogsuche brauchen einen Terminologieserver, den die Demo nicht enthält.'),
  people: msg('Wer ist da?'),
  reset: msg('Von vorn beginnen'),
  resetText: msg('Im Terminal löscht dieser Befehl alle Änderungen und legt die Demo neu an:'),
  admin: msg('Dafür als „Demo-Administration“ anmelden.'),
};

type FormSummary = { id: string; name: string; status?: string };
type Patient = { patientId: string; patientNamespace?: string | null; ehrId?: string | null };
const EMPTY_PATIENT = 'DEMO-006';

/** First page of the isolated demo. Only there: the server says so in /auth/me. */
export default function DemoWelcome() {
  const auth = useAuth();
  useDocumentTitle('Demo');
  const [admission, setAdmission] = useState<string>();
  useEffect(() => {
    let active = true;
    const load = async <T,>(path: string): Promise<T> => {
      const response = await fetch(`${API_BASE_URL}${path}`, { credentials: 'include' });
      if (!response.ok) throw new Error(path);
      return response.json() as Promise<T>;
    };
    // With all three parts of the patient context the form opens right away instead of asking for a patient.
    Promise.all([load<FormSummary[]>('/forms?summary=true'), load<Patient>(`/patients/${EMPTY_PATIENT}`)]).then(([forms, patient]) => {
      const form = forms.find((entry) => entry.name === 'Klinische Aufnahme' && entry.status === 'published');
      if (!active || !form) return;
      const query = new URLSearchParams({ patientId: patient.patientId, returnUrl: `/patients/${EMPTY_PATIENT}` });
      if (patient.patientNamespace) query.set('patientNamespace', patient.patientNamespace);
      if (patient.ehrId) query.set('ehrId', patient.ehrId);
      setAdmission(`/compositions/${form.id}?${query}`);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const designs = auth.permissions.includes('form.design');
  const card = (title: string, text: string, links: ReactNode) => <section className="card" style={{ margin: 0, display: 'flex', flexDirection: 'column' }}>
    <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>{t(title)}</h2><p style={{ flex: 1 }}>{t(text)}</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>{links}</div>
  </section>;
  const forDesigners = (links: ReactNode) => (designs ? links : <small style={{ color: 'var(--text-muted)' }}>{t(T.admin)}</small>);

  return <div style={{ maxWidth: 1080 }}>
    <h1 style={{ marginTop: 0 }}>{t(T.title)}</h1>
    <p style={{ maxWidth: '46rem' }}>{t(T.intro)}</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))', gap: '1rem', margin: '1.5rem 0' }}>
      {card(T.patient, T.patientText, <Link className="btn" to="/patients/DEMO-001">Anna Beispiel</Link>)}
      {card(T.submit, T.submitText, admission && <Link className="btn" to={admission}>{t(T.submitLink)}</Link>)}
      {card(T.inspect, T.inspectText, <><Link className="btn btn-secondary" to="/patients/DEMO-001">Anna Beispiel</Link>{designs && <Link className="btn btn-secondary" to="/functions">{t(T.aql)}</Link>}</>)}
      {card(T.design, T.designText, forDesigners(<Link className="btn btn-secondary" to="/forms">{t(T.designLink)}</Link>))}
      {card(T.packages, T.packagesText, forDesigners(<><Link className="btn btn-secondary" to="/hub">OnEHR Hub</Link><Link className="btn btn-secondary" to="/widgets">Widgets</Link></>))}
      {card(T.reset, T.resetText, <code style={{ padding: '0.4rem 0.6rem', borderRadius: 6, background: 'var(--bg-body)' }}>npm run demo:reset</code>)}
    </div>
    <h2 style={{ fontSize: '1.1rem' }}>{t(T.people)}</h2>
    <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
      {PEOPLE.map((person) => <li key={person.id} style={{ padding: '0.5rem 0', borderTop: '1px solid var(--border)' }}><Link to={`/patients/${person.id}`}>{person.name}</Link> <small style={{ color: 'var(--text-muted)' }}>{person.id}</small><br />{t(person.story)}</li>)}
    </ul>
  </div>;
}
