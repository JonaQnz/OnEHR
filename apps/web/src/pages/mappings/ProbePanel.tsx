import { t } from 'core';
import { Check, CircleCheck, CircleStop, LoaderCircle, Square, Trash2, TriangleAlert, X } from 'lucide-react';
import type { MappingCounts, MappingRun } from 'core';
import { PROBE_STEPS, probeStepOf } from './probeSteps';

const documents = (count: number): string => (count === 1 ? t('ein Testdokument') : t('{count} Testdokumente', { count }));

function progressText({ step, progress: { planned, saved = 0, arrived = 0 } }: MappingRun): string {
  if (step === 'patient') return t('Der Testpatient wird gesucht oder einmalig angelegt.');
  if (step === 'tidy') return t('Die Testdokumente werden wieder gelöscht: {saved}.', { saved });
  if (step === 'done') return t('Fertig.');
  return t('{saved}{value} Testdokumente gespeichert, {arrived} davon in FHIR angekommen.', { saved, value: planned && planned > saved ? t(' von {planned}', { planned }) : '', arrived: arrived });
}

export interface ProbePanelProps {
  run: MappingRun;
  /** What the run found out, once it is over. */
  counts?: MappingCounts;
  busy: boolean;
  onCancel: () => void;
  onTidy: () => void;
  onClose: () => void;
}

/** A test run while it goes on, and how it ended. */
export function ProbePanel({ run, counts, busy, onCancel, onTidy, onClose }: ProbePanelProps) {
  const current = probeStepOf(run);
  if (!run.finishedAt) return <section className="mapping-hint is-running probe" role="status" aria-label={t('Probelauf')}>
    <ol className="probe-steps">{PROBE_STEPS.map(({ title }, index) => <li key={title} className={index < current ? 'is-done' : index === current ? 'is-current' : ''} aria-current={index === current ? 'step' : undefined}>
      <span>{index < current ? <Check size={13} /> : index === current ? <LoaderCircle size={14} className="is-spinning" /> : index + 1}</span>{title}
    </li>)}</ol>
    <p>{run.status === 'running' ? progressText(run) : t('Der Probelauf wird beendet, die Testdokumente werden gelöscht.')}</p>
    <button type="button" className="btn btn-secondary" disabled={busy || run.status !== 'running' || run.step === 'tidy'} onClick={onCancel}><Square size={13} /> {t('Abbrechen')}</button>
  </section>;

  const failed = run.status === 'failed';
  const cancelled = run.status === 'cancelled';
  const total = counts && counts.arrives + counts.lost + counts.unclear + counts.untested;
  return <section className={`mapping-hint ${run.remaining ? 'is-bad' : failed ? 'is-warn' : cancelled ? '' : 'is-ok'}`} role="status" aria-label={t('Probelauf')}>
    {failed || run.remaining ? <TriangleAlert size={17} /> : cancelled ? <CircleStop size={17} /> : <CircleCheck size={17} />}
    <p>
      {failed ? <><strong>{t('Der Probelauf hat nicht geklappt.')}</strong> {run.message}</> : cancelled ? <strong>{t('Probelauf abgebrochen.')}</strong> : counts && <strong>{t('{count} von {total} Feldern des Templates kommen in FHIR an.', { count: counts.arrives, total })}</strong>}
      {run.remaining > 0 ? <> {t('Auf dem System')} {run.remaining === 1 ? t('liegt') : t('liegen')} {t('noch')} {documents(run.remaining)}.</>
        : (run.progress.saved ?? 0) > 0 && <> {run.progress.saved === 1 ? t('Das Testdokument ist') : t('Alle {saved} Testdokumente sind', { saved: run.progress.saved })} {t('wieder gelöscht.')}</>}
      {Boolean(run.leftInFhir) && !run.remaining && <> {t('Der FHIR-Server zeigt')} {run.leftInFhir === 1 ? t('eines davon') : t('{leftInFhir} davon', { leftInFhir: run.leftInFhir })} {t('noch an.')}</>}
    </p>
    {(run.remaining > 0 || Boolean(run.leftInFhir)) && <button type="button" className="btn btn-secondary" disabled={busy} onClick={onTidy}><Trash2 size={14} /> {run.remaining ? t('Aufräumen') : t('Noch einmal nachsehen')}</button>}
    <button type="button" className="mapping-close" onClick={onClose} aria-label={t('Meldung schließen')}><X size={15} /></button>
  </section>;
}
