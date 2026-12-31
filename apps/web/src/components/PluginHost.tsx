import { t } from 'core';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { offerDownload, shareLink, type OfferedFile, type SharedLink } from '../integration/pluginResults';
import { SharedLinkField } from './SharedLinkField';

export type PluginSlotName = 'settings' | 'designer' | 'runtime' | 'form' | 'dataProvider';

export interface PluginActionContext {
  formId?: string;
  patientId?: string;
  sessionId?: string;
  form?: Record<string, unknown>;
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

interface PluginContribution {
  pluginId: string;
  extensionPoint: string;
  key: string;
  label?: string;
  actionId?: string;
  panelId?: string;
  providerId?: string;
  capabilities?: string[];
  placement?: string;
  propertySchema?: Record<string, unknown>;
  scope?: 'global' | 'form';
  formSettingsPath?: string;
  /** See SettingsContribution.statusActionId (plugin-api) - when present,
   * `actionId`'s button renders as a live toggle reflecting whether the
   * provisioned resource still genuinely exists, instead of a static
   * "configure" button. */
  statusActionId?: string;
  /** See RuntimeActionContribution.readsOnly (plugin-api): stays usable once the form is sent. */
  readsOnly?: boolean;
}

interface PluginSnapshot {
  contributions: PluginContribution[];
  host?: { apiVersion: string; extensionPoints: string[]; permissions: string[] };
}

interface PluginSlotProps {
  slot: PluginSlotName;
  context?: PluginActionContext;
  title?: string;
  scope?: 'global' | 'form';
  onResult?: (result: { data?: Record<string, unknown>; message?: string; messages?: Array<{ severity: 'info' | 'warning' | 'error'; code?: string; path?: string; message: string }>; stop?: boolean }) => void;
  disabled?: boolean;
  /** The form can no longer change (sent, view only): only actions that just read it stay available. */
  locked?: boolean;
}

function objectValue(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function readPath(source: Record<string, unknown>, path: string): unknown { return path.split('.').reduce<unknown>((value, part) => objectValue(value)[part], source); }
function writePath(source: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const result = { ...source };
  const parts = path.split('.');
  let cursor = result;
  parts.slice(0, -1).forEach((part) => { cursor[part] = { ...objectValue(cursor[part]) }; cursor = cursor[part] as Record<string, unknown>; });
  cursor[parts[parts.length - 1]] = value;
  return result;
}
function schemaProperties(schema?: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const properties = schema?.properties;
  return properties && typeof properties === 'object' && !Array.isArray(properties) ? properties as Record<string, Record<string, unknown>> : {};
}
function formSettingsDraft(context: PluginActionContext, contribution: PluginContribution): Record<string, unknown> {
  const stored = objectValue(readPath(context.form || {}, contribution.formSettingsPath || ''));
  return Object.fromEntries(Object.entries(schemaProperties(contribution.propertySchema)).map(([key, descriptor]) => [key, typeof stored[key] === 'boolean' ? stored[key] : descriptor.default !== undefined ? descriptor.default : true]));
}
function formSettingsFields(properties: Record<string, Record<string, unknown>>, draft: Record<string, unknown>, update: (key: string, value: boolean) => void, visibleKeys?: Set<string>): ReactNode {
  return Object.entries(properties).filter(([key, descriptor]) => descriptor.type === 'boolean' && (!visibleKeys || visibleKeys.has(key))).map(([key, descriptor]) => <label key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', padding: '0.3rem 0' }}><span>{String(descriptor.title || key)}</span><span style={{ position: 'relative', width: 42, height: 24, display: 'inline-flex' }}><input type="checkbox" checked={Boolean(draft[key])} onChange={(event) => update(key, event.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} /><span aria-hidden="true" style={{ position: 'absolute', inset: 0, borderRadius: 999, background: Boolean(draft[key]) ? '#2563eb' : '#cbd5e1', cursor: 'pointer' }}><span style={{ position: 'absolute', top: 3, left: Boolean(draft[key]) ? 21 : 3, width: 18, height: 18, borderRadius: '50%', background: '#fff' }} /></span></span></label>);
}
function FormSettingsEditor({ context, contribution, onResult, disabled, visibleKeys }: { context: PluginActionContext; contribution: PluginContribution; onResult?: PluginSlotProps['onResult']; disabled: boolean; visibleKeys?: Set<string> }) {
  const path = contribution.formSettingsPath;
  const [draft, setDraft] = useState<Record<string, unknown>>(() => formSettingsDraft(context, contribution));
  useEffect(() => { setDraft(formSettingsDraft(context, contribution)); }, [context.form, contribution]);
  if (!path) return null;
  const apply = () => {
    const form = { ...(context.form || {}) };
    const updated = writePath(form, path, draft);
    onResult?.({ data: updated, message: t('Form-Webhook-Einstellungen übernommen.') });
  };
  return <div style={{ margin: '0.5rem 0', padding: '0.65rem', border: '1px solid #dbeafe', borderRadius: 6, background: '#fff' }}><div style={{ fontSize: '0.72rem', color: '#475569', marginBottom: '0.35rem' }}>{t('Webhook-Einstellungen für dieses Formular')}</div><div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.25rem' }}>{visibleKeys && visibleKeys.size === 0 ? <div style={{ color: '#64748b', fontSize: '0.78rem' }}>{t('Keine global aktivierten Webhooks.')}</div> : formSettingsFields(schemaProperties(contribution.propertySchema), draft, (key, value) => setDraft((current) => ({ ...current, [key]: value })), visibleKeys)}</div><button className="btn btn-secondary" type="button" disabled={disabled} onClick={apply} style={{ marginTop: '0.5rem' }}>{t('Form-Einstellungen übernehmen')}</button></div>;
}

const API = `${API_BASE_URL}/plugins`;
/** With an open session the server uses the stored form, so only the values travel. */
const actionBody = (context: PluginActionContext) => JSON.stringify(context.sessionId ? { ...context, form: undefined } : context);

function slotLabel(slot: PluginSlotName): string {
  if (slot === 'designer') return t('Plugin Designer');
  if (slot === 'runtime') return t('Plugin-Aktionen');
  if (slot === 'form') return t('Formular-Aktionen');
  if (slot === 'dataProvider') return t('Datenanbieter');
  return t('Plugin Settings');
}

export default function PluginHost({ slot, context = {}, title, scope, onResult, disabled = false, locked = false }: PluginSlotProps) {
  const [snapshot, setSnapshot] = useState<PluginSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<OfferedFile>();
  const [share, setShare] = useState<SharedLink>();
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  const [error, setError] = useState('');
  const [globalWebhookKeys, setGlobalWebhookKeys] = useState<Set<string> | undefined>(undefined);

  useEffect(() => {
    let active = true;
    fetch(API, { credentials: 'include' })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || t('Plugins konnten nicht geladen werden.'));
        return body as PluginSnapshot;
      })
      .then((body) => { if (active) setSnapshot(body); })
      .catch((reason: Error) => { if (active) setError(reason.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (slot !== 'settings' || scope !== 'form' || !snapshot) {
      setGlobalWebhookKeys(slot === 'settings' && scope === 'form' ? new Set<string>() : undefined);
      return;
    }
    let active = true;
    const pluginIds = Array.from(new Set(snapshot.contributions.filter((item) => item.extensionPoint === 'settings' && item.scope === 'form').map((item) => item.pluginId)));
    async function loadGlobalSettings() {
      const responses = await Promise.all(pluginIds.map(async (pluginId) => {
        const response = await fetch(`${API}/settings/${encodeURIComponent(pluginId)}`, { credentials: 'include' });
        if (!response.ok) return {};
        const body = await response.json() as { settings?: Record<string, unknown> };
        return body.settings || {};
      }));
      const keys = new Set<string>();
      responses.forEach((settings) => { const webhooks = objectValue(settings.webhooks); Object.entries(webhooks).forEach(([key, value]) => { if (value === true) keys.add(key); }); });
      if (active) setGlobalWebhookKeys(keys);
    }
    void loadGlobalSettings().catch(() => { if (active) setGlobalWebhookKeys(new Set<string>()); });
    return () => { active = false; };
  }, [snapshot, slot, scope]);
  const contributions = useMemo(() => (snapshot?.contributions || []).filter((item) => item.extensionPoint === slot && item.placement !== 'hidden' && (!scope || item.scope === scope || (scope === 'form' && !item.scope))), [snapshot, slot, scope]);

  // Live-reported bug (2026-09-09): a workflow deleted directly on the n8n
  // side left the "Als n8n Form konfigurieren" button claiming it was
  // still configured - clicking it then failed trying to update a
  // now-gone workflow, instead of transparently creating a fresh one. See
  // SettingsContribution.statusActionId's own doc comment (plugin-api).
  // `undefined` = not yet checked (or no statusActionId at all); a real
  // { active, checkError? } once the check completes.
  const [actionStatus, setActionStatus] = useState<Record<string, { active: boolean; checkError?: string } | undefined>>({});
  const [statusChecking, setStatusChecking] = useState<Record<string, boolean>>({});
  const checkStatus = async (contribution: PluginContribution) => {
    if (!contribution.statusActionId) return;
    setStatusChecking((current) => ({ ...current, [contribution.key]: true }));
    try {
      const response = await fetch(`${API}/actions/${encodeURIComponent(contribution.pluginId)}/${encodeURIComponent(contribution.statusActionId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: actionBody(context),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) return; // best-effort - the button just stays in its last-known/unchecked state
      const data = objectValue(result.data);
      setActionStatus((current) => ({ ...current, [contribution.key]: { active: data.active === true, ...(typeof data.checkError === 'string' ? { checkError: data.checkError } : {}) } }));
    } catch {
      // best-effort - a failed status check must never block using the
      // action button itself, only leaves the toggle in its prior state.
    } finally {
      setStatusChecking((current) => ({ ...current, [contribution.key]: false }));
    }
  };
  useEffect(() => {
    contributions.filter((contribution) => contribution.statusActionId).forEach((contribution) => { void checkStatus(contribution); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contributions]);

  const execute = async (contribution: PluginContribution) => {
    if (!contribution.actionId) return;
    setBusy(contribution.key);
    setMessage('');
    setError('');
    try {
      const response = await fetch(`${API}/actions/${encodeURIComponent(contribution.pluginId)}/${encodeURIComponent(contribution.actionId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: actionBody(context),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || result.errors?.map((item: { message: string }) => item.message).join(', ') || t('Plugin-Aktion fehlgeschlagen.'));
      const messages = [...(Array.isArray(result.notices) ? result.notices : []), ...(Array.isArray(result.warnings) ? result.warnings : []), ...(Array.isArray(result.errors) ? result.errors.map((item: { message: string; path?: string }) => ({ ...item, severity: 'error' as const })) : [])];
      if (result.stop === true && !messages.some((item: { severity: string }) => item.severity === 'error')) messages.push({ severity: 'error', message: result.stopMessage || t('Plugin hat den Vorgang angehalten.') });
      if (result.data || messages.length > 0 || result.message) onResult?.({ data: result.data, message: result.message, messages, stop: result.stop === true });
      if (result.download && typeof result.download.base64 === 'string') setFile(offerDownload(result.download));
      setShare(shareLink(result.share));
      setMessage(result.message || t('Plugin-Aktion ausgeführt.'));
      // A successful actionId run just (re-)provisioned the resource -
      // reflect that immediately rather than waiting for a second
      // statusActionId round-trip against `context`, which may still hold
      // the pre-update form for a render cycle (onResult's effect on the
      // parent's own state hasn't necessarily landed back in this
      // component's `context` prop yet).
      if (contribution.statusActionId) setActionStatus((current) => ({ ...current, [contribution.key]: { active: true } }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Plugin-Aktion fehlgeschlagen.'));
    } finally {
      setBusy('');
    }
  };

  if (loading || error || contributions.length === 0) {
    if (error) return <div style={{ color: '#b91c1c', fontSize: '0.78rem', padding: '0.5rem 0' }}>{error}</div>;
    return null;
  }

  return (
    <section className="plugin-host-slot" style={{ margin: '0.75rem 0', padding: '0.75rem', border: '1px solid #dbeafe', borderRadius: '8px', background: '#f8fbff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <strong style={{ fontSize: '0.78rem', color: '#1e3a8a' }}>{title || slotLabel(slot)}</strong>
        {slot === 'designer' && snapshot?.host && <span style={{ fontSize: '0.68rem', color: '#64748b' }}>Host API {snapshot.host.apiVersion}</span>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
        {contributions.map((contribution) => {
          const action = Boolean(contribution.actionId) && ['settings', 'runtime', 'form'].includes(slot);
          return <div key={contribution.key} style={{ flex: slot === 'runtime' ? '0 0 auto' : '1 1 100%' }}>
            {/* Real, live-reported bug fixed here (2026-09-08): was also
                gated on `submission.mode === 'workflow' && submission.
                providerId === 'n8n'` ("isN8nForm") - a circular dependency,
                since that state is only ever REACHED by using the "submit"
                toggle that lives INSIDE this very panel. A form with only
                lifecycle hooks active (submit off, providerId back to
                'ehrbase') also lost access to its own already-configured
                switches entirely. This contribution is already n8n's own
                form-scoped settings panel (filtered by `contribution.scope
                === 'form'` above) - nothing more to gate it behind; a
                brand-new form with nothing provisioned yet must be able to
                see it too, to turn anything on in the first place. */}
            {slot === 'settings' && contribution.scope === 'form' && contribution.formSettingsPath && <FormSettingsEditor context={context} contribution={contribution} visibleKeys={globalWebhookKeys} onResult={onResult} disabled={disabled || Boolean(busy)} />}
            {action && contribution.statusActionId ? (() => {
              const status = actionStatus[contribution.key];
              const checking = Boolean(statusChecking[contribution.key]);
              const running = busy === contribution.key;
              // Toggle click always re-runs the SAME actionId (the plugin's
              // own action decides what that means - for n8n's provision
              // action, "off" -> create fresh, "on" -> update in place,
              // including transparently re-creating when the stored
              // workflowId turned out to be deleted server-side). This is a
              // status-reflecting affordance, not yet a symmetric on/off
              // control - there's no "tear down the integration" action to
              // switch to when already on, only re-provisioning either way.
              return (
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: running || disabled ? 'default' : 'pointer' }}>
                  <span style={{ position: 'relative', width: 42, height: 24, display: 'inline-flex', flexShrink: 0 }}>
                    <input type="checkbox" checked={status?.active === true} disabled={running || disabled} onChange={() => void execute(contribution)} style={{ opacity: 0, width: 0, height: 0 }} />
                    <span aria-hidden="true" style={{ position: 'absolute', inset: 0, borderRadius: 999, background: running || checking ? '#93c5fd' : status?.active === true ? '#2563eb' : '#cbd5e1', transition: 'background 0.15s ease' }}>
                      <span style={{ position: 'absolute', top: 3, left: status?.active === true ? 21 : 3, width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left 0.15s ease' }} />
                    </span>
                  </span>
                  <span style={{ fontSize: '0.8rem', color: '#1e293b' }}>
                    {running ? t('Wird ausgeführt…') : contribution.label || contribution.key}
                    {!running && status !== undefined && (
                      <span style={{ marginLeft: '0.4rem', color: status.active ? '#15803d' : '#64748b' }}>
                        {status.active ? t('(aktiv)') : t('(nicht konfiguriert)')}
                      </span>
                    )}
                  </span>
                  {status?.checkError && <span title={status.checkError} style={{ color: '#b45309', fontSize: '0.75rem' }}>⚠</span>}
                </label>
              );
            })() : action ? <button className="btn btn-secondary" type="button" disabled={Boolean(busy) || disabled || (locked && !contribution.readsOnly)} onClick={() => void execute(contribution)}>
              {busy === contribution.key ? t('Wird ausgeführt…') : contribution.label || contribution.key}
            </button> : <span className="badge badge-draft" title={contribution.propertySchema ? JSON.stringify(contribution.propertySchema) : contribution.key}>
              {contribution.label || contribution.panelId || contribution.providerId || contribution.key}
            </span>}
          </div>;
        })}
      </div>
      {message && <div style={{ color: '#15803d', fontSize: '0.75rem', marginTop: '0.5rem' }}>{message}{file?.viewable && <> <a href={file.url} target="_blank" rel="noreferrer">{file.fileName} {t('öffnen')}</a></>}</div>}
      {share && <SharedLinkField key={share.url} link={share} />}
      {error && <div style={{ color: '#b91c1c', fontSize: '0.75rem', marginTop: '0.5rem' }}>{error}</div>}
    </section>
  );
}
