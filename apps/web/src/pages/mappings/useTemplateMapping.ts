import { t } from 'core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MappingRun, MappingTemplateDetail } from 'core';
import { useConfirmation } from '../../hooks/useConfirmation';
import { cancelProbe, followProbe, loadMappingTemplate, messageOf, planTargets, startProbe, tidyUpProbe, type TargetChange } from './mappingApi';
import { TEST_NOTICE } from './probeSteps';
import { templateTitle } from './titles';
import { useMappingTest } from './useMappingTest';

/** One template as the connected system maps it: its fields, its test runs and what is planned. */
export function useTemplateMapping(templateId: string) {
  const { ask, dialog } = useConfirmation();
  const [detail, setDetail] = useState<MappingTemplateDetail | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [run, setRun] = useState<MappingRun | null>(null);
  const [wantedType, setWantedType] = useState('');
  const following = useRef<AbortController | null>(null);

  const follow = useCallback(async (started: MappingRun) => {
    following.current?.abort();
    const control = new AbortController();
    following.current = control;
    setRun(started);
    try {
      await followProbe(started, setRun, control.signal, 800);
      if (!control.signal.aborted) setDetail(await loadMappingTemplate(started.templateId));
    } catch (reason) { if (!control.signal.aborted) { setError(messageOf(reason)); setRun(null); } }
  }, []);

  useEffect(() => {
    let current = true;
    setDetail(null); setError(''); setRun(null); setWantedType('');
    loadMappingTemplate(templateId).then((loaded) => {
      if (!current) return;
      setDetail(loaded);
      // Started in another window, failed, or it left something behind: none of it may go unnoticed.
      if (loaded.latest && !loaded.latest.finishedAt) void follow(loaded.latest);
      else if (loaded.latest?.remaining || loaded.latest?.status === 'failed') setRun(loaded.latest);
    }).catch((reason: unknown) => { if (current) setError(messageOf(reason)); });
    return () => { current = false; following.current?.abort(); };
  }, [templateId, follow]);

  const running = Boolean(run && !run.finishedAt);
  const { shown, test } = useMappingTest(detail, running);

  /** What the template becomes in FHIR, or is meant to become. */
  const resourceType = detail && (detail.resourceType ?? (wantedType || detail.plan[0]?.resourceType || detail.suggestion?.resourceType || 'Observation'));

  const plan = async (changes: TargetChange[]): Promise<void> => {
    if (!resourceType || !changes.length) return;
    setSaving(true);
    try {
      const { plan: saved } = await planTargets(templateId, resourceType, changes);
      setDetail((current) => current && { ...current, plan: saved });
      setError('');
    } catch (reason) { setError(messageOf(reason)); } finally { setSaving(false); }
  };
  const act = async (action: () => Promise<MappingRun>): Promise<void> => {
    setSaving(true);
    try { const next = await action(); setError(''); if (next.finishedAt) setRun(next); else void follow(next); } catch (reason) { setError(messageOf(reason)); } finally { setSaving(false); }
  };
  const probe = async (): Promise<void> => {
    if (detail && await ask(t('„{templateTitle}“ auf „{name}“ prüfen. {TEST_NOTICE}', { templateTitle: templateTitle(templateId), name: detail.system.name, TEST_NOTICE }), t('Probelauf starten'))) await act(() => startProbe(templateId));
  };

  return {
    detail, error, saving, run, running, resourceType,
    /** The same with what the last test of single values showed. */
    shown, test,
    dialog, setWantedType, plan, probe,
    cancel: () => { if (run) void act(() => cancelProbe(run.id)); },
    tidy: () => { if (run) void act(() => tidyUpProbe(run.id)); },
    closeRun: () => setRun(null),
  };
}

export type TemplateMapping = ReturnType<typeof useTemplateMapping>;
