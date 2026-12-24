import { FormEvent, useEffect, useState } from 'react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';

interface LoginProps {
  mode: 'local' | 'hip';
  onAuthenticated: () => void;
}

export default function Login({ mode, onAuthenticated }: LoginProps) {
  useDocumentTitle('Anmelden');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError('');
  }, [mode]);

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
        setError(body?.error || 'Die Anmeldung ist gerade nicht möglich. Bitte später erneut versuchen.');
        return;
      }
      onAuthenticated();
    } catch {
      setError('Der Server ist nicht erreichbar. Bitte die Verbindung prüfen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg-body)' }}>
      <form className="card" style={{ width: 'min(420px, calc(100vw - 2rem))', padding: '2rem', boxSizing: 'border-box' }} onSubmit={submit}>
        <img src="/onehr-logo.png" alt="OnEHR" style={{ display: 'block', width: '100%', maxWidth: 260, height: 'auto', margin: '0 auto 1.75rem' }} />
        <h1 style={{ marginTop: 0 }}>Anmelden</h1>
        <p style={{ color: 'var(--text-muted)' }}>{mode === 'hip' ? 'Bitte mit dem HIP-Konto anmelden. Die Zugangsdaten prüft HIP / Keycloak.' : 'Bitte mit dem onEHR-Konto anmelden.'}</p>
        {error && <p role="alert" style={{ color: 'var(--danger-hover)' }}>{error}</p>}
        <label className="form-label" htmlFor="login-username">Benutzername</label>
        <input id="login-username" className="form-input" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
        <label className="form-label" htmlFor="login-password" style={{ marginTop: '1rem' }}>Passwort</label>
        <input id="login-password" className="form-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        <button className="btn" type="submit" disabled={busy} style={{ width: '100%', justifyContent: 'center', marginTop: '1.5rem' }}>{busy ? 'Anmeldung läuft …' : 'Anmelden'}</button>
      </form>
    </main>
  );
}
