export function FieldJsonSection({ element }: { element: any }) {
  return (
    <div>
      <h4>Canonical Field JSON</h4>
      <pre style={{ background: '#0f172a', color: '#e2e8f0', padding: '0.75rem', borderRadius: '6px', fontSize: '0.75rem', overflow: 'auto', maxHeight: '350px' }}>
        {/* `loaded` is the field once more, noted by formBuilderAdapter. */}
        {JSON.stringify(element, (key, value) => (key === 'loaded' ? undefined : value), 2)}
      </pre>
    </div>
  );
}
