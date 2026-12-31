import { t } from 'core';
import PluginHost from '../../components/PluginHost';
import { submissionModeLabel } from './formSettingsDisplay';

export function FormSubmissionSection({
  formId,
  canonical,
  onPluginCanonical,
}: {
  formId: string;
  canonical: any;
  onPluginCanonical: (canonical: any) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <h4>{t('Versand')}</h4>
      <p style={{ color: '#64748b', fontSize: '0.82rem', margin: 0 }}>
        {t('Standardmäßig sendet die Runtime direkt an EHRbase. Ein Workflow-Plugin kann einzelne Lade-, Speicher- und Validierungsphasen erweitern; seine Submit-Route gilt nur, wenn sie aktiviert ist.')}
      </p>
      <div className="inspector-read-only-box">
        <div className="inspector-read-only-row">
          <span className="inspector-read-only-label">{t('Aktueller Modus:')}</span>
          <span className="inspector-read-only-value">
            {submissionModeLabel(canonical)}
          </span>
        </div>
        {(canonical.settings?.submission?.workflow?.publicWebhookUrl || canonical.settings?.submission?.workflow?.webhookUrl) && <div className="inspector-read-only-row"><span className="inspector-read-only-label">Webhook:</span><span className="inspector-read-only-value" style={{ wordBreak: 'break-all' }}>{canonical.settings.submission.workflow.publicWebhookUrl || canonical.settings.submission.workflow.webhookUrl}</span></div>}
      </div>
      <PluginHost
        slot="settings"
        scope="form"
        title={t('Erweiterungen für den Versand')}
        context={{ formId, form: canonical, data: canonical.settings?.submission || {} }}
        onResult={(result) => {
          if (result.data) onPluginCanonical(result.data);
        }}
      />
    </div>
  );
}
