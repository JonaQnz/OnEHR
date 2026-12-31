import { t } from 'core';
import { useMemo, useState } from 'react';
import type { SharedLink } from '../integration/pluginResults';
import { qrCode } from '../utils/qrCode';

/** A link to pass on: to copy, or to scan from the screen with a phone. */
export function SharedLinkField({ link }: { link: SharedLink }) {
  const [copied, setCopied] = useState(false);
  const [scan, setScan] = useState(false);
  const code = useMemo(() => qrCode(link.url), [link.url]);
  return <div style={{ marginTop: '0.5rem' }}>
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <input className="form-input" readOnly aria-label={link.label} value={link.url} onFocus={(event) => event.currentTarget.select()} style={{ flex: '1 1 18rem', fontSize: '0.78rem' }} />
      <button type="button" className="btn btn-secondary" onClick={() => { void navigator.clipboard?.writeText(link.url).then(() => setCopied(true)); }}>{copied ? t('Kopiert') : t('Kopieren')}</button>
      {code && <button type="button" className="btn btn-secondary" aria-expanded={scan} onClick={() => setScan(!scan)}>{t('QR-Code')}</button>}
    </div>
    {scan && code && <svg role="img" aria-label={t('QR-Code: {label}', { label: link.label })} viewBox={`0 0 ${code.length + 8} ${code.length + 8}`} width="220" height="220" shapeRendering="crispEdges"
      style={{ display: 'block', marginTop: '0.75rem', background: '#fff', border: '1px solid var(--border)', borderRadius: 8 }}>
      <path fill="#000" d={code.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join('')} />
    </svg>}
  </div>;
}
