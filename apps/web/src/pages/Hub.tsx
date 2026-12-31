import { currentLocale, t } from 'core';
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, BedDouble, Boxes, ClipboardCheck, GlassWater, HeartPulse, House, LayoutList, Moon, PackageOpen, RefreshCw, Search, ShieldAlert, Pill, Scissors, UsersRound, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { admission, basics, catalogue, example, histories, starters, localHub, type LocalHub, type LocalEntry, hubConfig, installState, loadPackage, type HubEntry, type Installed } from '../integration/hub';
import type { BundlePlan, FormBundle } from '../integration/formBundle';
import { HubSubmission } from '../components/HubSubmission';
import { PackageRequirements } from '../components/PackageRequirements';
import { BundleContentsList, BundleImportDialog } from '../components/FormBundleViews';
import './studio.css';
import './hub.css';

const [, drink, sleep] = starters;
const icons = new Map([
  [drink, GlassWater], [sleep, Moon],
  [histories[0], ShieldAlert], [histories[1], Pill], [histories[2], Scissors], [histories[3], UsersRound],
  [basics[0], HeartPulse], [basics[1], Zap], [basics[2], ClipboardCheck], [basics[3], House], [basics[4], LayoutList],
  [admission, BedDouble],
]);
function PackageIcon({ entry }: { entry: HubEntry }) {
  const Icon = icons.get(entry) ?? Boxes;
  return <Icon size={30}/>;
}
const DEMO = t('Demo ohne klinische Freigabe.');
const STARTER_HINTS = new Map([
  [admission, { title: t('Eine ganze Aufnahme durchspielen'), text: admission.example!, note: t('Braucht einen Terminologieserver für die Codelisten. ') + DEMO }],
  [drink, { title: t('Trinkmenge berechnen'), text: t('Wasser auswählen und zweimal 150 mL eintragen. Das Formular berechnet 300 mL. „Besonderheit“ macht die Notiz zum Pflichtfeld.'), note: DEMO }],
  [sleep, { title: t('Schlaf über Mitternacht testen'), text: t('22 Uhr bis 6 Uhr am Folgetag erfassen. Mit 30 Minuten Wachzeit ergeben sich 450 Minuten Schlaf.'), note: DEMO }],
]);

