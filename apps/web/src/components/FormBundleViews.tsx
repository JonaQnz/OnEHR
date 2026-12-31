import { t } from 'core';
import { useState } from 'react';
import '../pages/studio.css';
import {
  groupByType,
  PLAN_ACTION_LABELS,
  type BundleManifestItem,
  type BundlePlan,
  type BundlePlanEntry,
  type PlanAction,
} from '../integration/formBundle';

/** Plan actions on the shared Studio status pills (pages/studio.css). */
const ACTION_STATUS: Record<PlanAction, string> = {
  create: 'is-live',
  reuse: 'is-info',
  conflict: 'is-draft',
  reference: 'is-muted',
};

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label}>
      <h4 className="bundle-group-title">{label}</h4>
      <div className="bundle-rows">{children}</div>
    </section>
  );
}

const Version = ({ entry }: { entry: { version: string; earlier?: true } }) => <>
  {entry.version && <span className="bundle-version">{entry.version}</span>}
  {entry.earlier && <span className="bundle-version"> · {t('frühere Version')}</span>}
</>;

/** Contents of an exported bundle, grouped by item type. */
export function BundleContentsList({ items }: { items: BundleManifestItem[] }) {
  return (
    <div className="bundle-groups">
      {groupByType(items).map((group) => (
        <Group key={group.type} label={`${group.label} (${group.items.length})`}>
          {group.items.map((item) => (
            <div key={item.key} className="bundle-row">
              <div className="bundle-row-main">
                <div className="bundle-row-name" title={item.id}>
                  {item.name} <Version entry={item} />
                </div>
              </div>
              {item.embedded
                ? <span className="studio-status is-live">{t('enthalten')}</span>
                : <span className="studio-status is-muted">{item.type === 'terminology-reference' ? t('später ladbar') : t('nur Referenz')}</span>}
            </div>
          ))}
        </Group>
      ))}
    </div>
  );
}

export function PlanSummary({ plan }: { plan: BundlePlan }) {
  const parts: PlanAction[] = ['create', 'reuse', 'conflict', 'reference'];
  return (
    <div className="bundle-summary">
      {parts.map((action) => (
        <span key={action} className={`studio-status ${ACTION_STATUS[action]}`}>{`${plan.summary[action]} ${PLAN_ACTION_LABELS[action]}`}</span>
      ))}
      {plan.summary.blocking > 0 && <span className="studio-status is-danger">{t('{count} blockierend', { count: plan.summary.blocking })}</span>}
    </div>
  );
}

/** Dry-run result: what will be created, reused, or conflicts. */
export function BundlePlanList({ entries }: { entries: BundlePlanEntry[] }) {
  return (
    <div className="bundle-groups">
      {groupByType(entries).map((group) => (
        <Group key={group.type} label={group.label}>
          {group.items.map((entry) => (
            <div key={entry.key} className={`bundle-row${entry.blocking ? ' is-blocking' : ''}`}>
              <div className="bundle-row-main">
                <div className="bundle-row-name">
                  {entry.name} <Version entry={entry} />
                </div>
                <div className="bundle-row-message">{entry.message}</div>
              </div>
              {entry.blocking
                ? <span className="studio-status is-danger">{t('Blockiert')}</span>
                : entry.skipped ? <span className="studio-status is-muted">{t('Ausgelassen')}</span>
                : <span className={`studio-status ${ACTION_STATUS[entry.action]}`}>{PLAN_ACTION_LABELS[entry.action]}</span>}
            </div>
          ))}
        </Group>
      ))}
    </div>
  );
}

export function BundleImportDialog({ plan, importing, error, onConfirm, onClose, draftOnly = false }: {
  plan: BundlePlan;
  importing: boolean;
  error: string;
  draftOnly?: boolean;
  onConfirm: (publish: boolean) => void;
  onClose: () => void;
}) {
  const [publish, setPublish] = useState(false);
  return (
    <div
      role="presentation"
      className="bundle-dialog-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !importing) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="bundle-import-title" className="bundle-dialog">
        <div className="studio-panel-head">
          <h2 id="bundle-import-title">{t('Komplett-Paket importieren')}</h2>
          <small>
            {plan.bundle.name} <span className="bundle-version">{plan.bundle.version}</span>
            {plan.bundle.source?.instance ? t(' · aus {instance}', { instance: plan.bundle.source.instance }) : ''}
            {plan.bundle.description ? ` · ${plan.bundle.description}` : ''}
          </small>
          <PlanSummary plan={plan} />
        </div>
        <div className="bundle-dialog-body">
          {plan.errors.length > 0 && (
            <div className="studio-error" role="alert">
              {plan.errors.map((message) => <div key={message}>{message}</div>)}
            </div>
          )}
          <BundlePlanList entries={plan.entries} />
          <div className="studio-muted" style={{ fontSize: '.78rem' }}>
            {t('Formulare werden immer als Entwurf angelegt; veröffentlichte Formulare und vorhandene Inhalte werden nie überschrieben.')}
            {plan.entries.some((entry) => entry.earlier) && ` ${t('Frühere Versionen kommen archiviert dazu und lassen sich nicht starten.')}`}
          </div>
          {!draftOnly && <label style={{ display: 'flex', gap: '.55rem', alignItems: 'flex-start', marginTop: '.8rem' }}>
            <input type="checkbox" checked={publish} disabled={importing} onChange={(event) => setPublish(event.target.checked)} style={{ marginTop: '.2rem' }} />
            <span>
              {t('Formulare direkt veröffentlichen')}
              <span className="studio-muted" style={{ display: 'block', fontSize: '.78rem' }}>
                {publish
                  ? t('Die Formulare sind sofort nutzbar. Eine hier bereits veröffentlichte Version wird abgelöst.')
                  : t('Sonst von Hand, zuerst die Formularteile. Bis dahin sind die Aktionen der Widgets gesperrt.')}
              </span>
            </span>
          </label>}
        </div>
        <div className="bundle-dialog-foot">
          {error && <span role="alert" className="studio-error">{error}</span>}
          <button className="btn btn-secondary" onClick={onClose} disabled={importing}>{t('Abbrechen')}</button>
          <button className="btn" onClick={() => onConfirm(!draftOnly && publish)} disabled={!plan.valid || importing}>
            {importing ? t('Importiere …') : t('Import bestätigen')}
          </button>
        </div>
      </div>
    </div>
  );
}
