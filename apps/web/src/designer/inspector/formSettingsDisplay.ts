import { t } from 'core';
export function submissionModeLabel(canonical: any): string {
  return canonical.settings?.submission?.mode === 'workflow'
    ? `Workflow (${canonical.settings.submission.workflow?.engine || t('unbekannt')})`
    // The submission route and lifecycle hooks are independent: a form can
    // submit straight to EHRbase while a workflow engine still runs its hooks.
    : canonical.settings?.submission?.workflow?.engine
      ? t('Direkt EHRbase (+ {engine} Lifecycle-Hooks aktiv)', { engine: canonical.settings.submission.workflow.engine })
      : t('Direkt EHRbase');
}