export default function Hub() {
  useDocumentTitle('OnEHR Hub');
  const [entries, setEntries] = useState(starters);
  const [local, setLocal] = useState<LocalHub>({items:[],canReview:false});
  const [queue, setQueue] = useState(false);
  const [reason, setReason] = useState('');
  const [picture, setPicture] = useState('');
  const [forms, setForms] = useState<(Installed & {id:string; name:string; version:string; status:string; kind:string})[]>();
  const [choosing, setChoosing] = useState(false);
  const [candidate, setCandidate] = useState<FormBundle>();
  async function choose(formId: string) {
    setCandidate(undefined); setError('');
    if (!formId) return;
    setBusy(true);
    try {
      const response = await fetch(API_BASE_URL + '/forms/' + encodeURIComponent(formId) + '/export/bundle');
      const data = await response.json();
      if (!response.ok) throw Error(data.error || t('Export fehlgeschlagen.'));
      setCandidate(data);
    } catch (e) { setError(e instanceof Error ? e.message : t('Export fehlgeschlagen.')); }
    finally { setBusy(false); }
  }
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [issues, setIssues] = useState<string[]>([]);
  const [query, search] = useState('');
  const [category, filter] = useState('');
  const [source, select] = useState('');
  const [selected, setSelected] = useState<HubEntry>();
  const [bundle, setBundle] = useState<FormBundle>();
  const [plan, setPlan] = useState<BundlePlan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    const warnings: string[] = [];
    async function sources() {
      const config = await hubConfig();
      return Promise.all(config.sources.map(async s => {
        try { return await catalogue(s); }
        catch { warnings.push(t('Quelle nicht verfügbar oder ungültig · ') + s.name); return []; }
      }));
    }
    const installedForms = fetch(API_BASE_URL + '/forms?summary=true&status=draft,published')
      .then(async r => { if (!r.ok) throw Error(); return r.json(); })
      .catch(() => { warnings.push(t('Installationsstatus nicht verfügbar.')); });
    Promise.all([sources().catch(() => { warnings.push(t('Hub-Konfiguration nicht verfügbar.')); return []; }), installedForms,
      localHub().catch(() => { warnings.push(t('Lokale Einreichungen sind nicht verfügbar.')); return {items:[],canReview:false}; })])
      .then(([groups, installed, inbox]) => {
        if (!active) return;
        setLocal(inbox);
        const approved = new Map<string,LocalEntry>();
        for (const item of inbox.items) {
          const known = approved.get(item.packageId);
          if (item.status === 'approved' && (!known || item.version.localeCompare(known.version,'en',{numeric:true}) > 0))
            approved.set(item.packageId,item);
        }
        setEntries([...starters,...approved.values(), ...groups.flat()]);
        setForms(Array.isArray(installed) ? installed : undefined);
        setIssues(warnings);
        setLoading(false);
      });
    return () => { active = false; };
  }, [revision]);

  const hint = selected && (STARTER_HINTS.get(selected) ?? (histories.includes(selected) ? {
    title: t('Beispieleintrag ausprobieren'), text: selected.example, note: t('Weitere Angaben lassen sich aufklappen. ') + DEMO,
  } : basics.includes(selected) ? { title: t('So testest du das Paket'), text: selected.example, note: DEMO } : undefined));
  const submission = local.items.find(item => item === selected);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    const packet = submission ? fetch(API_BASE_URL + '/hub/' + submission.id).then(async response => {
      if (!response.ok) throw Error(t('Einreichung konnte nicht geladen werden.'));
      const data = await response.json();
      if (active) setPicture(data.screenshot || '');
      return data.bundle as FormBundle;
    }) : loadPackage(selected);
    packet.then(b => { if (active) setBundle(b); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [selected, submission]);

  function back() {
    setSelected(undefined); setBundle(undefined); setError(''); setReason(''); setPicture('');
  }
  async function decide(status: 'approved'|'rejected') {
    if (!submission || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(API_BASE_URL + '/hub/' + submission.id + '/decision', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({status,reason}),
      });
      if (!response.ok) throw Error((await response.json()).error || t('Prüfung fehlgeschlagen.'));
      setSuccess(status === 'approved' ? t('Paket für den lokalen Katalog freigegeben.') : t('Einreichung zurückgegeben.'));
      back(); setQueue(false); refresh(n=>n+1);
    } catch (e) { setError(e instanceof Error ? e.message : t('Prüfung fehlgeschlagen.')); }
    finally { setBusy(false); }
  }

  async function submit(confirm: boolean) {
    if (!bundle || busy) return;
    setError(''); setBusy(true);
    try {
      const res = await fetch(API_BASE_URL + '/forms/import/bundle' + (confirm ? '' : '/plan'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bundle),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.plan) setPlan(data.plan);
        throw Error(data.error || t('Import fehlgeschlagen.'));
      }
      if (!confirm) { setPlan(data); return; }
      setSuccess(bundle.manifest.name + t(' wurde importiert. Vor dem Veröffentlichen bitte prüfen.'));
      setPlan(undefined); back(); refresh(n => n + 1);
    } catch (e) { setError(e instanceof Error ? e.message : t('Import fehlgeschlagen')); }
    finally { setBusy(false); }
  }

  const pending = local.items.filter(i=>i.status === 'pending').length;
  const matches = entries.filter(p => (!category || p.category === category) && (!source || p.source === source)
    && [p.name,p.description,p.author,p.packageId,p.language].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="studio-page hub">
    <header className="studio-head">
      <div><h1>OnEHR Hub</h1><p>{t('Formularpakete entdecken und als Entwurf übernehmen.')}</p></div>
      {selected ? <button className="btn btn-secondary" disabled={busy} onClick={back}><ArrowLeft size={16}/> {t('Zurück')}</button> :
      <button className="btn btn-secondary" disabled={loading} onClick={() => refresh(n => n+1)}><RefreshCw size={15}/> {t('Aktualisieren')}</button>}
    </header>
    {issues.map((message,i) => <div key={i} role="alert">{message}</div>)}
    {success && <div role="status" className="studio-note">{success} <Link to="/forms">{t('Zu den Formularen')}</Link></div>}
    {!selected && <div className="studio-actions">
      <button aria-pressed={!queue && !choosing} disabled={busy} className={queue||choosing?'btn btn-secondary':'btn'} onClick={()=>{setQueue(false);setChoosing(false);setError('');}}>{t('Katalog')}</button>
      <button aria-pressed={queue && !choosing} disabled={busy} className={queue&&!choosing?'btn':'btn btn-secondary'} onClick={()=>{setQueue(true);setChoosing(false);setError('');}}>{t('Einreichungen (')}{pending})</button>
      <button aria-pressed={choosing} className={choosing?'btn':'btn btn-secondary'} disabled={busy} onClick={()=>{ setChoosing(true); setCandidate(undefined); setSuccess(''); }}>{t('Formular einreichen')}</button>
    </div>}
    {choosing ? <section className="studio-panel hub-detail">
      <h2>{t('Im Team teilen')}</h2>
      <p>{t('Wähle die gewünschte Version. Das Paket bleibt auf dieser Instanz und erscheint nach Freigabe im lokalen Katalog.')}</p>
      <div className="hub-filters"><select aria-label={t('Formularversion')} disabled={busy} defaultValue="" onChange={event=>choose(event.target.value)}>
        <option value="">{t('Formular auswählen …')}</option>
        {forms?.map(f=><option key={f.id} value={f.id}>{f.name} · {f.version} · {f.status==='published'?t('Veröffentlicht'):t('Entwurf')} · {f.kind==='composition'?t('Formular'):t('Abschnitt')}</option>)}
      </select></div>
      {busy && <p>{t('Paket wird zusammengestellt …')}</p>}
      {error && <div role="alert">{error}</div>}
      {candidate && <>
        <BundleContentsList items={candidate.manifest.items}/>
        {candidate.warnings.length ? <div role="alert">{candidate.warnings.join(' ')}</div> :
        <HubSubmission bundle={candidate} onSubmitted={()=>{
          setChoosing(false); setQueue(true); setCandidate(undefined); refresh(n=>n+1);
          setSuccess(t('Paket zur Prüfung eingereicht.'));
        }}/>}
      </>}
    </section> : !selected && queue ? <section className="studio-panel hub-detail">
      <h2>{local.canReview ? t('Einreichungen prüfen') : t('Meine Einreichungen')}</h2>
      <p>{t('Über „Formular einreichen“ teilst du eine Version mit deinem Team. Eine Freigabe installiert das Paket nicht automatisch.')}</p>
      {!local.items.some(i=>local.canReview || i.mine) && <p>{t('Noch keine Einreichungen.')}</p>}
      {local.items.filter(i=>local.canReview || i.mine).map(item=><div key={item.id} className="hub-request">
        <div><strong>{item.name} · v{item.version}</strong><p>{item.author} · {new Date(item.submittedAt).toLocaleDateString(currentLocale())}</p></div>
        <span>{{pending:t('In Prüfung'),approved:t('Freigegeben'),rejected:t('Zurückgegeben')}[item.status]}</span>
        <button className="btn btn-secondary" onClick={()=>{setSuccess('');setSelected(item);}}>{t('Ansehen')}</button>
      </div>)}
    </section> : !selected ? <>
      <div className="hub-filters">
        <label><Search size={17}/><input aria-label={t('Pakete suchen')} placeholder={t('Name, Autor oder Sprache suchen')} value={query} onChange={e => search(e.target.value)}/></label>
        <select aria-label={t('Kategorie')} value={category} onChange={e => filter(e.target.value)}><option value="">{t('Alle Kategorien')}</option>
          {[...new Set(entries.map(p=>p.category))].map(v=><option key={v} value={v}>{t(v)}</option>)}</select>
        <select aria-label={t('Quelle')} value={source} onChange={e=>select(e.target.value)}><option value="">{t('Alle Quellen')}</option>
          {[...new Set(entries.map(p=>p.source))].map(v=><option key={v}>{v}</option>)}</select>
      </div>
      <div className="hub-grid">{matches.map(p => <article className="studio-panel hub-card" key={p.source+p.packageId}>
        <div className="hub-art"><PackageIcon entry={p}/><span>{t(p.category)}</span><small>{p.language} · v{p.version}</small></div>
        <h2>{p.name}</h2><small>{p.author} · {p.source}</small><p>{p.description}</p>
        <footer><strong>{forms && installState(p, forms)}</strong><button className="btn" onClick={()=>{ setSuccess(''); setSelected(p); }}>Details <ArrowRight size={15}/></button></footer>
      </article>)}</div>
      {loading && <div role="status">{t('Katalog wird geladen …')}</div>}
      {!loading && !matches.length && <div className="studio-empty">{t('Keine passenden Pakete gefunden.')}</div>}
      <aside className="hub-help"><PackageOpen size={23}/><div><strong>{t('Eigenes Paket einreichen')}</strong><p>{t('Öffne unter')} <Link to="/forms">{t('Formulare')}</Link> {t('den Export und wähle „Für den Hub vorbereiten“.')}</p></div></aside>
    </> : <section className="studio-panel hub-detail">
      <small>{selected.source} · {t(selected.category)} · {selected.language}</small>
      <h2>{selected.name}</h2><p>{selected.description}</p>
      <div>{selected.author} · v{selected.version} · {selected.license}</div><code>{selected.packageId}</code>
      {selected === example && <aside className="hub-starter" aria-label={t('Mobilitätsverlauf ausprobieren')}>
        <div>
          <strong>{t('So testest du den Verlauf')}</strong>
          <ol>
            <li>{t('Import prüfen und bestätigen. Zuerst „Mobilisation“, dann „Mobilitätsverlauf“ veröffentlichen.')}</li>
            <li>{t('Für einen Testpatienten 35 m mit Begleitung und zwei Pausen speichern.')}</li>
            <li>{t('Eine weitere Einheit mit späterem Zeitpunkt, 80 m und null Pausen speichern. Beim nächsten Öffnen siehst du beide Einträge.')}</li>
          </ol>
          <small>{t('Eigenes Demo-Template · Keine Patientendaten im Paket · Keine klinische Freigabe')}</small>
        </div>
        <div className="hub-sample">
          <small>{t('Beispiel · Gehstrecke')}</small>
          <div><span/>35 m</div>
          <div><span/>80 m</div>
        </div>
      </aside>}
      {hint && <aside className="hub-starter"><div><strong>{hint.title}</strong><p>{hint.text}</p><small>{hint.note}</small></div></aside>}
      {picture && <img alt={t('Eingereichte Vorschau')} src={picture}/>}
      {submission?.reason && <p>{t('Rückmeldung ·')} {submission.reason}</p>}
      {selected.screenshot && <img alt={t('Vorschau von ') + selected.name} src={selected.screenshot} crossOrigin="anonymous" referrerPolicy="no-referrer"/>}
      {error && !plan && <div role="alert" className="studio-error">{error}</div>}
      {!bundle && !error && <p>{t('Paket wird geprüft …')}</p>}
      {bundle && <>
        <h3>{t('Abhängigkeiten')}</h3><PackageRequirements bundle={bundle}/>
        <h3>{t('Paketinhalt')}</h3><BundleContentsList items={bundle.manifest.items}/>
        {bundle.warnings?.map((w,i)=><div key={i}>{w}</div>)}
        <p>{t('Pakete können ausführbare Skripte und Abfragen enthalten. Prüfe Quelle und Inhalt. Beim Import können auch Templates und Abfragen in EHRbase angelegt werden.')}</p>
        {submission && <details><summary>{t('Paketdaten und Skripte prüfen')}</summary><pre className="hub-code">{JSON.stringify(bundle,null,2)}</pre></details>}
        {submission?.status==='pending' && local.canReview && <div className="hub-review">
          <label>{t('Rückmeldung')}<textarea rows={3} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder={t('Bei Rückgabe bitte den Grund nennen')}/></label>
          <div className="studio-actions">
            <button className="btn" disabled={busy} onClick={()=>decide('approved')}>{t('Für lokalen Katalog freigeben')}</button>
            <button className="btn btn-secondary" disabled={busy || !reason.trim()} onClick={()=>decide('rejected')}>{t('Zurückgeben')}</button>
          </div>
        </div>}
        {(!submission || submission.status==='approved') && <div><button className="btn" disabled={busy} onClick={()=>submit(false)}>{t('Import prüfen')} <ArrowRight size={16}/></button></div>}
      </>}
    </section>}
    {plan && <BundleImportDialog draftOnly plan={plan} importing={busy} error={error} onConfirm={()=>submit(true)}
      onClose={()=>{ setPlan(undefined); setError(''); }}/>}
  </div>;
}
