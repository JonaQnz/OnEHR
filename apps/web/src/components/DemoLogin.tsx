import { t } from 'core';
import { useEffect, useState } from 'react';
import { API_BASE_URL } from '../integration/apiBaseUrl';

export interface DemoInfo { ready: boolean; done: number; total: number; accounts: Array<{ username: string; displayName: string; admin: boolean }> }

/** Sign-in without a password. The server only offers it in the isolated demo, see docs/demo.md. */
export default function DemoLogin({ initial, onAuthenticated, onTop }: { initial: DemoInfo; onAuthenticated: () => void | Promise<void>; onTop: boolean }) {
  const [demo, setDemo] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // The browser may open before the demo data is complete.
  useEffect(() => {
    if (demo.ready) return undefined;
    const timer = window.setInterval(() => {
      fetch(`${API_BASE_URL}/auth/config`, { credentials: 'include' })
        .then((response) => (response.ok ? response.json() : undefined))
        .then((config?: { demo?: DemoInfo }) => { if (config?.demo) setDemo(config.demo); })
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [demo.ready]);

  const signIn = async (username: string) => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE_URL}/auth/demo-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ username }) });
      if (!response.ok) throw new Error();
      // Whoever did not ask for a certain page starts with the introduction.
      if (!onTop && window.location.pathname === '/') window.history.replaceState(window.history.state, '', '/demo');
      if (!onTop && window.location.pathname === '/demo') window.location.reload();
      else await onAuthenticated();
    } catch {
      setError(t('Die Demo-Anmeldung hat nicht funktioniert. Läuft die Demo noch? npm run demo:status zeigt es.'));
      setBusy(false);
    }
  };

  return <section aria-label={t('Demo-Anmeldung')} style={{ marginBottom: '1.5rem', paddingBottom: '1.5rem', borderBottom: '1px solid var(--border)' }}>
    <p style={{ marginTop: 0 }}><strong>{t('Demo mit erfundenen Daten.')}</strong> {t('Ohne Passwort anmelden:')}</p>
    {demo.ready ? demo.accounts.map((account) => (
      <button key={account.username} type="button" className={account.admin ? 'btn' : 'btn btn-secondary'} disabled={busy} onClick={() => void signIn(account.username)} style={{ width: '100%', marginTop: '0.5rem' }}>
        {account.displayName} <small>({account.admin ? t('gestalten und verwalten') : t('dokumentieren')})</small>
      </button>
    )) : <div role="status">
      <progress max={demo.total || 1} value={demo.total ? demo.done : undefined} style={{ width: '100%' }} aria-label={t('Demo-Daten')} />
      <p style={{ color: 'var(--text-muted)', marginBottom: 0 }}>{demo.total
        ? t('Die Demo-Daten werden angelegt ({done} von {total} Dokumenten) … Die Anmeldung erscheint gleich hier.', { done: demo.done, total: demo.total })
        : t('Die Demo-Daten werden angelegt … Die Anmeldung erscheint gleich hier.')}</p>
    </div>}
    {error && <p role="alert" style={{ color: 'var(--danger-hover)' }}>{error}</p>}
  </section>;
}
