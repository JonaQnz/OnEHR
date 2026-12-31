import { t } from 'core';
import type { MappingRun } from 'core';

/** What a run does to the connected system. Shown before anyone starts one. */
export const TEST_NOTICE = t('onEHR speichert dafür je Template höchstens 40 erfundene Dokumente beim Testpatienten „Mapping-Test, onEHR“ und löscht sie danach wieder. In der Versionshistorie des Systems bleiben sie sichtbar.');

export const PROBE_STEPS: ReadonlyArray<{ title: string; parts: readonly string[] }> = [
  { title: t('Testpatient'), parts: ['patient'] },
  { title: t('Erstes Dokument'), parts: ['first'] },
  { title: t('Alle Felder'), parts: ['all'] },
  { title: t('Genauer hinsehen'), parts: ['narrow', 'alone', 'alternatives'] },
  { title: t('Aufräumen'), parts: ['tidy'] },
];

/** The step a run is at; one past the last when it is done. */
export function probeStepOf({ step, finishedAt }: Pick<MappingRun, 'step' | 'finishedAt'>): number {
  if (finishedAt || step === 'done') return PROBE_STEPS.length;
  return Math.max(0, PROBE_STEPS.findIndex(({ parts }) => parts.includes(step)));
}
