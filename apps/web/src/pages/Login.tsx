import { t } from 'core';
import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import DemoLogin, { type DemoInfo } from '../components/DemoLogin';
import LanguageSwitch from '../components/LanguageSwitch';
import { API_BASE_URL } from '../integration/apiBaseUrl';

interface LoginProps {
  mode: 'local' | 'platform';
  /** The sign-in stays busy until this is done and shows its failure. */
  onAuthenticated: () => void | Promise<void>;
  /** Set when shown on top of a page. The browser tab's title is then left to whoever shows it. */
  title?: string;
  note?: ReactNode;
}

const SSO_ERRORS: Record<string, string> = {
  expired: t('Die Anmeldung hat zu lange gedauert oder wurde in einem anderen Browser begonnen. Bitte erneut versuchen.'),
  denied: t('Die Anmeldung wurde abgebrochen.'),
  'not-allowed': t('Dieses Konto ist für onEHR nicht freigeschaltet. Bitte an die Administration wenden.'),
  locked: t('Dieses Benutzerkonto ist gesperrt. Bitte an die Administration wenden.'),
  unavailable: t('Der Anmeldedienst antwortet nicht. Bitte später erneut versuchen.'),
  failed: t('Die Anmeldung ist fehlgeschlagen. Bitte erneut versuchen oder an die Administration wenden.'),
};
interface SsoProvider { id: string; label: string; url: string }

/** Why signing in elsewhere did not work, once: the address is tidied up right away. */
function takeSsoError(): string {
  const url = new URL(window.location.href);
  const reason = url.searchParams.get('sso');
  if (reason === null) return '';
  url.searchParams.delete('sso');
  window.history.replaceState(window.history.state, '', url);
  return SSO_ERRORS[reason] || SSO_ERRORS.failed;
}

export default function Login({ mode, onAuthenticated, title, note }: LoginProps) {
  useDocumentTitle(t('Anmelden'), { skip: Boolean(title) });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ssoError] = useState(takeSsoError);
  const [error, setError] = useState(ssoError);
  const [providers, setProviders] = useState<SsoProvider[]>([]);
  const [demo, setDemo] = useState<DemoInfo>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError(ssoError);
  }, [mode, ssoError]);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE_URL}/auth/config`, { credentials: 'include' })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((config?: { providers?: SsoProvider[]; demo?: DemoInfo }) => { if (active) { setProviders(config?.providers || []); setDemo(config?.demo); } })
      .catch(() => undefined); // name and password still work
    return () => { active = false; };
  }, []);
  // On top of a page, leaving would lose what was typed there: the other service opens in a new tab,
  // and this one goes on as soon as the person is back and signed in.
  const onTop = Boolean(title);
  const [elsewhere, setElsewhere] = useState(false);
  useEffect(() => {
    if (!elsewhere) return undefined;
    let asking = false;
    const look = async () => {
      if (asking || document.visibilityState === 'hidden') return;
      asking = true;
      try {
        const response = await fetch(`${API_BASE_URL}/auth/me`, { credentials: 'include' });
        if (response.ok && (await response.json())?.authenticated) await onAuthenticated();
      } catch { /* the next return to this tab asks again */ } finally { asking = false; }
    };
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => { window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
  }, [elsewhere, onAuthenticated]);
  const returnTo = encodeURIComponent(onTop ? '/' : `${window.location.pathname}${window.location.search}`);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(body?.error || t('Die Anmeldung ist gerade nicht möglich. Bitte später erneut versuchen.'));
        return;
      }
      await onAuthenticated();
    } catch {
      setError(t('Der Server ist nicht erreichbar. Bitte die Verbindung prüfen.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg-body)' }}>
      <form className="card" style={{ width: 'min(420px, calc(100vw - 2rem))', padding: '2rem', boxSizing: 'border-box' }} onSubmit={submit}>
        <img src="/onehr-logo.png" alt="OnEHR" style={{ display: 'block', width: '100%', maxWidth: 260, height: 'auto', margin: '0 auto 1.75rem' }} />
        <h1 style={{ marginTop: 0 }}>{title || t('Anmelden')}</h1>
        {note && <p>{note}</p>}
        {demo && <DemoLogin initial={demo} onAuthenticated={onAuthenticated} onTop={onTop} />}
        <p style={{ color: 'var(--text-muted)' }}>{mode === 'platform' ? t('Bitte mit dem Konto der Plattform anmelden. Die Zugangsdaten prüft deren Anmeldedienst.') : t('Bitte mit dem onEHR-Konto anmelden.')}</p>
        {error && <p role="alert" style={{ color: 'var(--danger-hover)' }}>{error}</p>}
        <label className="form-label" htmlFor="login-username">{t('Benutzername')}</label>
        <input id="login-username" className="form-input" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
        <label className="form-label" htmlFor="login-password" style={{ marginTop: '1rem' }}>{t('Passwort')}</label>
        <input id="login-password" className="form-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        <button className="btn" type="submit" disabled={busy} style={{ width: '100%', justifyContent: 'center', marginTop: '1.5rem' }}>{busy ? t('Anmeldung läuft …') : t('Anmelden')}</button>
        {providers.length > 0 && <p style={{ textAlign: 'center', color: 'var(--text-muted)', margin: '1rem 0' }}>{t('oder')}</p>}
        {providers.map((provider) => (
          <a key={provider.id} className="btn btn-secondary" href={`${provider.url}?returnTo=${returnTo}`} {...(onTop ? { target: '_blank', rel: 'noopener', onClick: () => setElsewhere(true) } : {})} style={{ width: '100%', boxSizing: 'border-box', justifyContent: 'center', marginTop: '0.5rem' }}>{provider.label}</a>
        ))}
        {onTop && providers.length > 0 && <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: 0 }}>{t('Öffnet sich in einem neuen Tab. Danach hierher zurückkehren, es geht dann von selbst weiter.')}</p>}
        {!onTop && <LanguageSwitch />}
      </form>
    </main>
  );
}
