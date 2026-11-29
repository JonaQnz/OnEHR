export function submissionModeLabel(canonical: any): string {
  return canonical.settings?.submission?.mode === 'workflow'
    ? `Workflow (${canonical.settings.submission.workflow?.engine || 'unbekannt'})`
    // A form's submission ROUTE (mode/providerId) and its lifecycle
    // hooks are independent - a form can submit straight to EHRbase
    // while beforeSave/afterSave/etc. still fire through n8n (see
    // registerHook's own `workflow.engine !== 'n8n'` gate, decoupled
    // from mode/providerId on purpose). Showing plain "Direkt EHRbase"
    // here for that case hid real, active integration behavior -
    // confirmed live on "Diagnose (Basis)" (submit off, 4 lifecycle
    // hooks on).
    : canonical.settings?.submission?.workflow?.engine === 'n8n'
      ? 'Direkt EHRbase (+ n8n Lifecycle-Hooks aktiv)'
      : 'Direkt EHRbase';
}
