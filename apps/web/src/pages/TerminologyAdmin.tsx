import { collectRuntimeFields, t as translate } from 'core';
import { useDraftGuard, useGuardedExit } from '../hooks/useDraftGuard';
import { useRef, useEffect, useState } from 'react';
import { Tags, Plus, Trash2, Send, Archive } from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { useAuth } from '../App';
import { ExternalTerminologies } from '../components/ExternalTerminologies';
import { TerminologySources } from '../components/TerminologySources';

interface TerminologyProviderSummary { id: string; displayName: string; capabilities: string[]; }
interface CustomTerminologySummary {
  terminologyId: string; bindingId: string; bindingVersion?: string; label: string;
  namespace?: string; status: 'draft' | 'published' | 'retired'; conceptCount?: number; revision: string;
}
interface TerminologyConcept { namespace: string; namespaceVersion?: string; code: string; display?: string; definition?: string; active?: boolean; }

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || translate('Anfrage fehlgeschlagen ({status})', { status: response.status }));
  return body as T;
}

const emptyDraft = { code: '', display: '', definition: '' };

type LibraryForm = {
  id: string; name: string; version: string; status: string;
  canonical_json?: Parameters<typeof collectRuntimeFields>[0];
};

function CatalogUsage({ provider, catalog }: { provider: string; catalog: CustomTerminologySummary }) {
  const [matches, setMatches] = useState<LibraryForm[]>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  async function check() {
    setFailed(false);
    setLoading(true);
    try {
      const forms = await request<LibraryForm[]>('/forms');
      setMatches(forms.filter(form => form.status !== 'deleted' && form.canonical_json?.layout &&
        collectRuntimeFields(form.canonical_json).some(field => field.codeMappings?.terminologies?.some(option =>
          option.providerId === provider && (option.bindingId
            ? option.bindingId === catalog.bindingId
            : !!catalog.namespace && option.namespace === catalog.namespace)))));
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }
  return <div className="term-usage">
    <button className="btn btn-secondary" type="button" disabled={loading} onClick={check}>{translate('Verwendung in Formularen prüfen')}</button>
    {loading ? <p role="status">{translate('Suche in Formularfeldern …')}</p>
      : failed ? <p role="alert">{translate('Verwendung konnte nicht geprüft werden.')}</p>
      : matches?.length ? <ul>{matches.map(form => <li key={form.id}>{form.name} · v{form.version}</li>)}</ul>
      : matches && <p>{translate('Keine direkte Feldbindung gefunden.')}</p>}
  </div>;
}

/**
 * "Eigene Terminologien" management screen - CRUD + lifecycle (draft →
 * published → retired) for self-authored code lists, talking exclusively to
 * the generic, provider-agnostic `/api/terminology/manage/*` routes
 * (apps/api/src/routes/terminologyRoutes.ts). Deliberately imports nothing
 * HAPI/FHIR-specific: which providers show up here (only ones whose
 * `capabilities` include `'manage'`) and what a terminology's identity
 * looks like (`CustomTerminologySummary` - packages/core/terminology) is
 * entirely provider-supplied. See TerminologyBindingEditor in
 * FormBuilder.tsx for how a field then gets bound to one of these.
 */
export default function TerminologyAdmin() {
  useDocumentTitle(translate('Terminologien'));
  const { permissions } = useAuth();
  const canPublish = permissions.includes('terminology.publish');

  const [providers, setProviders] = useState<TerminologyProviderSummary[]>([]);
  const [providerId, setProviderId] = useState('');
  const [terminologies, setTerminologies] = useState<CustomTerminologySummary[]>([]);
  const [selected, setSelected] = useState<CustomTerminologySummary | null>(null);
  const [concepts, setConcepts] = useState<TerminologyConcept[]>([]);
  const [draft, setDraft] = useState(emptyDraft);
  const [newId, setNewId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const lists = useRef(0);
  const selections = useRef(0);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [imports, setImports] = useState(0);
  const editing = Object.values(draft).some(Boolean);
  const dirty = editing || !!(newId || newLabel);
  useDraftGuard(dirty, busy, undefined);
  const leave = useGuardedExit();
  function change(action: () => void) {
    if (busy) return;
    if (dirty && leave) leave(() => { setNewId(''); setNewLabel(''); setDraft(emptyDraft); action(); });
    else action();
  }
  const matches = (query: string, ...parts: (string | undefined)[]) =>
    parts.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const catalogs = terminologies.filter(t => matches(search, t.label, t.terminologyId, t.bindingId));
  const results = concepts.filter(c => matches(filter, c.code, c.display, c.definition));

  const manageProviders = providers.filter((provider) => provider.capabilities.includes('manage'));

  useEffect(() => {
    request<TerminologyProviderSummary[]>('/terminology/providers')
      .then(setProviders)
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  useEffect(() => {
    if (!providerId && manageProviders.length > 0) setProviderId(manageProviders[0].id);
  }, [providers]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTerminologies = async (pid: string): Promise<CustomTerminologySummary[]> => {
    const epoch = ++lists.current;
    try {
      const list = await request<CustomTerminologySummary[]>(`/terminology/manage/terminologies?provider=${encodeURIComponent(pid)}`);
      if (epoch !== lists.current) return [];
      setTerminologies(list);
      return list;
    } catch (reason) { if (epoch === lists.current) setError(reason instanceof Error ? reason.message : String(reason)); return []; }
  };
  useEffect(() => { if (providerId) void loadTerminologies(providerId); }, [providerId]);

  const selectTerminology = async (summary: CustomTerminologySummary) => {
    const epoch = ++selections.current;
    setSelected(summary); setError(''); setNotice(''); setDraft(emptyDraft);
    setFilter(''); setReady(false); setLoading(true); setConcepts([]);
    try {
      const values = await request<TerminologyConcept[]>(`/terminology/manage/terminologies/${encodeURIComponent(summary.terminologyId)}/concepts?provider=${encodeURIComponent(providerId)}`);
      if (epoch === selections.current) { setConcepts(values); setReady(true); }
    } catch (reason) {
      if (epoch === selections.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (epoch === selections.current) setLoading(false); }
  };

  /**
   * Reloads the sidebar list and re-selects `terminologyId` from that fresh
   * response, rather than patching the previous `selected` object by hand -
   * found live (2026-09-04): `upsertConcept`/`removeConcept`'s PUT/DELETE
   * responses are only `{ revision }` (see TerminologyProvider.manage's own
   * contract, packages/core/src/terminology/index.ts), never a full
   * CustomTerminologySummary. Editing a concept on an already-published/
   * retired version implicitly opens a new draft version server-side
   * (resolveMutableDraft in manage.ts) - patching just `revision` onto the
   * stale `selected` silently kept its old, now-wrong `status`/
   * `bindingVersion`/`conceptCount` on screen even though the concepts
   * table itself (fetched fresh) already showed the new version's data, a
   * real split-brain confirmed live. `publish`/`retire` don't need this -
   * their own POST responses already are full, fresh summaries.
   */
  const refreshSelected = async (terminologyId: string) => {
    const list = await loadTerminologies(providerId);
    const fresh = list.find((item) => item.terminologyId === terminologyId);
    if (fresh) await selectTerminology(fresh);
    else { setSelected(null); setConcepts([]); setReady(false); }
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };

  const createTerminology = () => run(async () => {
    if (!newId.trim() || !newLabel.trim()) { setError(translate('Id und Anzeigename sind erforderlich.')); return; }
    const summary = await request<CustomTerminologySummary>(`/terminology/manage/terminologies?provider=${encodeURIComponent(providerId)}`, { method: 'POST', body: JSON.stringify({ id: newId, label: newLabel }) });
    setNewId(''); setNewLabel('');
    await loadTerminologies(providerId);
    await selectTerminology(summary);
    setNotice(translate('Terminologie "{label}" angelegt (Entwurf).', { label: summary.label }));
  });

  const saveConcept = () => run(async () => {
    if (!selected || !draft.code.trim()) return;
    const terminologyId = selected.terminologyId;
    await request<{ revision: string }>(`/terminology/manage/terminologies/${encodeURIComponent(terminologyId)}/concepts?provider=${encodeURIComponent(providerId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        concept: { namespace: selected.namespace || '', code: draft.code.trim(), display: draft.display.trim() || undefined, definition: draft.definition.trim() || undefined },
        expectedRevision: selected.revision,
      }),
    });
    setDraft(emptyDraft);
    await refreshSelected(terminologyId);
    setNotice(translate('Konzept "{code}" gespeichert.', { code: draft.code }));
  });

  const removeConcept = (code: string) => run(async () => {
    if (!selected) return;
    const terminologyId = selected.terminologyId;
    await request<{ revision: string }>(`/terminology/manage/terminologies/${encodeURIComponent(terminologyId)}/concepts/${encodeURIComponent(code)}?provider=${encodeURIComponent(providerId)}&expectedRevision=${encodeURIComponent(selected.revision)}`, { method: 'DELETE' });
    await refreshSelected(terminologyId);
  });

  const publish = () => run(async () => {
    if (!selected) return;
    const summary = await request<CustomTerminologySummary>(`/terminology/manage/terminologies/${encodeURIComponent(selected.terminologyId)}/publish?provider=${encodeURIComponent(providerId)}`, { method: 'POST' });
    await loadTerminologies(providerId);
    // selectTerminology (not just setSelected) - found live (2026-09-04):
    // publish/retire can change which version is now "current"
    // (currentVersion() in manage.ts falls back to a different resource
    // once none is left in draft), and the previously loaded `concepts`
    // array belongs to whatever version was selected before this call. Not
    // refetching left the concepts table silently showing a stale/wrong
    // version's concepts under the new version's own label - confirmed via
    // a real retire (v2 -> back to v1) showing v2's 3 concepts mislabeled
    // as v1's, which only has 2.
    await selectTerminology(summary);
    setNotice(translate('Version {bindingVersion} veröffentlicht - ab jetzt unveränderlich. Weitere Bearbeitung öffnet automatisch eine neue Entwurfsversion.', { bindingVersion: summary.bindingVersion }));
  });

  const retire = () => run(async () => {
    if (!selected || !selected.bindingVersion) return;
    const summary = await request<CustomTerminologySummary>(`/terminology/manage/terminologies/${encodeURIComponent(selected.terminologyId)}/retire?provider=${encodeURIComponent(providerId)}`, { method: 'POST', body: JSON.stringify({ version: selected.bindingVersion }) });
    await loadTerminologies(providerId);
    // See the matching comment in publish() above - same stale-concepts bug.
    await selectTerminology(summary);
    setNotice(translate('Version zurückgezogen - bleibt für bereits gebundene Formulare lesbar, aber nicht mehr neu wählbar.'));
  });

  const isDraft = selected?.status === 'draft';

  return (
    <div className="term-page" style={{ maxWidth: '1100px', margin: '0 auto' }}>
      <h1 style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: '0 0 0.3rem' }}><Tags size={22} /> {translate('Terminologien')}</h1>
      <p style={{ color: '#64748b', fontSize: '0.88rem', margin: '0 0 1.25rem' }}>
        {translate('Codelisten für Auswahl- und Suchfelder bearbeiten und als feste Version veröffentlichen.')}
      </p>

          {error && <div role="alert" className="card" style={{ padding: '0.75rem 1rem', marginBottom: '1rem', color: '#b91c1c', background: '#fee2e2', border: '1px solid #fecaca' }}>{error}</div>}
      {permissions.includes('terminology.manage') && <>
        <ExternalTerminologies key={imports} canUpload={canPublish} />
        <TerminologySources canImport={canPublish} onImported={() => setImports((count) => count + 1)} />
      </>}
      {manageProviders.length === 0 && (
        <div className="card" style={{ padding: '1rem', color: '#64748b' }}>
          {translate('Kein Terminologie-Provider mit Verwaltungsfähigkeit ("manage") registriert - ist ein Terminologie-Plugin (z. B. HAPI Terminologie-Server) installiert und aktiviert?')}
        </div>
      )}

      {manageProviders.length > 0 && (
        <>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.85rem', marginBottom: '1rem', maxWidth: '24rem' }}>
            Provider
            <select className="form-input" disabled={busy} value={providerId} onChange={e => {
              const next = e.target.value;
              change(() => {
                ++lists.current; ++selections.current;
                setSearch(''); setError(''); setNotice(''); setTerminologies([]);
                setProviderId(next); setSelected(null); setConcepts([]); setReady(false); setLoading(false);
              });
            }}>
              {manageProviders.map((provider) => <option key={provider.id} value={provider.id}>{provider.displayName}</option>)}
            </select>
          </label>


          {notice && <div className="card" style={{ padding: '0.75rem 1rem', marginBottom: '1rem', color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0' }}>{notice}</div>}

          <div className="term-grid" style={{ display: 'grid', gap: '1.25rem', alignItems: 'start' }}>
            <div className="card" style={{ padding: '1rem' }}>
              <div style={{ fontWeight: 600, marginBottom: '0.6rem' }}>{translate('Eigene Terminologien')}</div>
              <input className="form-input" type="search" aria-label={translate('Kataloge durchsuchen')} placeholder={translate('Katalog suchen …')} value={search} onChange={e => setSearch(e.target.value)} />
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                {catalogs.map((item) => (
                  <li key={item.terminologyId}>
                    <button
                      type="button"
                      disabled={busy} aria-pressed={selected?.terminologyId === item.terminologyId} onClick={() => change(() => void selectTerminology(item))}
                      style={{
                        width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid transparent',
                        background: selected?.terminologyId === item.terminologyId ? '#eef2ff' : 'transparent', cursor: 'pointer',
                      }}
                    >
                      <div style={{ fontWeight: 500 }}>{item.label}</div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        {item.status === 'draft' ? translate('Entwurf') : item.status === 'published' ? translate('Veröffentlicht · v{bindingVersion}', { bindingVersion: item.bindingVersion }) : translate('Zurückgezogen · v{bindingVersion}', { bindingVersion: item.bindingVersion })}
                        {typeof item.conceptCount === 'number' ? translate(' · {conceptCount} Konzepte', { conceptCount: item.conceptCount }) : ''}
                      </div>
                    </button>
                  </li>
                ))}
                {!!terminologies.length && !catalogs.length && <li>{translate('Keine Treffer')}</li>}
                {terminologies.length === 0 && <li style={{ color: '#94a3b8', fontSize: '0.82rem', padding: '0.3rem 0.6rem' }}>{translate('Noch keine eigenen Terminologien.')}</li>}
              </ul>
              <div style={{ borderTop: '1px solid #e2e8f0', marginTop: '0.75rem', paddingTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <input disabled={busy} className="form-input" placeholder={translate('id, z. B. interne-medikamentenliste')} value={newId} onChange={(e) => setNewId(e.target.value)} />
                <input disabled={busy} className="form-input" placeholder={translate('Anzeigename')} value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
                <button type="button" className="btn btn-secondary" disabled={busy || editing} onClick={() => void createTerminology()} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', justifyContent: 'center' }}>
                  <Plus size={16} /> {translate('Neue Terminologie')}
                </button>
              </div>
            </div>

            <div className="card" style={{ padding: '1rem', minHeight: '20rem' }}>
              {!selected && <div style={{ color: '#94a3b8' }}>{translate('Terminologie auswählen oder neu anlegen.')}</div>}
              {selected && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '1.05rem' }}>{selected.label}</div>
                      <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                        <code>{selected.bindingId}</code> · {selected.status === 'draft' ? translate('Entwurf (bearbeitbar)') : selected.status === 'published' ? translate('Veröffentlicht, unveränderlich (v{bindingVersion})', { bindingVersion: selected.bindingVersion }) : translate('Zurückgezogen (v{bindingVersion})', { bindingVersion: selected.bindingVersion })}
                      </div>
                    </div>
                    {canPublish && isDraft && (
                      <button type="button" className="btn" disabled={!ready || editing || busy || concepts.length === 0} onClick={() => void publish()} title={concepts.length === 0 ? translate('Mindestens ein Konzept erforderlich') : undefined} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Send size={15} /> {translate('Veröffentlichen')}
                      </button>
                    )}
                    {canPublish && selected.status === 'published' && (
                      <button type="button" className="btn btn-secondary" disabled={!ready || editing || busy} onClick={() => void retire()} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Archive size={15} /> {translate('Zurückziehen')}
                      </button>
                    )}
                  </div>

                  {permissions.includes('form.execute') && <CatalogUsage
                    key={JSON.stringify([providerId, selected.terminologyId, selected.revision])}
                    provider={providerId} catalog={selected} />}
                  {loading && <p role="status">{translate('Konzepte werden geladen …')}</p>}
                  {ready && <>
                  <input className="form-input" type="search" aria-label={translate('Konzepte durchsuchen')} placeholder={translate('Code oder Text suchen …')} value={filter} onChange={e => setFilter(e.target.value)} />
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>
                        <th style={{ padding: '0.35rem' }}>Code</th>
                        <th style={{ padding: '0.35rem' }}>{translate('Anzeigetext')}</th>
                        <th style={{ padding: '0.35rem' }}>Definition</th>
                        <th style={{ padding: '0.35rem' }} />
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((concept) => (
                        <tr key={concept.code} style={{ borderBottom: '1px solid #f1f5f9', opacity: concept.active === false ? 0.6 : 1 }}>
                          <td style={{ padding: '0.35rem', fontFamily: 'monospace' }}>{concept.code}{concept.active === false ? translate(' (inaktiv)') : ''}</td>
                          <td style={{ padding: '0.35rem' }}>{concept.display}</td>
                          <td style={{ padding: '0.35rem', color: '#64748b' }}>{concept.definition}</td>
                          <td style={{ padding: '0.35rem' }}>
                            <button type="button" title={translate('Konzept entfernen')} disabled={editing || busy} onClick={() => void removeConcept(concept.code)} style={{ border: 0, background: 'transparent', color: '#b91c1c', cursor: 'pointer' }}><Trash2 size={15} /></button>
                          </td>
                        </tr>
                      ))}
                      {results.length === 0 && <tr><td colSpan={4} style={{ padding: '0.5rem', color: '#94a3b8' }}>{concepts.length ? translate('Keine Treffer') : translate('Noch keine Konzepte.')}</td></tr>}
                    </tbody>
                  </table>

                  <div className="term-add" style={{ display: 'grid', gap: '0.4rem', marginTop: '0.75rem' }}>
                    <input disabled={busy} className="form-input" placeholder="Code" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} />
                    <input disabled={busy} className="form-input" placeholder={translate('Anzeigetext')} value={draft.display} onChange={(e) => setDraft({ ...draft, display: e.target.value })} />
                    <input disabled={busy} className="form-input" placeholder="Definition (optional)" value={draft.definition} onChange={(e) => setDraft({ ...draft, definition: e.target.value })} />
                    <button type="button" className="btn" disabled={busy || !draft.code.trim()} onClick={() => void saveConcept()}>{translate('+ Konzept')}</button>
                  </div>
                  </>}
                  {!isDraft && (
                    <p style={{ marginTop: '0.4rem', fontSize: '0.78rem', color: '#94a3b8' }}>
                      {selected.status === 'published'
                        ? translate('Diese Version ist bereits veröffentlicht und unveränderlich - das Speichern eines Konzepts öffnet automatisch eine neue Entwurfsversion darauf, statt sie zu überschreiben.')
                        : translate('Diese Version ist zurückgezogen - das Speichern eines Konzepts öffnet automatisch eine neue Entwurfsversion.')}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
