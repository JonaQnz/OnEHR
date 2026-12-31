import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleX, FlaskConical, LoaderCircle, RotateCcw } from 'lucide-react';
import { currentLocale, describeFhirPath, fhirPlaceOf, t } from 'core';
import type { FlowField } from './flowModel';
import { contentAt } from './jsonLines';
import { readableContent } from './testValue';
import type { TestNews, ValueTest } from './useMappingTest';

const list = (names: string[]): string => (names.length > 2 ? t('{names} und {count} weitere', { names: names.slice(0, 2).join(', '), count: names.length - 2 }) : names.join(t(' und ')));
const quoted = (field: FlowField): string => `„${field.label}“`;
const seconds = (milliseconds: number): string => `${(Math.max(100, milliseconds) / 1000).toLocaleString(currentLocale(), { maximumFractionDigits: 1 })} s`;

/** What the last change did, in one sentence. */
function News({ news, fields, resourceType, test }: { news: TestNews; fields: ReadonlyMap<string, FlowField>; resourceType: string; test: ValueTest }) {
  const edited = news.fields.flatMap((path) => fields.get(path) ?? []);
  const others = (arrives: boolean) => news.others.filter((other) => other.arrives === arrives).flatMap(({ flatPath }) => fields.get(flatPath) ?? []);
  const [gained, dropped] = [others(true), others(false)];
  const [field] = edited;
  let first: ReactNode;
  if (edited.length !== 1) first = edited.length ? <strong>{edited.length} {t('Felder geändert.')}</strong> : <strong>{t('Nichts hat sich geändert.')}</strong>;
  else if (!test.values[field.flatPath]?.value) first = <strong>{quoted(field)} {t('ist jetzt leer.')}</strong>;
  else if (field.outcome === 'arrives') {
    const targets = field.result?.targets.map(({ path }) => path) ?? [];
    const reached = field.places.slice(0, 2).map((place) => {
      const values = contentAt(test.resource, targets.filter((path) => fhirPlaceOf(path) === place));
      return `${describeFhirPath(resourceType, place)}${values.length ? ` = ${values.map(readableContent).join(' · ')}` : ''}`;
    });
    first = <><strong>{quoted(field)} {t('kommt an:')}</strong> {reached.join(', ')}{field.places.length > 2 && ' …'}</>;
  } else if (field.outcome === 'lost') first = <strong>{quoted(field)} {t('kommt nicht in FHIR an.')}</strong>;
  else first = <><strong>{quoted(field)} {t('ist geändert.')}</strong> {t('Was FHIR daraus macht, zeigt sich, wenn du die Auswahl noch einmal änderst.')}</>;
  return <p>{first}
    {gained.length > 0 && <> {t(gained.length === 1 ? 'Dadurch kommt jetzt auch {fields} an.' : 'Dadurch kommen jetzt auch {fields} an.', { fields: list(gained.map(quoted)) })}</>}
    {dropped.length > 0 && <> {t(dropped.length === 1 ? 'Dadurch kommt {fields} nicht mehr an.' : 'Dadurch kommen {fields} nicht mehr an.', { fields: list(dropped.map(quoted)) })}</>}
    {' '}<small>{news.left ? t('Das Testdokument ließ sich nicht löschen. Der nächste Test holt das nach.') : t('Geprüft in {seconds}, Testdokument wieder gelöscht.', { seconds: seconds(news.milliseconds) })}</small>
  </p>;
}

/** Says what a changed value does to the connected system, and what came of the last one. */
export function TestBar({ test, system, fields, resourceType }: { test: ValueTest; system: string; fields: readonly FlowField[]; resourceType: string }) {
  const { busy, problem, news, locked, reset } = test;
  const byPath = new Map(fields.map((field) => [field.flatPath, field]));
  const lost = news?.fields.length === 1 && byPath.get(news.fields[0])?.outcome === 'lost' && test.values[news.fields[0]]?.value;
  const blamed = problem?.fields.flatMap((path) => byPath.get(path) ?? []) ?? [];
  return <div className={`test-bar${busy ? ' is-busy' : problem ? ' is-bad' : news ? (lost ? ' is-lost' : ' is-ok') : ''}`} role="status" aria-label={t('Test der Werte')}>
    {busy ? <LoaderCircle size={16} className="is-spinning" /> : problem ? <CircleAlert size={16} /> : news ? (lost ? <CircleX size={16} /> : <CircleCheck size={16} />) : <FlaskConical size={16} />}
    {busy ? <p>{t('Testdokument wird gespeichert und in FHIR nachgesehen …')}</p>
      : problem ? <p>{blamed.length > 0 && <strong>{list(blamed.map(quoted))}: </strong>}{problem.message} <small>{t('Das Bild zeigt noch den Stand davor.')}</small></p>
        : news ? <News news={news} fields={byPath} resourceType={resourceType} test={test} />
          : <p><strong>{t('Ändere einen Testwert und sieh sofort, was in FHIR daraus wird.')}</strong> {locked ? t('Das geht wieder, sobald der Probelauf fertig ist.') : t('Jede Änderung speichert auf „{system}“ ein Testdokument beim erfundenen Patienten und löscht es gleich wieder.', { system })}</p>}
    {reset && <button type="button" className="btn btn-secondary" disabled={busy || locked} onClick={reset}><RotateCcw size={13} /> {t('Zurücksetzen')}</button>}
  </div>;
}
