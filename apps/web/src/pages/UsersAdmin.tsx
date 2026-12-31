import { t } from 'core';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../App';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL } from '../integration/apiBaseUrl';

type Role = 'USER' | 'ADMIN';
type User = { id: string; username?: string; displayName?: string; email?: string; status: 'active' | 'inactive'; roles: Role[] };
const api = `${API_BASE_URL}/admin/users`;
const MIN_PASSWORD = 12;
const EMPTY = { username: '', displayName: '', email: '', password: '', role: 'USER' as Role };
const ROLES: Record<Role, string> = { USER: t('Standardbenutzer'), ADMIN: 'Administrator' };
const roleOptions = (Object.keys(ROLES) as Role[]).map((role) => <option key={role} value={role}>{ROLES[role]}</option>);

async function call(path: string, method = 'GET', body?: Record<string, unknown>): Promise<{ users?: User[] }> {
  const response = await fetch(api + path, { method, credentials: 'include', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('Das hat nicht geklappt. Bitte noch einmal versuchen.'));
  return data;
}

export default function UsersAdmin() {
  useDocumentTitle(t('Benutzer'));
  const external = useAuth().mode === 'platform';
  const [users, setUsers] = useState<User[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [reset, setReset] = useState<{ id: string; password: string } | null>(null);

  const load = useCallback(async () => { setUsers((await call('')).users || []); setLoaded(true); }, []);
  useEffect(() => { void load().catch((reason: Error) => setError(reason.message)); }, [load]);

  const run = async (work: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(true); setError(''); setMessage('');
    try { await work(); await load(); setMessage(done); return true; }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('Das hat nicht geklappt.')); return false; }
    finally { setBusy(false); }
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const { role, ...account } = draft;
    if (await run(() => call('', 'POST', { ...account, roles: [role] }), t('{displayName} wurde angelegt.', { displayName: account.displayName || account.username }))) setDraft(EMPTY);
  };
  const setPassword = async (event: FormEvent, name: string) => {
    event.preventDefault();
    if (reset && await run(() => call(`/${reset.id}/reset-password`, 'POST', { password: reset.password }), t('Neues Passwort für {name} gespeichert.', { name }))) setReset(null);
  };
  const field = (key: 'username' | 'displayName' | 'email' | 'password', label: string, type = 'text') => <label className="form-label" style={{ margin: 0 }}>{label}
    <input className="form-input" type={type} value={draft[key]} required={key === 'username' || key === 'password'} minLength={key === 'password' ? MIN_PASSWORD : undefined}
      autoComplete={key === 'password' ? 'new-password' : 'off'} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
  </label>;

  return <div style={{ maxWidth: 1000, margin: '0 auto' }}>
    <h1 style={{ marginTop: 0 }}>{t('Benutzer')}</h1>
    <p style={{ color: 'var(--text-muted)' }}>{external
      ? t('Konten, Passwörter und Rollen kommen von der Plattform und werden bei jeder Anmeldung übernommen. Hier lässt sich ein Konto für onEHR sperren.')
      : t('Konten und Rollen für die Anmeldung an onEHR.')}</p>
    {error && <p role="alert" style={{ color: 'var(--danger-hover)' }}>{error}</p>}
    {message && <p role="status">{message}</p>}
    {!external && <form className="card" onSubmit={create} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: '1rem', alignItems: 'end', marginBottom: '1.5rem' }}>
      <h3 style={{ gridColumn: '1 / -1', margin: 0 }}>{t('Benutzer anlegen')}</h3>
      {field('username', t('Benutzername'))}
      {field('displayName', 'Name')}
      {field('email', t('E-Mail (freiwillig)'), 'email')}
      {field('password', t('Passwort (mindestens {MIN_PASSWORD} Zeichen)', { MIN_PASSWORD }), 'password')}
      <label className="form-label" style={{ margin: 0 }}>{t('Rolle')}<select className="form-input" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as Role })}>{roleOptions}</select></label>
      <button className="btn" disabled={busy} type="submit">{t('Anlegen')}</button>
    </form>}
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{t('Konten')}</h3>
      {loaded && !users.length && <p style={{ color: 'var(--text-muted)' }}>{t('Noch keine Konten.')}</p>}
      {users.map((user) => {
        const name = user.displayName || user.username || t('Externes Konto');
        const active = user.status === 'active';
        return <section key={user.id} aria-label={name} style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem 1rem', alignItems: 'center', borderTop: '1px solid var(--border)', padding: '.85rem 0' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
            <strong>{name}</strong>
            <div style={{ color: 'var(--text-muted)', fontSize: '.9rem' }}>{[user.username || t('über die Plattform'), user.email, external && ROLES[user.roles.includes('ADMIN') ? 'ADMIN' : 'USER'], !active && t('gesperrt')].filter(Boolean).join(' · ')}</div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
            {!external && <select className="form-input" aria-label={t('Rolle von {name}', { name })} disabled={busy} style={{ width: 'auto' }} value={user.roles.includes('ADMIN') ? 'ADMIN' : 'USER'}
              onChange={(event) => { const role = event.target.value as Role; void run(() => call(`/${user.id}`, 'PATCH', { roles: [role] }), t('{name} ist jetzt {ROLES}.', { name, ROLES: ROLES[role] })); }}>{roleOptions}</select>}
            {!external && user.username && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setReset(reset?.id === user.id ? null : { id: user.id, password: '' })}>{t('Passwort ändern')}</button>}
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => call(`/${user.id}/revoke-sessions`, 'POST'), t('{name} wurde überall abgemeldet.', { name }))}>{t('Überall abmelden')}</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => call(`/${user.id}/${active ? 'deactivate' : 'activate'}`, 'POST'), t('{name} ist {value}.', { name, value: active ? t('gesperrt') : t('wieder aktiv') }))}>{active ? t('Sperren') : t('Entsperren')}</button>
          </div>
          {reset?.id === user.id && <form onSubmit={(event) => void setPassword(event, name)} style={{ flex: '1 1 100%', display: 'flex', flexWrap: 'wrap', gap: '.5rem', alignItems: 'end' }}>
            <label className="form-label" style={{ flex: '1 1 260px', margin: 0 }}>{t('Neues Passwort (mindestens {MIN_PASSWORD} Zeichen)', { MIN_PASSWORD })}
              <input className="form-input" type="password" autoComplete="new-password" autoFocus required minLength={MIN_PASSWORD} value={reset.password} onChange={(event) => setReset({ ...reset, password: event.target.value })} />
            </label>
            <button className="btn" type="submit" disabled={busy}>{t('Speichern')}</button>
            <button className="btn btn-secondary" type="button" onClick={() => setReset(null)}>{t('Abbrechen')}</button>
          </form>}
        </section>;
      })}
    </div>
  </div>;
}
