import { currentLocale, t as translate } from 'core';
import { useAuth } from '../App';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, BarChart3, CheckCircle2, ExternalLink, FileStack, LayoutPanelTop, Layers, PenSquare, RefreshCw, Search, UsersRound } from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import './studio.css';

function Resource({ to, ...props }: { to: string; className: string; title?: string; children: React.ReactNode }) {
  return useAuth().permissions.includes('form.design') ? <Link to={to} {...props} /> : <span {...props} />;
}

type Usage = { sessions: number; submitted: number; inProgress: number; patients: number; lastUsedAt: string | null };
type LiveForm = {
  id: string; parentId: string; name: string; version: string; kind: 'composition' | 'section'; publishedAt: string;
  sections: Array<{ id: string; name: string; version: string; status: string; kind?: 'composition' | 'section' }>;
  templates: Array<{ templateId: string; version?: string }>;
  widgets: Array<{ id: string; name: string; enabled: boolean; aql?: string }>;
  usedBy: Array<{ id: string; name: string; version: string }>;
  usage: Usage;
};
type Overview = { forms: LiveForm[]; totals: { liveForms: number; liveSections: number; sessions: number; submitted: number; patients: number; templates: number } };
type Sort = 'recent' | 'usage' | 'name';

const number = new Intl.NumberFormat(currentLocale());
const relative = new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' });
/** "vor 3 Tagen" - the dashboard cares about recency, not the exact timestamp. */
function sinceText(iso: string | null, now = Date.now()): string {
  if (!iso) return translate('noch nie genutzt');
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const steps: Array<[Intl.RelativeTimeFormatUnit, number]> = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of steps) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return translate('gerade eben');
}
const dateText = (iso: string) => new Date(iso).toLocaleDateString(currentLocale());

function Kpi({ icon, tone, value, label }: { icon: React.ReactNode; tone?: string; value: string; label: string }) {
  return <div className="studio-kpi"><span className={`studio-kpi-icon${tone ? ` ${tone}` : ''}`}>{icon}</span><div><strong>{value}</strong><span>{label}</span></div></div>;
}

function Dependencies({ form }: { form: LiveForm }) {
  const none = <span className="studio-muted">{translate('keine')}</span>;
  return <dl className="live-deps">
    {form.kind === 'composition' && <><dt>{translate('Bausteine')}</dt><dd>{form.sections.length ? form.sections.map((section) => <span key={section.id} className={`studio-chip${section.status === 'published' ? '' : ' is-warning'}`} title={`${section.kind === 'composition' ? translate('Eingebettetes Formular') : translate('Baustein')}${section.status === 'published' ? '' : ` · Status: ${section.status}`}`}>{section.kind === 'composition' ? <LayoutPanelTop size={12} /> : <Layers size={12} />}{section.name}<small>v{section.version}</small></span>) : none}</dd></>}
    <dt>Templates</dt><dd>{form.templates.length ? form.templates.map((template) => <Resource key={template.templateId} to={`/templates?id=${encodeURIComponent(template.templateId)}`} className="studio-chip"><FileStack size={12} />{template.templateId}</Resource>) : none}</dd>
    {form.kind === 'composition' && <><dt>Widgets</dt><dd>{form.widgets.length ? form.widgets.map((widget) => <Resource key={widget.id} to={`/widgets?id=${encodeURIComponent(widget.id)}`} className={`studio-chip${widget.enabled ? '' : ' is-warning'}`} title={widget.aql ? `AQL: ${widget.aql}` : undefined}><BarChart3 size={12} />{widget.name}{!widget.enabled && <small>{translate('inaktiv')}</small>}</Resource>) : none}</dd></>}
    {form.usedBy.length > 0 && <><dt>{translate('Eingebettet in')}</dt><dd>{form.usedBy.map((user) => <span key={user.id} className="studio-chip"><LayoutPanelTop size={12} />{user.name}<small>v{user.version}</small></span>)}</dd></>}
  </dl>;
}

