import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../components/authState';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';

type Language = 'de' | 'en';
type Text = Record<Language, string>;
/** The people of examples/demo/quellen/patienten.js. */
const PEOPLE: Array<{ id: string; name: string; story: Text }> = [
  { id: 'DEMO-001', name: 'Anna Beispiel', story: { de: 'Lungenentzündung. CRP und NEWS2 gehen unter Behandlung zurück.', en: 'Pneumonia. CRP and NEWS2 fall during treatment.' } },
  { id: 'DEMO-002', name: 'Bernd Muster', story: { de: 'Diabetes. HbA1c und Gewicht sinken über ein halbes Jahr.', en: 'Diabetes. HbA1c and weight fall over six months.' } },
  { id: 'DEMO-003', name: 'Clara Testfall', story: { de: 'Nach einer Hüftoperation: Schmerzen, Barthel-Index, Sturzrisiko.', en: 'After hip surgery: pain, Barthel index, risk of falling.' } },
  { id: 'DEMO-004', name: 'David Probe', story: { de: 'Rückenschmerzen mit Sozialanamnese.', en: 'Back pain with social history.' } },
  { id: 'DEMO-005', name: 'Eva Exempel', story: { de: 'Herzinsuffizienz. Das Gewicht fällt, das Kreatinin steigt.', en: 'Heart failure. Weight falls while creatinine rises.' } },
  { id: 'DEMO-006', name: 'Fritz Leer', story: { de: 'Noch ohne Dokumente, für eigene Eingaben.', en: 'No documents yet, for your own entries.' } },
];
const T = {
  title: { de: 'Willkommen in der OnEHR-Demo', en: 'Welcome to the OnEHR demo' },
  intro: { de: 'Alles hier läuft in dieser abgeschlossenen Umgebung: OnEHR, seine Datenbank und eine echte EHRbase. Alle Personen und Werte sind erfunden. Ändern und löschen ist erlaubt.',
    en: 'Everything runs inside this isolated environment: OnEHR, its database and a real EHRbase. All people and values are made up. Feel free to change and delete things. The interface itself is in German.' },
  patient: { de: 'Patientenakte ansehen', en: 'Open a patient' },
  patientText: { de: 'Der Tab „Klinisches Cockpit“ zeigt Diagnosen, Medikamente, Labor und Verläufe. Jede Kachel ist ein Widget mit einer AQL-Abfrage.', en: 'The tab “Klinisches Cockpit” shows diagnoses, medication, laboratory values and trends. Every tile is a widget backed by an AQL query.' },
  submit: { de: 'Daten erfassen und speichern', en: 'Submit clinical data' },
  submitText: { de: '„Klinische Aufnahme“ für Fritz Leer öffnen, ausfüllen und „Alle finalisieren“ wählen. Jeder ausgefüllte Teil wird eine eigene Composition, alle zusammen eine Contribution.', en: 'Open “Klinische Aufnahme” for Fritz Leer, fill it in and choose “Alle finalisieren” (submit). Each completed section becomes its own Composition, all of them one Contribution.' },
  submitLink: { de: 'Klinische Aufnahme öffnen', en: 'Open the admission form' },
  inspect: { de: 'Gespeicherte Compositions ansehen', en: 'Inspect stored Compositions' },
  inspectText: { de: 'In der Akte zeigen „Klinische Compositions“ und „Versionen“, was in EHRbase steht. Eigene AQL-Abfragen laufen unter „Funktionen & AQL“.', en: 'In the patient record, “Klinische Compositions” and “Versionen” show what EHRbase holds. Run your own AQL queries under “Funktionen & AQL”.' },
  aql: { de: 'AQL-Abfragen', en: 'AQL queries' },
  design: { de: 'Ein Formular gestalten', en: 'Design a form' },
  designText: { de: 'Unter „Formulare“ einen Formularteil anlegen oder von einem vorhandenen eine neue Version beginnen. Felder kommen per Drag & Drop aus dem openEHR-Template.', en: 'Under “Formulare”, create a form section or start a new version of an existing one. Fields are dragged in from the openEHR template.' },
  designLink: { de: 'Zu den Formularen', en: 'Go to the forms' },
  packages: { de: 'Pakete und Widgets', en: 'Packages and widgets' },
  packagesText: { de: 'Ein Formularpaket enthält alles, was ein Formular braucht: Teile, Templates, Abfragen und Widgets. Pakete mit Katalogsuche brauchen einen Terminologieserver, den die Demo nicht enthält.', en: 'A form package holds everything a form needs: sections, templates, queries and widgets. Packages with catalogue search need a terminology server, which the demo does not include.' },
  people: { de: 'Wer ist da?', en: 'Who is here?' },
  reset: { de: 'Von vorn beginnen', en: 'Start over' },
  resetText: { de: 'Im Terminal löscht dieser Befehl alle Änderungen und legt die Demo neu an:', en: 'In the terminal, this command deletes all changes and sets the demo up again:' },
  admin: { de: 'Dafür als „Demo-Administration“ anmelden.', en: 'Sign in as “Demo-Administration” for this.' },
} satisfies Record<string, Text>;

type FormSummary = { id: string; name: string; status?: string };
type Patient = { patientId: string; patientNamespace?: string | null; ehrId?: string | null };
const EMPTY_PATIENT = 'DEMO-006';

/** First page of the isolated demo. Only there: the server says so in /auth/me. */
export default function DemoWelcome() {
  const auth = useAuth();
  const [language, setLanguage] = useState<Language>(() => (navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en'));
  const t = (text: Text) => text[language];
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
  const card = (title: Text, text: Text, links: ReactNode) => <section className="card" style={{ margin: 0, display: 'flex', flexDirection: 'column' }}>
    <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>{t(title)}</h2><p style={{ flex: 1 }}>{t(text)}</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>{links}</div>
  </section>;
  const forDesigners = (links: ReactNode) => (designs ? links : <small style={{ color: 'var(--text-muted)' }}>{t(T.admin)}</small>);

  return <div lang={language} style={{ maxWidth: 1080 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
      <h1 style={{ marginTop: 0 }}>{t(T.title)}</h1>
      <button type="button" className="btn btn-secondary" lang={language === 'de' ? 'en' : 'de'} onClick={() => setLanguage(language === 'de' ? 'en' : 'de')}>{language === 'de' ? 'English' : 'Deutsch'}</button>
    </div>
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
