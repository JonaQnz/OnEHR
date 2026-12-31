import { t } from 'core';
export function FormExportSection({
  onSaveAll,
  onExport,
}: {
  onSaveAll: () => void;
  onExport: () => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <h4>{t('Speichern und Export')}</h4>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <button
          className="btn-workbench success"
          style={{ width: '100%', padding: '0.6rem' }}
          onClick={onSaveAll}
        >
          {t('Speichern')}
        </button>
        <button
          className="btn-workbench secondary"
          style={{ width: '100%', padding: '0.6rem' }}
          onClick={onExport}
        >
          {t('Exportieren …')}
        </button>
      </div>
    </div>
  );
}
