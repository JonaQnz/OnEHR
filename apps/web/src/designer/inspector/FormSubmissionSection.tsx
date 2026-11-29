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
      <h4>Submission Routing</h4>
      <p style={{ color: '#64748b', fontSize: '0.82rem', margin: 0 }}>
        Standardmäßig sendet die Runtime direkt an EHRbase. n8n kann einzelne Lade-, Speicher- und Validierungsphasen synchron erweitern; der Submit-Webhook ist optional und wird nur bei aktivierter Submit-Route verwendet.
      </p>
      <div className="inspector-read-only-box">
        <div className="inspector-read-only-row">
          <span className="inspector-read-only-label">Aktueller Modus:</span>
          <span className="inspector-read-only-value">
            {submissionModeLabel(canonical)}
          </span>
        </div>
        {(canonical.settings?.submission?.workflow?.publicWebhookUrl || canonical.settings?.submission?.workflow?.webhookUrl) && <div className="inspector-read-only-row"><span className="inspector-read-only-label">Webhook:</span><span className="inspector-read-only-value" style={{ wordBreak: 'break-all' }}>{canonical.settings.submission.workflow.publicWebhookUrl || canonical.settings.submission.workflow.webhookUrl}</span></div>}
      </div>
      <PluginHost
        slot="settings"
        scope="form"
        title="Submission Plugins"
        context={{ formId, form: canonical, data: canonical.settings?.submission || {} }}
        onResult={(result) => {
          if (result.data) onPluginCanonical(result.data);
        }}
      />
    </div>
  );
}