function UsagePanel({ usage }: { usage: Usage }) {
  const done = usage.sessions ? Math.round((usage.submitted / usage.sessions) * 100) : 0;
  const open = usage.sessions ? Math.round((usage.inProgress / usage.sessions) * 100) : 0;
  return <div className="live-usage">
    <div className="live-usage-grid">
      <div><strong>{number.format(usage.sessions)}</strong><span>{translate('Sitzungen')}</span></div>
      <div><strong>{number.format(usage.submitted)}</strong><span>{translate('abgeschlossen')}</span></div>
      <div><strong>{number.format(usage.inProgress)}</strong><span>{translate('in Arbeit')}</span></div>
      <div><strong>{number.format(usage.patients)}</strong><span>{translate('Patienten')}</span></div>
    </div>
    <div>
      <div className="live-bar" aria-label={translate('{done} % abgeschlossen', { done })}><span className="live-bar-done" style={{ width: `${done}%` }} /><span className="live-bar-open" style={{ width: `${open}%` }} /></div>
      <div className="live-bar-legend"><span>{done} {translate('% abgeschlossen')}</span><span>{sinceText(usage.lastUsedAt)}</span></div>
    </div>
  </div>;
}

export default function LiveForms() {
  const { permissions } = useAuth();
  useDocumentTitle(translate('Live-Formulare'));
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');

  const load = async () => {
    setLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/forms/live-overview`, { credentials: 'include' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || translate('Live-Übersicht konnte nicht geladen werden.'));
      setOverview(body as Overview); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : translate('Live-Übersicht konnte nicht geladen werden.')); } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const needle = query.trim().toLowerCase();
  const matches = (form: LiveForm) => !needle || [form.name, ...form.templates.map((t) => t.templateId), ...form.sections.map((s) => s.name), ...form.widgets.map((w) => w.name)].some((text) => text.toLowerCase().includes(needle));
  const sorted = (list: LiveForm[]) => [...list].sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'usage' ? b.usage.sessions - a.usage.sessions : (b.usage.lastUsedAt || '').localeCompare(a.usage.lastUsedAt || '')));
  const compositions = useMemo(() => sorted((overview?.forms || []).filter((form) => form.kind === 'composition' && matches(form))), [overview, needle, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => sorted((overview?.forms || []).filter((form) => form.kind === 'section' && matches(form))), [overview, needle, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const totals = overview?.totals;
  const rate = totals?.sessions ? Math.round((totals.submitted / totals.sessions) * 100) : 0;

  return <div className="studio-page">
    <div className="studio-head">
      <div><h1>{translate('Live-Formulare')}</h1><p>{translate('Was gerade veröffentlicht ist, woraus es besteht und wie oft es genutzt wird.')}</p></div>
      <div className="studio-actions">
        <button className="btn btn-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} /> {translate('Aktualisieren')}</button>
        {permissions.includes('form.design') && <Link className="btn" to="/forms"><PenSquare size={15} /> {translate('Formulare bearbeiten')}</Link>}
      </div>
    </div>

    {error && <div className="studio-error" role="alert">{error}</div>}

    <div className="studio-kpis">
      <Kpi icon={<LayoutPanelTop size={18} />} value={totals ? number.format(totals.liveForms) : '–'} label={totals?.liveSections === 1 ? translate('Live-Formulare · 1 Baustein') : translate('Live-Formulare · {count} Bausteine', { count: totals ? number.format(totals.liveSections) : '–' })} />
      <Kpi icon={<Activity size={18} />} tone="is-blue" value={totals ? number.format(totals.sessions) : '–'} label={translate('Sitzungen gesamt')} />
      <Kpi icon={<CheckCircle2 size={18} />} tone="is-green" value={totals ? `${rate} %` : '–'} label={translate('abgeschlossen ({value})', { value: totals ? number.format(totals.submitted) : '–' })} />
      <Kpi icon={<UsersRound size={18} />} tone="is-amber" value={totals ? number.format(totals.patients) : '–'} label={translate('Patienten')} />
      <Kpi icon={<FileStack size={18} />} value={totals ? number.format(totals.templates) : '–'} label={translate('openEHR-Templates im Einsatz')} />
    </div>

    <section className="studio-panel">
      <div className="studio-panel-head">
        <div><h2>{translate('Veröffentlichte Formulare')}</h2><small>{compositions.length === 1 ? translate('1 Formular') : translate('{count} Formulare', { count: compositions.length })}</small></div>
        <div className="studio-actions">
          <label className="studio-search"><Search size={14} /><input aria-label={translate('Live-Formulare durchsuchen')} placeholder={translate('Formular, Template, Widget …')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <select className="studio-select" aria-label={translate('Sortierung')} value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
            <option value="recent">{translate('Zuletzt genutzt')}</option><option value="usage">{translate('Meistgenutzt')}</option><option value="name">Name A–Z</option>
          </select>
        </div>
      </div>
      {loading && !overview ? <div className="studio-empty">{translate('Lädt …')}</div>
        : compositions.length === 0 ? <div className="studio-empty"><LayoutPanelTop size={36} /><div>{needle ? translate('Kein Live-Formular passt zu „{query}“.', { query }) : translate('Noch kein Formular veröffentlicht.')}</div>{!needle && <div style={{ marginTop: '.75rem' }}><Link className="btn btn-secondary" to="/forms">{translate('Zu den Formularen')}</Link></div>}</div>
        : <div className="live-list">{compositions.map((form) => <article key={form.id} className="live-card">
          <div>
            <div className="live-card-title"><h3>{form.name}</h3><span className="studio-status is-live">Live</span><span className="studio-chip">v{form.version}</span></div>
            <div className="live-card-meta">{translate('Veröffentlicht am')} {dateText(form.publishedAt)} · {form.sections.length === 1 ? translate('1 Baustein') : translate('{count} Bausteine', { count: form.sections.length })} · {form.templates.length} {form.templates.length === 1 ? 'Template' : 'Templates'}</div>
            <Dependencies form={form} />
          </div>
          <div className="live-usage-wrap" style={{ display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
            <UsagePanel usage={form.usage} />
            <div className="live-card-actions" style={{ paddingLeft: '1.25rem' }}>
              <Link className="btn btn-secondary" to={`/compositions/${form.id}`} target="_blank"><ExternalLink size={14} /> {translate('Öffnen')}</Link>
              {permissions.includes('form.design') && <Link className="btn btn-secondary" to="/forms"><PenSquare size={14} /> {translate('Bearbeiten')}</Link>}
            </div>
          </div>
        </article>)}</div>}
    </section>

    {sections.length > 0 && <section className="studio-panel">
      <div className="studio-panel-head"><div><h2>{translate('Bausteine im Einsatz')}</h2><small>{translate('Veröffentlichte Bausteine und wo sie stecken')}</small></div></div>
      <div style={{ overflowX: 'auto' }}>
        <table className="studio-table">
          <thead><tr><th>{translate('Baustein')}</th><th>Templates</th><th>{translate('Eingebettet in')}</th><th className="num">{translate('Sitzungen')}</th><th className="num">{translate('Abgeschlossen')}</th><th className="num">{translate('Zuletzt')}</th></tr></thead>
          <tbody>{sections.map((form) => <tr key={form.id}>
            <td><strong>{form.name}</strong> <span className="studio-muted">v{form.version}</span></td>
            <td><div className="chips">{form.templates.length ? form.templates.map((template) => <Resource key={template.templateId} to={`/templates?id=${encodeURIComponent(template.templateId)}`} className="studio-chip"><FileStack size={12} />{template.templateId}</Resource>) : <span className="studio-muted">–</span>}</div></td>
            <td><div className="chips">{form.usedBy.length ? form.usedBy.map((user) => <span key={user.id} className="studio-chip">{user.name}</span>) : <span className="studio-muted">{translate('nur direkt')}</span>}</div></td>
            <td className="num">{number.format(form.usage.sessions)}</td>
            <td className="num">{number.format(form.usage.submitted)}</td>
            <td className="num">{sinceText(form.usage.lastUsedAt)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>}
  </div>;
}
