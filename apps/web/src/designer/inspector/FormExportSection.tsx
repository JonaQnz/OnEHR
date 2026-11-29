export function FormExportSection({
  isValid,
  warningCount,
  onSaveAll,
  onExport,
}: {
  isValid: boolean;
  warningCount: number;
  onSaveAll: () => void;
  onExport: () => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <h4>Validation & Export</h4>

      <div className="inspector-read-only-box">
        <div className="inspector-read-only-row">
          <span className="inspector-read-only-label">Validation Status:</span>
          <span className={`bottom-stat-status ${isValid ? 'ok' : 'warning'}`} style={{ color: 'white', display: 'inline-block' }}>
            {isValid ? '✓ Valid' : 'Warnings'}
          </span>
        </div>
        <div className="inspector-read-only-row">
          <span className="inspector-read-only-label">Total warnings:</span>
          <span className="inspector-read-only-value" style={{ fontFamily: 'sans-serif' }}>{warningCount} items</span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
        <button
          className="btn-workbench success"
          style={{ width: '100%', padding: '0.6rem' }}
          onClick={onSaveAll}
        >
          💾 Save All Settings
        </button>
        <button
          className="btn-workbench secondary"
          style={{ width: '100%', padding: '0.6rem' }}
          onClick={onExport}
        >
          Export Cambio Form ↗
        </button>
      </div>
    </div>
  );
}
