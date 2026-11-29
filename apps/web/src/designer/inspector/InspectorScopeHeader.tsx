export function InspectorScopeHeader({
  scope,
  onScopeChange,
}: {
  scope: 'field' | 'form';
  onScopeChange: (scope: 'field' | 'form') => void;
}) {
  return (
    <div className="inspector-scope-header">
      <button
        className={`scope-tab ${scope === 'field' ? 'active' : ''}`}
        onClick={() => onScopeChange('field')}
      >
        Field Config
      </button>
      <button
        className={`scope-tab ${scope === 'form' ? 'active' : ''}`}
        onClick={() => onScopeChange('form')}
      >
        Form Settings
      </button>
    </div>
  );
}
